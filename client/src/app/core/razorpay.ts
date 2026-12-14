import { PaymentProof } from './api.service';

declare global {
  interface Window { Razorpay?: new (opts: Record<string, unknown>) => { open(): void; on(ev: string, cb: (r: any) => void): void } }
}

let loading: Promise<void> | null = null;

export function loadCheckoutScript(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = () => resolve();
    s.onerror = () => { loading = null; reject(new Error('Could not load Razorpay. Check your internet connection.')); };
    document.head.appendChild(s);
  });
  return loading;
}

export interface CheckoutArgs {
  keyId: string;
  orderId: string;
  amountPaise: number;
  prefill: { name: string; email: string; contact: string };
  description: string;
}

/** Resolves with the payment proof, or rejects with Error('dismissed') / Error(<failure reason>). */
export async function openCheckout(a: CheckoutArgs): Promise<PaymentProof> {
  await loadCheckoutScript();
  return new Promise<PaymentProof>((resolve, reject) => {
    const rz = new window.Razorpay!({
      key: a.keyId,
      amount: a.amountPaise,
      currency: 'INR',
      name: 'MPL Auction',
      description: a.description,
      order_id: a.orderId,
      prefill: a.prefill,
      theme: { color: '#0b5d3b' },
      handler: (resp: PaymentProof) => resolve(resp),
      modal: { ondismiss: () => reject(new Error('dismissed')) },
    });
    rz.on('payment.failed', (r: any) => reject(new Error(r?.error?.description || 'Payment failed')));
    rz.open();
  });
}
