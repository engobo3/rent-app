import { onCall, HttpsError } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { authorizeForTenant, recordVerifiedPayment } from "./shared";

const fedapayKey = defineSecret("FEDAPAY_SECRET_KEY");

/** FedaPay statuses that mean the customer's money was collected. */
const FEDAPAY_PAID_STATUSES = new Set(["approved", "transferred"]);

/**
 * Called by the client after the FedaPay checkout closes. We look the
 * transaction up with our secret key and only credit it if FedaPay says it
 * is approved AND it carries this tenant's id in `custom_metadata` (set by
 * the checkout widget), so another customer's transaction id can't be reused.
 */
export const confirmMobileMoneyPayment = onCall({ secrets: [fedapayKey] }, async (request) => {
    const data = request.data as { tenantId: unknown; transactionId: unknown };
    if (typeof data.tenantId !== "string") {
        throw new HttpsError("invalid-argument", "tenantId is required.");
    }
    const transactionId = String(data.transactionId ?? "");
    if (!/^\d{1,20}$/.test(transactionId)) {
        throw new HttpsError("invalid-argument", "transactionId is required.");
    }
    await authorizeForTenant(request, data.tenantId);

    const key = fedapayKey.value();
    // Test keys only work against the sandbox server and vice versa.
    const base = key.startsWith("sk_live") ? "https://api.fedapay.com" : "https://sandbox-api.fedapay.com";
    const resp = await fetch(`${base}/v1/transactions/${transactionId}`, {
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    });
    if (resp.status === 404) {
        throw new HttpsError("not-found", "Transaction not found.");
    }
    if (!resp.ok) {
        console.error("FedaPay lookup failed:", resp.status);
        throw new HttpsError("unavailable", "Could not verify the payment with FedaPay.");
    }
    const body = (await resp.json()) as Record<string, unknown>;
    // The API has returned the object both bare and wrapped; accept either.
    const txn = (body["v1/transaction"] ?? body) as {
        status?: unknown; amount?: unknown; custom_metadata?: Record<string, unknown> | null;
    };

    if (typeof txn.status !== "string" || !FEDAPAY_PAID_STATUSES.has(txn.status)) {
        throw new HttpsError("failed-precondition", `Payment is not complete (status: ${String(txn.status)}).`);
    }
    if (String(txn.custom_metadata?.tenantId ?? "") !== data.tenantId) {
        throw new HttpsError("permission-denied", "Payment does not belong to this tenant.");
    }
    const amount = Number(txn.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
        throw new HttpsError("failed-precondition", "Payment has no amount.");
    }

    const result = await recordVerifiedPayment({
        tenantId: data.tenantId,
        amount,
        method: "Mobile Money",
        provider: "fedapay",
        providerRef: transactionId,
        recordedBy: request.auth?.uid ?? "unknown",
    });
    return { amount, alreadyRecorded: result.alreadyRecorded };
});
