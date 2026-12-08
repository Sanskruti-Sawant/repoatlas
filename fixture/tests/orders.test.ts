import { validateOrder } from '../src/domain/order-schema';

export function verifiesCurrencyNormalization() {
  return validateOrder({ sku: 'A1', amount: 4, currency: 'usd' }).currency === 'USD';
}
