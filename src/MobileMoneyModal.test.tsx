import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import { MobileMoneyModal } from './MobileMoneyModal';

import * as functions from 'firebase/functions';
import toast from 'react-hot-toast';

vi.mock('./firebase', () => ({ functions: {} }));
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn(), getFunctions: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

// Mock fedapay-reactjs: one button that completes with a transaction, one
// that reports the dialog closed without one.
vi.mock('fedapay-reactjs', () => ({
  FedaCheckoutButton: ({ options }: { options: { transaction: unknown; onComplete: (data: unknown) => void } }) => (
    <>
      <button onClick={() => options.onComplete({ reason: 1, transaction: { id: 987 } })}>
        Mock FedaPay Button
      </button>
      <button onClick={() => options.onComplete({ reason: 2 })}>Mock FedaPay Dismiss</button>
      <span data-testid="fedapay-transaction">{JSON.stringify(options.transaction)}</span>
    </>
  ),
}));

const mockConfirm = vi.fn();

describe('MobileMoneyModal', () => {
  const defaultProps = {
    amount: 5000,
    tenantId: 't1',
    onSuccess: vi.fn(),
    onCancel: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (functions.httpsCallable as ReturnType<typeof vi.fn>).mockReturnValue(mockConfirm);
    mockConfirm.mockResolvedValue({ data: { amount: 5000 } });
  });

  it('renders correct amount', () => {
    render(<MobileMoneyModal {...defaultProps} />);
    expect(screen.getByText(/Amount to Pay:/)).toHaveTextContent('5,000 CFA');
  });

  it('verifies the transaction server-side before reporting success', async () => {
    render(<MobileMoneyModal {...defaultProps} />);

    fireEvent.click(screen.getByText('Mock FedaPay Button'));

    await waitFor(() => expect(defaultProps.onSuccess).toHaveBeenCalledWith(5000));
    expect(functions.httpsCallable).toHaveBeenCalledWith(expect.anything(), 'confirmMobileMoneyPayment');
    expect(mockConfirm).toHaveBeenCalledWith({ tenantId: 't1', transactionId: '987' });
  });

  it('tags the FedaPay transaction with the tenant id', () => {
    render(<MobileMoneyModal {...defaultProps} />);
    expect(screen.getByTestId('fedapay-transaction')).toHaveTextContent('"custom_metadata":{"tenantId":"t1"}');
  });

  it('does not report success when the server cannot verify, and offers a retry', async () => {
    mockConfirm.mockRejectedValueOnce(new Error('not approved'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(<MobileMoneyModal {...defaultProps} />);

    fireEvent.click(screen.getByText('Mock FedaPay Button'));

    await waitFor(() => expect(screen.getByText('Retry verification')).toBeInTheDocument());
    expect(defaultProps.onSuccess).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalled();

    fireEvent.click(screen.getByText('Retry verification'));
    await waitFor(() => expect(defaultProps.onSuccess).toHaveBeenCalledWith(5000));
    errSpy.mockRestore();
  });

  it('calls onCancel when close button clicked', () => {
    render(<MobileMoneyModal {...defaultProps} />);

    fireEvent.click(screen.getByText('×'));

    expect(defaultProps.onCancel).toHaveBeenCalled();
  });

  it('renders modal title', () => {
    render(<MobileMoneyModal {...defaultProps} />);
    expect(screen.getByText('Mobile Money Payment')).toBeInTheDocument();
  });

  it('renders secure payment notice', () => {
    render(<MobileMoneyModal {...defaultProps} />);
    expect(screen.getByText(/Secure payment via FedaPay/i)).toBeInTheDocument();
  });

  it('does not call onSuccess when the checkout closes without a transaction', () => {
    render(<MobileMoneyModal {...defaultProps} />);

    fireEvent.click(screen.getByText('Mock FedaPay Dismiss'));

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(defaultProps.onSuccess).not.toHaveBeenCalled();
    expect(defaultProps.onCancel).toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalled();
  });

  it('renders with different amounts', () => {
    render(<MobileMoneyModal {...defaultProps} amount={150000} />);
    expect(screen.getByText(/150,000 CFA/)).toBeInTheDocument();
  });

  it('displays amount matching tenant balance', () => {
    const balance = 75000;
    render(<MobileMoneyModal {...defaultProps} amount={balance} />);
    expect(screen.getByText(/75,000 CFA/)).toBeInTheDocument();
  });
});
