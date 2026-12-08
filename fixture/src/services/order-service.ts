import { validateOrder } from '../domain/order-schema';
import { saveOrder } from '../integrations/database';
import { chargePayment } from '../integrations/payments';
import { logger } from '../utils/logger';

/** Validates an incoming order, charges the payment provider, and persists the result. */
export async function submitOrder(input: unknown) {
  const order = validateOrder(input);
  const payment = await chargePayment(order);
  const record = await saveOrder(order, payment.id);
  logger.info('Order recorded');
  return record;
}
