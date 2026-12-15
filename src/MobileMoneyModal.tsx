import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FedaCheckoutButton } from 'fedapay-reactjs';
import toast from 'react-hot-toast';
import { httpsCallable } from 'firebase/functions';
import { functions } from './firebase';

interface MobileMoneyModalProps {
    amount: number;
    tenantId: string;
    /** Email used by FedaPay to deliver receipts. */
    tenantEmail: string;
    /** Display name passed to FedaPay (used on receipts / dashboard). */
    tenantName: string;
    /** Called with the amount the server verified and credited. */
    onSuccess: (amount: number) => void;
    onCancel: () => void;
}

interface FedaPayCompletion {
    reason?: unknown;
    transaction?: { id?: number | string } | null;
}

export function MobileMoneyModal({
    amount,
    tenantId,
    tenantEmail,
    tenantName,
    onSuccess,
    onCancel,
}: MobileMoneyModalProps) {
    const { t } = useTranslation(['tenant', 'common']);
    const [isVerifying, setIsVerifying] = useState(false);
    // Transaction whose verification failed (e.g. network) and can be retried
    // without paying again.
    const [unverifiedTxId, setUnverifiedTxId] = useState<string | null>(null);

    /**
     * The widget's "completed" signal is only a hint. The backend looks the
     * transaction up with FedaPay and credits the tenant if — and only if —
     * FedaPay reports it approved.
     */
    const verifyPayment = async (transactionId: string) => {
        setIsVerifying(true);
        try {
            const confirm = httpsCallable<
                { tenantId: string; transactionId: string },
                { amount: number }
            >(functions, 'confirmMobileMoneyPayment');
            const result = await confirm({ tenantId, transactionId });
            setUnverifiedTxId(null);
            onSuccess(result.data?.amount ?? amount);
        } catch (e) {
            console.error('confirmMobileMoneyPayment failed:', e);
            setUnverifiedTxId(transactionId);
            toast.error(t('mobileMoneyModal.verifyFailed', { reference: transactionId }));
        } finally {
            setIsVerifying(false);
        }
    };

    // Sandbox public key — fine to ship in the client bundle. Swap to a
    // live key via env var when going to production.
    const PUBLIC_KEY = 'pk_sandbox_vE_32y3wM8336-72M7_315-L';

    // Split the display name into first/last so the FedaPay dashboard shows
    // something readable rather than a Firestore doc id.
    const [firstName, ...rest] = (tenantName || 'Tenant').trim().split(/\s+/);
    const lastName = rest.length > 0 ? rest.join(' ') : firstName;

    const checkoutEmbedOptions = {
        public_key: PUBLIC_KEY,
        transaction: {
            amount,
            description: t('mobileMoneyModal.rentPayment', { tenantId }),
            // Binds the FedaPay transaction to this tenant; the backend
            // refuses to credit a transaction tagged for someone else.
            custom_metadata: { tenantId },
        },
        currency: { iso: 'XOF' },
        customer: {
            email: tenantEmail,
            firstname: firstName || 'Tenant',
            lastname: lastName || 'Tenant',
        },
        button: {
            text: t('mobileMoneyModal.payButton', { amount: amount.toLocaleString() }),
            class: 'fedapay-button',
        },
        onComplete: (resp: FedaPayCompletion) => {
            const dismissed = (window as unknown as { FedaPay?: { DIALOG_DISMISSED?: unknown } })
                .FedaPay?.DIALOG_DISMISSED;
            const txId = resp?.transaction?.id;
            const wasDismissed = dismissed !== undefined && resp?.reason === dismissed;
            if (txId !== undefined && txId !== null && !wasDismissed) {
                void verifyPayment(String(txId));
                return;
            }
            // Surface failure to the user instead of leaving the modal
            // stuck open with no indication of what happened.
            toast.error(t('mobileMoneyModal.paymentNotCompleted'));
            onCancel();
        },
    };

    return (
        <div className="modal-overlay">
            <div className="modal-content">
                <style>{`
                    .fedapay-button {
                        background-color: #FFCC00;
                        color: #000;
                        border: none;
                        padding: 10px 20px;
                        border-radius: 5px;
                        cursor: pointer;
                        font-size: 1rem;
                        width: 100%;
                        font-weight: bold;
                    }
                `}</style>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '20px' }}>
                    <h2>{t('mobileMoneyModal.title')}</h2>
                    <button onClick={onCancel} type="button" style={{ background: 'transparent', color: 'black', fontSize: '1.5rem', border: 'none', cursor: 'pointer' }}>×</button>
                </div>

                <p style={{ marginBottom: '20px' }}>
                    {t('mobileMoneyModal.amountToPay')} <strong>{amount.toLocaleString()} CFA</strong>
                </p>

                {isVerifying ? (
                    <p style={{ textAlign: 'center', fontWeight: 600 }}>{t('mobileMoneyModal.verifying')}</p>
                ) : unverifiedTxId ? (
                    <button type="button" className="fedapay-button" onClick={() => verifyPayment(unverifiedTxId)}>
                        {t('mobileMoneyModal.retryVerify')}
                    </button>
                ) : (
                    <FedaCheckoutButton options={checkoutEmbedOptions} />
                )}

                <p style={{ fontSize: '0.8rem', color: '#666', marginTop: '15px' }}>
                    {t('mobileMoneyModal.securePayment')}
                </p>
            </div>
        </div>
    );
}
