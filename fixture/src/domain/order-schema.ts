import { normalizeCurrency } from '../utils/currency';

export interface OrderInput {
  sku: string;
  amount: number;
  currency: string;
}

/** Validates the order payload and normalizes its currency before processing. */
export function validateOrder(input: unknown): OrderInput {
  const order = input as Partial<OrderInput>;
  if (!order.sku || typeof order.amount !== 'number' || order.amount <= 0) {
    throw new Error('An order requires a SKU and a positive amount');
  }
  return { sku: order.sku, amount: order.amount, currency: normalizeCurrency(order.currency ?? 'USD') };
}
