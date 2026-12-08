import { submitOrder } from '@core/services/order-service';
import { logger } from '../utils/logger';
import type { OrderInput } from '../domain/order-schema';

/** Handles POST /orders by passing the request payload to the order service. */
export async function createOrder(request: { body: OrderInput }) {
  const payload = request.body;
  logger.info('Received an order');
  return submitOrder(payload);
}
