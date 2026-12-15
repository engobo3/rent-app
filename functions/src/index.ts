import { onCall, HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import * as admin from "firebase-admin";
import Stripe from "stripe";
import OpenAI from "openai";
import * as nodemailer from "nodemailer";
import { defineSecret } from "firebase-functions/params";
import { authorizeForTenant, recordVerifiedPayment } from "./shared";

admin.initializeApp();

// Define Secrets
const stripeKey = defineSecret("STRIPE_SECRET_KEY");
const openaiKey = defineSecret("OPENAI_API_KEY");
const emailUser = defineSecret("EMAIL_USER");
const emailPass = defineSecret("EMAIL_PASS");

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Escape user-supplied strings before embedding in HTML. */
function escapeHtml(str: unknown): string {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/**
 * Crude per-caller rate limit using Firestore. Throws `resource-exhausted`
 * if the caller exceeded `maxPerWindow` calls within `windowMs`.
 *
 * Counter docs live under `rateLimits/{key}` and are best-effort — they may
 * drift slightly under heavy concurrency, which is acceptable for cost
 * protection (not fairness).
 */
async function enforceRateLimit(
    key: string,
    maxPerWindow: number,
    windowMs: number,
): Promise<void> {
    const ref = admin.firestore().collection("rateLimits").doc(key);
    const now = Date.now();
    const windowStart = now - windowMs;
    await admin.firestore().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const data = snap.exists ? (snap.data() as { calls?: number[] }) : { calls: [] };
        const recent = (data.calls ?? []).filter((t) => t > windowStart);
        if (recent.length >= maxPerWindow) {
            throw new HttpsError("resource-exhausted", "Rate limit exceeded.");
        }
        recent.push(now);
        tx.set(ref, { calls: recent }, { merge: true });
    });
}

// ─── 1. CREATE PAYMENT INTENT ──────────────────────────────────────────────

/**
 * Frontend asks for this when the user clicks "Pay". Verifies the caller is
 * the tenant or their landlord, caps the amount at the current balance, then
 * creates a Stripe PaymentIntent in XOF (zero-decimal currency).
 */
export const createPaymentIntent = onCall({ secrets: [stripeKey] }, async (request) => {
    const data = request.data as { amount: unknown; tenantId: unknown };
    if (typeof data.tenantId !== "string") {
        throw new HttpsError("invalid-argument", "tenantId is required.");
    }
    if (typeof data.amount !== "number" || !Number.isFinite(data.amount) || data.amount <= 0) {
        throw new HttpsError("invalid-argument", "amount must be a positive number.");
    }

    const tenant = await authorizeForTenant(request, data.tenantId);
    const currentBalance = typeof tenant.balance === "number" ? tenant.balance : 0;

    // Never let a caller charge more than what they owe.
    if (data.amount > currentBalance) {
        throw new HttpsError(
            "failed-precondition",
            `Amount ${data.amount} exceeds outstanding balance ${currentBalance}.`,
        );
    }

    const stripe = new Stripe(stripeKey.value(), {
        apiVersion: "2025-12-15.clover",
    });

    // XOF is zero-decimal — no *100.
    const amountInt = Math.round(data.amount);

    const paymentIntent = await stripe.paymentIntents.create({
        amount: amountInt,
        currency: "xof",
        metadata: {
            tenantId: data.tenantId,
            callerUid: request.auth?.uid ?? "unknown",
        },
        automatic_payment_methods: {
            enabled: true,
        },
    });

    return {
        clientSecret: paymentIntent.client_secret,
    };
});

// ─── 1b. SERVER-SIDE PAYMENT RECORDING ─────────────────────────────────────

/**
 * Called by the client after Stripe reports a card payment as complete.
 * The client's word is not trusted: we fetch the PaymentIntent from Stripe
 * and only credit the amount Stripe says it actually received, for the
 * tenant the intent was created for.
 */
