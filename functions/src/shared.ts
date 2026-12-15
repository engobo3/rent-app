import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import * as admin from "firebase-admin";

/**
 * Authorize the caller against a tenant record. Returns the tenant doc data
 * on success; throws `permission-denied` otherwise.
 *
 * Allowed callers:
 *   - the tenant themselves (auth email matches tenant.email)
 *   - the tenant's landlord (auth uid matches tenant.ownerId)
 */
export async function authorizeForTenant(
    request: CallableRequest<unknown>,
    tenantId: string,
): Promise<FirebaseFirestore.DocumentData> {
    if (!request.auth) {
        throw new HttpsError("unauthenticated", "Sign in required.");
    }
    if (typeof tenantId !== "string" || !tenantId) {
        throw new HttpsError("invalid-argument", "tenantId is required.");
    }
    const tenantRef = admin.firestore().collection("tenants").doc(tenantId);
    const tenantSnap = await tenantRef.get();
    if (!tenantSnap.exists) {
        throw new HttpsError("not-found", "Tenant not found.");
    }
    const tenant = tenantSnap.data() as FirebaseFirestore.DocumentData;
    const callerUid = request.auth.uid;
    // Auth emails are lowercased by Firebase; tenant emails typed by a
    // landlord may not be. Compare case-insensitively.
    const callerEmail = request.auth.token?.email?.trim().toLowerCase();
    const tenantEmail = typeof tenant.email === "string" ? tenant.email.trim().toLowerCase() : "";
    const isTenant = !!callerEmail && callerEmail === tenantEmail;
    const isLandlord = callerUid === tenant.ownerId;
    if (!isTenant && !isLandlord) {
        throw new HttpsError("permission-denied", "Not authorized for this tenant.");
    }
    return tenant;
}

/**
 * Credit a provider-verified payment to a tenant's ledger, exactly once.
 *
 * `processedPayments/{provider}_{ref}` is the idempotency record: it is
 * created in the same transaction as the balance update, so a retry, a
 * double click or a replayed id can never credit the same charge twice.
 */
export async function recordVerifiedPayment(args: {
    tenantId: string;
    amount: number;
    method: string;
    provider: "stripe" | "fedapay";
    providerRef: string;
    recordedBy: string;
}): Promise<{ alreadyRecorded: boolean }> {
    const db = admin.firestore();
    const tenantRef = db.collection("tenants").doc(args.tenantId);
    const ledgerRef = db.collection("processedPayments").doc(`${args.provider}_${args.providerRef}`);
    return db.runTransaction(async (tx) => {
        const ledgerSnap = await tx.get(ledgerRef);
        if (ledgerSnap.exists) return { alreadyRecorded: true };
        const tenantSnap = await tx.get(tenantRef);
        if (!tenantSnap.exists) {
            throw new HttpsError("not-found", "Tenant not found.");
        }
        const now = new Date();
        tx.create(ledgerRef, {
            tenantId: args.tenantId,
            ownerId: tenantSnap.data()?.ownerId ?? null,
            amount: args.amount,
            provider: args.provider,
            providerRef: args.providerRef,
            recordedBy: args.recordedBy,
            recordedAt: now.toISOString(),
        });
        tx.update(tenantRef, {
            balance: admin.firestore.FieldValue.increment(-args.amount),
            payments: admin.firestore.FieldValue.arrayUnion({
                id: now.getTime(),
                uid: `${args.provider}:${args.providerRef}`,
                amount: args.amount,
                date: now.toLocaleDateString("fr-FR", { timeZone: "Africa/Porto-Novo" }),
                method: args.method,
                verified: true,
            }),
        });
        return { alreadyRecorded: false };
    });
}

