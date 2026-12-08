/** Normalizes currency codes before validation and payment requests. */
export function normalizeCurrency(value: string) {
  return value.trim().toUpperCase();
}