export const confirmCardPayment = onCall({ secrets: [stripeKey] }, async (request) => {
    const data = request.data as { tenantId: unknown; paymentIntentId: unknown };
    if (typeof data.tenantId !== "string") {
        throw new HttpsError("invalid-argument", "tenantId is required.");
    }
    if (typeof data.paymentIntentId !== "string" || !/^pi_[A-Za-z0-9]+$/.test(data.paymentIntentId)) {
        throw new HttpsError("invalid-argument", "paymentIntentId is required.");
    }
    await authorizeForTenant(request, data.tenantId);

    const stripe = new Stripe(stripeKey.value(), { apiVersion: "2025-12-15.clover" });
    const intent = await stripe.paymentIntents.retrieve(data.paymentIntentId);

    if (intent.status !== "succeeded") {
        throw new HttpsError("failed-precondition", `Payment is not complete (status: ${intent.status}).`);
    }
    if (intent.metadata?.tenantId !== data.tenantId) {
        throw new HttpsError("permission-denied", "Payment does not belong to this tenant.");
    }
    if (intent.currency !== "xof") {
        throw new HttpsError("failed-precondition", "Unexpected payment currency.");
    }
    const amount = intent.amount_received;
    if (!Number.isFinite(amount) || amount <= 0) {
        throw new HttpsError("failed-precondition", "Payment has no received amount.");
    }

    const result = await recordVerifiedPayment({
        tenantId: data.tenantId,
        amount,
        method: "Credit Card",
        provider: "stripe",
        providerRef: intent.id,
        recordedBy: request.auth?.uid ?? "unknown",
    });
    return { amount, alreadyRecorded: result.alreadyRecorded };
});

// Mobile money (FedaPay) verification lives in ./mobileMoney.ts. It is NOT
// exported yet because it needs the FEDAPAY_SECRET_KEY secret, and deploying
// a function whose secret doesn't exist fails the whole deploy. To enable:
//   1. firebase functions:secrets:set FEDAPAY_SECRET_KEY
//   2. uncomment the export below
//   3. set MOBILE_MONEY_ENABLED = true in src/paymentConfig.ts
// export { confirmMobileMoneyPayment } from "./mobileMoney";

// ─── 2. AI LISTING GENERATOR ───────────────────────────────────────────────

/**
 * Generates a French listing description via GPT-3.5-turbo. Rate-limited per
 * caller to 30 calls per hour to cap OpenAI spend.
 */
export const generateListingDescription = onCall({ secrets: [openaiKey] }, async (request) => {
    if (!request.auth) {
        throw new HttpsError("unauthenticated", "Sign in required.");
    }
    await enforceRateLimit(`gen-listing:${request.auth.uid}`, 30, 60 * 60 * 1000);

    const data = request.data as {
        type?: string; location?: string; rent?: number | string; features?: string;
    };

    try {
        const prompt = `Write a professional, attractive rental listing description in French for Benin real estate.
        Type: ${data.type}
        Location: ${data.location}
        Rent: ${data.rent} CFA
        Features: ${data.features}

        Keep it concise (max 3 sentences). Make it sound premium.`;

        const openai = new OpenAI({ apiKey: openaiKey.value() });
        const completion = await openai.chat.completions.create({
            messages: [{ role: "user", content: prompt }],
            model: "gpt-3.5-turbo",
        });

        return { description: completion.choices[0].message.content };
    } catch (e: unknown) {
        const err = e instanceof Error ? e : new Error(String(e));
        console.error("AI Error:", err);
        // Fallback so the dashboard never gets stuck if OpenAI is down or quota is hit.
        return {
            description: `Magnifique ${data.type} à ${data.location}. Loyer: ${data.rent} CFA. Contactez-nous pour visiter!`,
        };
    }
});

// ─── 3. EMAIL RECEIPTS ─────────────────────────────────────────────────────

/**
 * Sends an HTML payment receipt. The recipient is always derived
 * server-side from the tenant record — callers cannot specify the
 * destination email. All interpolated user data is HTML-escaped.
 */
