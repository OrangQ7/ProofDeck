import { evidenceStory } from "../apps/vc-web-blue/src/evidence-story.ts";
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRankingScore } from '../apps/vc-web-blue/src/api.ts';
import { computeRankingScore as classic } from '../apps/vc-web/src/api.ts';
import { compareDeals, isSample } from '../apps/vc-web-blue/src/pipeline.ts';
import { scopeDeal } from '../apps/vc-web-blue/src/stage-scope.ts';
import { sampleFromSearch, samplePath } from '../apps/vc-web-blue/src/sample.ts';

test('Blue routes each training case to a separate demo, with explicit exit', () => {
  const path = '/v1/vc/deals/123/workspace';
  for (const [query, prefix] of [['?sample=cn', '/v1/demo'], ['?lang=en&sample=uk', '/v1/demo/uk']]) {
    const selected = sampleFromSearch(query);
    assert.equal(samplePath('/v1/demo/open', selected), prefix + '/open');
    assert.equal(samplePath(path, selected), prefix + '/vc/deals/123/workspace');
    assert.equal(samplePath('/v1/vc/valuation-template.xlsx', selected), prefix + '/vc/valuation-template.xlsx');
    assert.throws(() => samplePath('/unexpected', selected));
  }
  assert.equal(sampleFromSearch('?sample=other'), null);
  assert.equal(samplePath(path, sampleFromSearch('?lang=en')), path);
});

test('Blue respects the same scored coverage as the original investment review', () => {
  const deal = { screeningScore: 92, evidenceCoverage: 95, fundFit: 'pass' };
  for (const scoredCoverage of [undefined, null, 0, 25, 95, 100]) {
    for (const fundFit of ['fail', 'pass', null]) {
      const item = { ...deal, scoredCoverage, fundFit };
      assert.equal(computeRankingScore(item), classic(item));
    }
  }
  const sparse = { ...deal, scoredCoverage: 5 };
  assert.ok(compareDeals(sparse, { ...deal, screeningScore: 80 }, 'rank', false) > 0);
});

test('Blue keeps local checks and out-of-scope projects out of investment rankings', () => {
  const base = { companyName: 'Example', stage: 'Seed', sector: 'B2B AI', screeningScore: 94,
    fundFit: 'pass', suggestedResult: 'proceed', evidenceCoverage: 75 };
  const local = scopeDeal({ ...base, model: 'local-evidence-constrained-v1', sample: true });
  assert.equal(isSample(local), true);
  assert.equal(local.screeningScore, null);
  assert.equal(local.suggestedResult, null);
  const later = scopeDeal({ ...base, stage: 'Series C' });
  assert.equal(later.screeningScore, null);
  assert.equal(later.suggestedResult, 'check_only');
  assert.equal(scopeDeal(base).screeningScore, 94);
});

test('Blue labels each ARR source and preserves the magnitude of the gap', () => {
  const row = (name, amount) => ({ materialTitle: name, value: amount + ' GBP/year', quote: '', evidenceId: name });
  const subject = { metricKey: 'arr', periodLabel: '2026-11', sources: [
    row('Brackenfield-Finance.pdf', 900000), row('Brackenfield-Seed.pdf', 1200000)
  ] };
  const story = evidenceStory(subject, false);
  assert.deepEqual(story.sources.map(s => [s.label, s.number]), [['Pitch deck ARR', '£1.2m'], ['Finance ARR', '£900k']]);
  assert.equal(story.gap.number, '£300k');
  assert.equal(story.gap.unit, '/yr');
  assert.equal(evidenceStory(subject, true).gap.number, '300,000');
  subject.sources[0].value = '900000 USD/year';
  assert.equal(evidenceStory(subject, false).gap, null);
});
