import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import { PaymentModal } from './PaymentModal';
import * as functions from 'firebase/functions';

// Mock firebase
vi.mock('./firebase', () => ({
  functions: {},
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn(),
  getFunctions: vi.fn(),
}));

// Mock Stripe
const mockStripe = {
  confirmPayment: vi.fn(),
};

const mockElements = {
  getElement: vi.fn(),
};

vi.mock('@stripe/react-stripe-js', () => ({
  Elements: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PaymentElement: () => <div data-testid="payment-element">Payment Element</div>,
  useStripe: () => mockStripe,
  useElements: () => mockElements,
}));

vi.mock('@stripe/stripe-js', () => ({
  loadStripe: vi.fn(() => Promise.resolve({})),
}));

const mockConfirmCardPayment = vi.fn();

describe('PaymentModal', () => {
  const defaultProps = {
    amount: 5000,
    tenantId: 't1',
    onSuccess: vi.fn(),
    onCancel: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // Mock creating payment intent
    (functions.httpsCallable as ReturnType<typeof vi.fn>).mockImplementation((_fns: unknown, name: string) =>
      name === 'confirmCardPayment' ? mockConfirmCardPayment : async () => ({ data: { clientSecret: 'test_secret' } })
    );
    mockConfirmCardPayment.mockResolvedValue({ data: { amount: 5000 } });
  });

  it('loads client secret and renders form', async () => {
    render(<PaymentModal {...defaultProps} />);

    expect(screen.getByText('Loading secure payment...')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('Card Payment')).toBeInTheDocument();
    });

    expect(screen.getByTestId('payment-element')).toBeInTheDocument();
    expect(screen.getByText('Pay 5,000 CFA')).toBeInTheDocument();
  });

  it('handles payment submission success', async () => {
    mockStripe.confirmPayment.mockResolvedValue({ paymentIntent: { id: 'pi_123', status: 'succeeded' } });

    render(<PaymentModal {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByText('Pay 5,000 CFA')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Pay 5,000 CFA'));

    await waitFor(() => {
      expect(mockStripe.confirmPayment).toHaveBeenCalled();
      // The server verifies and records the payment — and reports the amount.
      expect(mockConfirmCardPayment).toHaveBeenCalledWith({ tenantId: 't1', paymentIntentId: 'pi_123' });
      expect(defaultProps.onSuccess).toHaveBeenCalledWith(5000);
    });
  });

  it('does not report success when Stripe has not confirmed the payment', async () => {
    mockStripe.confirmPayment.mockResolvedValue({ paymentIntent: { id: 'pi_123', status: 'processing' } });

    render(<PaymentModal {...defaultProps} />);
    await waitFor(() => expect(screen.getByText('Pay 5,000 CFA')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Pay 5,000 CFA'));

    await waitFor(() => expect(screen.getByText(/has not been confirmed yet/)).toBeInTheDocument());
    expect(mockConfirmCardPayment).not.toHaveBeenCalled();
    expect(defaultProps.onSuccess).not.toHaveBeenCalled();
  });

  it('retries recording without charging the card again', async () => {
    mockStripe.confirmPayment.mockResolvedValue({ paymentIntent: { id: 'pi_123', status: 'succeeded' } });
    mockConfirmCardPayment.mockRejectedValueOnce(new Error('network'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(<PaymentModal {...defaultProps} />);
    await waitFor(() => expect(screen.getByText('Pay 5,000 CFA')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Pay 5,000 CFA'));

    await waitFor(() => expect(screen.getByText('Retry')).toBeInTheDocument());
    expect(defaultProps.onSuccess).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Retry'));

    await waitFor(() => expect(defaultProps.onSuccess).toHaveBeenCalledWith(5000));
    expect(mockStripe.confirmPayment).toHaveBeenCalledTimes(1);
    expect(mockConfirmCardPayment).toHaveBeenCalledTimes(2);
    errSpy.mockRestore();
  });

  it('handles payment submission error', async () => {
    mockStripe.confirmPayment.mockResolvedValue({ error: { message: 'Card declined' } });

    render(<PaymentModal {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByText('Pay 5,000 CFA')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Pay 5,000 CFA'));

    await waitFor(() => {
      expect(screen.getByText('Card declined')).toBeInTheDocument();
      expect(defaultProps.onSuccess).not.toHaveBeenCalled();
    });
  });

  it('disables pay button during processing', async () => {
    // Make confirmPayment hang forever to test processing state
    mockStripe.confirmPayment.mockImplementation(() => new Promise(() => {}));

    render(<PaymentModal {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByText('Pay 5,000 CFA')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Pay 5,000 CFA'));

    await waitFor(() => {
      expect(screen.getByText('Processing...')).toBeInTheDocument();
      expect(screen.getByText('Processing...')).toBeDisabled();
    });
  });

  it('shows loading state when client secret not yet loaded', () => {
    // Make the cloud function hang forever
    (functions.httpsCallable as ReturnType<typeof vi.fn>).mockReturnValue(
      () => new Promise(() => {})
    );

    render(<PaymentModal {...defaultProps} />);

    expect(screen.getByText('Loading secure payment...')).toBeInTheDocument();
  });

  it('renders cancel button and calls onCancel', async () => {
    render(<PaymentModal {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByText('Pay 5,000 CFA')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Cancel'));
    expect(defaultProps.onCancel).toHaveBeenCalled();
  });
});