export const emailReceipt = onCall({ secrets: [emailUser, emailPass] }, async (request) => {
    const data = request.data as {
        tenantId: unknown;
        amount: unknown;
        date: unknown;
        paymentId: unknown;
    };

    if (typeof data.tenantId !== "string") {
        throw new HttpsError("invalid-argument", "tenantId is required.");
    }
    if (typeof data.amount !== "number" || !Number.isFinite(data.amount) || data.amount < 0) {
        throw new HttpsError("invalid-argument", "amount must be a non-negative number.");
    }

    const tenant = await authorizeForTenant(request, data.tenantId);
    // Cap outbound mail per caller so the Gmail account can't be used to
    // spam a tenant (or burn the daily sending quota).
    await enforceRateLimit(`email-receipt:${request.auth?.uid}`, 20, 60 * 60 * 1000);
    const recipient = typeof tenant.email === "string" ? tenant.email.trim() : "";
    if (!recipient) {
        throw new HttpsError("failed-precondition", "Tenant has no email on file.");
    }

    const transporter = nodemailer.createTransport({
        service: "gmail",
        auth: {
            user: emailUser.value(),
            pass: emailPass.value(),
        },
    });

    const tenantName = escapeHtml(tenant.name);
    const date = escapeHtml(data.date);
    const paymentId = escapeHtml(data.paymentId);
    const amountStr = escapeHtml(data.amount.toLocaleString());

    const mailOptions = {
        from: `"Xwegbe Vivi" <${emailUser.value()}>`,
        to: recipient,
        subject: `Payment Receipt - ${date}`,
        html: `
            <div style="font-family: Arial, sans-serif; padding: 20px; border: 1px solid #ddd; max-width: 500px;">
                <h2 style="color: #007A80;">Payment Receipt</h2>
                <p>Dear ${tenantName},</p>
                <p>Thank you for your payment.</p>
                <table style="width: 100%; margin: 20px 0;">
                    <tr><td><strong>Amount:</strong></td><td>${amountStr} CFA</td></tr>
                    <tr><td><strong>Date:</strong></td><td>${date}</td></tr>
                    <tr><td><strong>Reference:</strong></td><td>#${paymentId}</td></tr>
                </table>
                <p style="color: green; font-weight: bold;">PAID</p>
                <hr>
                <p style="font-size: 0.8rem; color: #888;">Xwegbe Vivi Management</p>
            </div>
        `,
    };

    try {
        await transporter.sendMail(mailOptions);
        return { success: true };
    } catch (e: unknown) {
        console.error("Email Error:", e);
        const message = e instanceof Error ? e.message : String(e);
        throw new HttpsError("internal", "Failed to send email: " + message);
    }
});

// ─── 4. SCHEDULED MONTHLY BILLING ──────────────────────────────────────────

const BILLING_TIME_ZONE = "Africa/Porto-Novo";

/**
 * "YYYY-MM" for `date` as seen in Benin. Cloud Functions run in UTC, and the
 * job fires at 00:00 Benin time = 23:00 UTC on the LAST day of the previous
 * month — so `date.getMonth()` labelled every run with the wrong month.
 */
export function billingMonthFor(date: Date): string {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: BILLING_TIME_ZONE,
        year: "numeric",
        month: "2-digit",
    }).formatToParts(date);
    const year = parts.find((p) => p.type === "year")?.value;
    const month = parts.find((p) => p.type === "month")?.value;
    return `${year}-${month}`;
}

/**
 * Runs at midnight on the 1st of each month (Benin time). Charges each
 * long-term tenant's `monthlyRent` against their balance and records ONE
 * `billingHistory` doc PER LANDLORD, scoped with `ownerId` and the per-tenant
 * snapshots so `handleUndoBilling` can reverse exactly the deltas applied.
 *
 * The history doc has a deterministic id (`{ownerId}_{YYYY-MM}`, shared with
 * the dashboard's manual "start month") and is `create()`d in the same batch
 * as the first chunk of charges, so a landlord can never be billed twice for
 * one month — not by a scheduler retry, nor by a race with the manual button.
 */
