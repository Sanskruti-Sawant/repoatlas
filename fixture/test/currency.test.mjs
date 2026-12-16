import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCurrency } from '../src/utils/currency.ts';

test('trims and capitalizes a currency code', () => {
  assert.equal(normalizeCurrency(' usd '), 'USD');
});
