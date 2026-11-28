import React, { useEffect, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { formatZAR } from '../data/noniseData';

const API_BASE = 'https://mygrafix-dashboard-worker.mygrafix.workers.dev';

const STATUS_STEPS = [
  { key: 'paid', label: 'Payment received' },
  { key: 'processing', label: 'Preparing your order' },
  { key: 'ready', label: 'Ready' },
  { key: 'out_for_delivery', label: 'Out for delivery' },
  { key: 'delivered', label: 'Delivered' },
];

interface TrackedOrder {
  reference: string;
  status: string;
  statusUpdatedAt?: string;
  total?: number | string;
  items?: Array<{ name?: string; quantity?: number } | string>;
  fulfillment?: string;
  placedAt?: string;
  customerName?: string;
}

function statusRank(status: string): number {
  if (status === 'completed') return STATUS_STEPS.length - 1;
  return STATUS_STEPS.findIndex((step) => step.key === status);
}

export const TrackOrderPage: React.FC = () => {
  const [reference, setReference] = useState('');
  const [email, setEmail] = useState('');
  const [order, setOrder] = useState<TrackedOrder | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // Read ?ref= after mount so the prerendered HTML and first client render match.
  useEffect(() => {
    const ref = new URLSearchParams(window.location.search).get('ref');
    if (ref) setReference(ref);
  }, []);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setOrder(null);
    setLoading(true);

    try {
      const params = new URLSearchParams({
        clientId: 'nonise-florist',
        reference: reference.trim(),
        email: email.trim(),
      });
      const response = await fetch(`${API_BASE}/api/public/order?${params}`);
      const body = await response.json();
      if (!response.ok || !body.success) {
        setError('We could not find an order with that reference and email.');
        return;
      }
      setOrder(body.order as TrackedOrder);
    } catch {
      setError('Could not check your order right now. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const isClosed = order?.status === 'cancelled' || order?.status === 'refunded';
  const steps =
    order?.fulfillment === 'collection'
      ? STATUS_STEPS.filter((step) => step.key !== 'out_for_delivery')
      : STATUS_STEPS;
  const rank = order ? statusRank(order.status) : -1;

  return (
    <div className="bg-[#FDFBF7] text-[#1B1C1A]">
      <section className="max-w-3xl mx-auto px-4 sm:px-6 py-16 sm:py-24">
        <div className="text-center space-y-3">
          <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#C5A059]">
            Order tracking
          </p>
          <h1 className="font-editorial text-3xl sm:text-5xl text-[#2F1B2E]">
            Where are your flowers?
          </h1>
          <p className="text-sm sm:text-base text-[#584144] max-w-xl mx-auto">
            Enter your order reference and the email address used at checkout to see the latest
            status.
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="mt-10 bg-white border border-[#EFE8DC] rounded-sm p-6 sm:p-8 space-y-5"
        >
          <div className="grid sm:grid-cols-2 gap-4">
            <label className="block">
              <span className="text-xs font-semibold tracking-[0.08em] uppercase text-[#584144]">
                Order reference
              </span>
              <input
                required
                value={reference}
                onChange={(event) => setReference(event.target.value)}
                placeholder="NF-2026-1234"
                className="mt-1.5 w-full rounded-sm border border-[#E2D9CB] bg-[#FDFBF7] px-3.5 py-2.5 text-sm text-[#1B1C1A] focus:outline-none focus:ring-2 focus:ring-[#48654C]"
              />
            </label>
            <label className="block">
              <span className="text-xs font-semibold tracking-[0.08em] uppercase text-[#584144]">
                Email used at checkout
              </span>
              <input
                required
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                className="mt-1.5 w-full rounded-sm border border-[#E2D9CB] bg-[#FDFBF7] px-3.5 py-2.5 text-sm text-[#1B1C1A] focus:outline-none focus:ring-2 focus:ring-[#48654C]"
              />
            </label>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="btn-editorial inline-flex w-full items-center justify-center gap-2 rounded-sm bg-[#2F1B2E] px-5 py-3 text-sm font-semibold text-white hover:bg-[#42273f] disabled:cursor-wait disabled:opacity-70"
          >
            <Search className="h-4 w-4" aria-hidden="true" />
            {loading ? 'Checking…' : 'Check order status'}
          </button>

          {error && (
            <p role="alert" className="text-sm text-[#B3122F]">
              {error}
            </p>
          )}
        </form>

        {order && (
          <div className="mt-8 bg-white border border-[#EFE8DC] rounded-sm p-6 sm:p-8 space-y-6">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#EFE8DC] pb-4">
              <div>
                <p className="text-[11px] font-semibold tracking-[0.12em] uppercase text-[#C5A059]">
                  Order {order.reference}
                </p>
                <h2 className="font-editorial text-2xl text-[#2F1B2E] mt-1">
                  {isClosed
                    ? order.status === 'cancelled'
                      ? 'Order cancelled'
                      : 'Order refunded'
                    : STATUS_STEPS.find((step) => step.key === order.status)?.label ||
                      'Order update'}
                </h2>
              </div>
              {order.total !== undefined && order.total !== null && (
                <span className="text-sm font-semibold text-[#2F1B2E]">
                  {formatZAR(Number(order.total))}
                </span>
              )}
            </div>

            {!isClosed && (
              <ol className="space-y-4">
                {steps.map((step, index) => {
                  const stepRank = statusRank(step.key);
                  const complete = rank >= stepRank;
                  const current = rank === stepRank;
                  return (
                    <li key={step.key} className="flex items-start gap-3">
                      <span
                        className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${
                          complete
                            ? 'border-[#3E5B42] bg-[#3E5B42] text-white'
                            : 'border-[#E2D9CB] bg-[#FDFBF7] text-[#B8A99A]'
                        }`}
                      >
                        {complete ? (
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <span className="text-[10px] font-semibold">{index + 1}</span>
                        )}
                      </span>
                      <div>
                        <p
                          className={`text-sm font-semibold ${
                            current ? 'text-[#2F1B2E]' : 'text-[#584144]'
                          }`}
                        >
                          {step.label}
                        </p>
                        {current && order.statusUpdatedAt && (
                          <p className="text-xs text-[#8A7A6D]">
                            Updated {new Date(order.statusUpdatedAt).toLocaleDateString()}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}

            {Array.isArray(order.items) && order.items.length > 0 && (
              <div className="border-t border-[#EFE8DC] pt-4">
                <h3 className="text-[11px] font-semibold tracking-[0.12em] uppercase text-[#584144] mb-2">
                  Items
                </h3>
                <ul className="space-y-1.5 text-sm text-[#584144]">
                  {order.items.map((item, index) => {
                    const name = typeof item === 'string' ? item : item.name;
                    const quantity = typeof item === 'string' ? 1 : item.quantity || 1;
                    return (
                      <li key={index}>
                        {quantity > 1 ? `${quantity} × ` : ''}
                        {name}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {order.fulfillment && (
              <p className="border-t border-[#EFE8DC] pt-4 text-xs text-[#8A7A6D]">
                Fulfilment: {order.fulfillment}
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
