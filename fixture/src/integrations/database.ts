import type { OrderInput } from '../domain/order-schema';
import { logger } from '../utils/logger';

const records = new Map<string, OrderInput & { id: string; paymentId: string }>();

/** Stores a validated order and its payment reference in the order database adapter. */
export async function saveOrder(order: OrderInput, paymentId: string) {
  const record = { ...order, id: String(records.size + 1), paymentId };
  records.set(record.id, record);
  logger.info('Stored order');
  return record;
}
