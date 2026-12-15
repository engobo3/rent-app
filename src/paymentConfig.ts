/**
 * Mobile money (FedaPay) is switched off until a FedaPay account exists.
 *
 * Online payments are only credited after a Cloud Function verifies them
 * with the provider, and FedaPay verification needs a secret key we don't
 * have yet — so offering the button would take a payment we can't record.
 *
 * To enable: see the note above the commented `confirmMobileMoneyPayment`
 * export in functions/src/index.ts, put the matching public key in
 * MobileMoneyModal.tsx, then set this to true.
 */
export const MOBILE_MONEY_ENABLED: boolean = false;
