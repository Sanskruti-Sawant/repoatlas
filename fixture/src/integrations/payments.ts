import type { OrderInput } from '../domain/order-schema';
import { normalizeCurrency } from '../utils/currency';

/** Sends the amount and currency to an external payment endpoint. */
export async function chargePayment(order: OrderInput) {
  const response = await fetch('https://payments.example.test/charges', {
    method: 'POST',
    body: JSON.stringify({ amount: order.amount, currency: normalizeCurrency(order.currency) }),
  });
  return response.json() as Promise<{ id: string }>;
}