export const scheduledMonthlyBilling = onSchedule(
    { schedule: "0 0 1 * *", timeZone: BILLING_TIME_ZONE },
    async () => {
        const db = admin.firestore();
        const now = new Date();
        const billingMonth = billingMonthFor(now);

        // Pull all tenants once, then group by ownerId.
        const tenantsSnap = await db.collection("tenants").get();
        type TenantWithRef = {
            ref: FirebaseFirestore.DocumentReference;
            monthlyRent: number;
        };
        const tenantsByOwner = new Map<string, TenantWithRef[]>();
        tenantsSnap.docs.forEach((docSnap) => {
            const t = docSnap.data();
            if (typeof t.ownerId !== "string" || !t.ownerId) return;
            if (t.type === "short-term") return;
            const rent = typeof t.monthlyRent === "number" && Number.isFinite(t.monthlyRent)
                ? t.monthlyRent : 0;
            if (rent <= 0) return;
            const list = tenantsByOwner.get(t.ownerId) ?? [];
            list.push({ ref: docSnap.ref, monthlyRent: rent });
            tenantsByOwner.set(t.ownerId, list);
        });

        let landlordsBilled = 0;
        let landlordsFailed = 0;
        let totalChargedAcrossPlatform = 0;

        for (const [ownerId, ownerTenants] of tenantsByOwner.entries()) {
            // One landlord's failure must not stop everyone after them
            // from being billed.
            try {
                // Per-landlord double-billing protection (also catches
                // manual runs recorded under legacy auto-generated ids).
                const existing = await db.collection("billingHistory")
                    .where("billingMonth", "==", billingMonth)
                    .where("ownerId", "==", ownerId)
                    .limit(1)
                    .get();
                if (!existing.empty) {
                    console.log(`[${ownerId}] ${billingMonth} already billed, skipping.`);
                    continue;
                }

                const totalRentAdded = ownerTenants.reduce((sum, tw) => sum + tw.monthlyRent, 0);
                const tenantSnapshots = ownerTenants.map((tw) => ({
                    tenantId: tw.ref.id,
                    rentAdded: tw.monthlyRent,
                }));
                const historyRef = db.collection("billingHistory").doc(`${ownerId}_${billingMonth}`);

                // Firestore batches cap at 500 writes; leave room for the
                // history doc in the first one.
                const CHUNK = 450;
                for (let i = 0; i < ownerTenants.length; i += CHUNK) {
                    const batch = db.batch();
                    if (i === 0) {
                        // create() fails if the doc exists → whole batch
                        // (and therefore every charge in it) is rejected.
                        batch.create(historyRef, {
                            billingMonth,
                            ownerId,
                            date: now.toISOString(),
                            tenantsCharged: ownerTenants.length,
                            totalRentAdded,
                            triggeredBy: "auto",
                            tenantSnapshots,
                        });
                    }
                    ownerTenants.slice(i, i + CHUNK).forEach((tw) => {
                        batch.update(tw.ref, {
                            balance: admin.firestore.FieldValue.increment(tw.monthlyRent),
                        });
                    });
                    await batch.commit();
                }

                landlordsBilled++;
                totalChargedAcrossPlatform += totalRentAdded;
                console.log(
                    `[${ownerId}] ${billingMonth}: ${ownerTenants.length} tenants, ${totalRentAdded} CFA.`,
                );
            } catch (e: unknown) {
                landlordsFailed++;
                console.error(`[${ownerId}] ${billingMonth} billing failed:`, e);
            }
        }

        console.log(
            `Monthly billing complete for ${billingMonth}: ` +
            `${landlordsBilled} landlords billed, ${landlordsFailed} failed, ` +
            `${totalChargedAcrossPlatform} CFA total.`,
        );
    },
);
