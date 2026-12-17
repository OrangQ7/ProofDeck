import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractAllClaimFields } from '../apps/gateway/src/modules/vc-screening/claim-service.ts';

const facts = text => extractAllClaimFields(text).filter(c => c.metricKey)
  .map(c => [c.metricKey, c.normalizedValueNumeric, c.normalizedUnit, c.periodLabel]);

test('dollar prefixes on the measured value survive source extraction', () => {
  for (const [symbol, iso] of [['A$', 'AUD'], ['HK$', 'HKD'], ['CA$', 'CAD'], ['NZ$', 'NZD'], ['S$', 'SGD'], ['US$', 'USD'], ['$', 'USD']]) {
    assert.deepEqual(facts('FY2025 revenue was ' + symbol + '2.8m.'), [['revenue', 2800000, iso, 'FY2025']]);
  }
  assert.deepEqual(facts('FY2025 HK$1.25m ARR'), [['arr',1250000,'HKD/year','FY2025']]);
});

test('a sentence starting with a new fiscal year keeps its own value and unit', () => {
  assert.deepEqual(facts('FY2025 ARR was US$1.65m. FY2024 ARR was HK$1.2m.'), [
    ['arr',1650000,'USD/year','FY2025'], ['arr',1200000,'HKD/year','FY2024'],
  ]);
});

test('a parenthesized accounting margin is negative while a positive field stays positive', () => {
  assert.deepEqual(facts('Gross margin (FY2025): (12.5%)'), [['gross_margin',-12.5,'percent','FY2025']]);
  assert.deepEqual(facts('Gross margin (FY2025): 12.5%'), [['gross_margin',12.5,'percent','FY2025']]);
});
