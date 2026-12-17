import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comparableReviewDisagreements } from '../apps/vc-web/src/review-comparison.ts';

const fact = (amount, unit, period, basis='reported') => ({ metric: 'arr', period, basis, amount, unit });
const compare = (...facts) => comparableReviewDisagreements(facts.map(f => ({ facts: [f] })));

test('review compares the same currency and period, not converted or unidentified observations', () => {
  assert.deepEqual(compare(fact(1_200_000, 'GBP/year', 'FY2025'), fact(1_500_000, 'USD/year', 'FY2025')), []);
  assert.deepEqual(compare(fact(1_200_000, 'GBP/year', ''), fact(1_500_000, 'GBP/year', '')), []);
  assert.deepEqual(compare(fact(1_200_000, 'GBP/year', 'FY2025'), fact(1_500_000, 'GBP/year', 'FY2024')), []);
  assert.deepEqual(compare(fact(1_200_000, 'GBP/year', 'FY2025'), fact(1_500_000, 'GBP/year', 'FY2025', 'forecast')), []);
  assert.deepEqual(compare(
    fact(1_200_000, 'GBP/year', 'FY2025'),
    fact(1_200_000, 'GBP/year', 'FY2025'),
    fact(1_500_000, 'USD/year', 'FY2025'),
    fact(900_000, 'GBP/year', 'FY2025'),
  ), [{ metric:'arr', period:'FY2025', basis:'reported', unit:'GBP/year', amounts:[1_200_000, 900_000] }]);
});
