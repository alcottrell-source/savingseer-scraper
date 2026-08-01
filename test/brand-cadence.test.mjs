// Guards for seo/brand-cadence.mjs — the per-brand rhythm facts that replaced
// the identical UK-calendar boilerplate on every /brand/ page.
//
// The load-bearing rule here is that the copy stays DESCRIPTIVE. Tide does not
// predict sale dates (PRD §4.4); it reports what it has verified. The
// confidence tiers are what keep that honest when history is thin.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brandCadence, cadenceConfidence, cadenceSentence, cadenceFaqAnswer } from '../seo/brand-cadence.mjs';
import { buildEpisodes, fmtMonth } from '../seo/render.mjs';

const TODAY = new Date(Date.UTC(2026, 7, 1)); // 1 Aug 2026

const cyc = (start, end, pct = null) => ({ brand_id: 'B1', start_date: start, end_date: end, max_discount_pct: pct, sale_type: 'percent_off' });

test('cadenceConfidence tiers on completed-episode count', () => {
  assert.equal(cadenceConfidence(0), 'none');
  assert.equal(cadenceConfidence(1), 'none');
  assert.equal(cadenceConfidence(2), 'thin');
  assert.equal(cadenceConfidence(3), 'ok');
  assert.equal(cadenceConfidence(9), 'ok');
});

test('brandCadence measures gaps end-to-next-start', () => {
  const eps = buildEpisodes([
    cyc('2026-01-01', '2026-01-11', 40),
    cyc('2026-03-01', '2026-03-11', 50),
    cyc('2026-05-01', '2026-05-11', 60),
  ], TODAY);
  const c = brandCadence(eps, TODAY);
  assert.equal(c.completedCount, 3);
  // 11 Jan → 1 Mar = 49 days; 11 Mar → 1 May = 51 days.
  assert.deepEqual(c.gapsDays, [49, 51]);
  assert.equal(c.medianGapDays, 50);
  assert.equal(c.confidence, 'ok');
  // 11 May → 1 Aug 2026
  assert.equal(c.daysSinceLastEnd, 82);
  assert.deepEqual(c.monthsSeen, [1, 3, 5]);
});

test('brandCadence ignores the live episode when computing gaps', () => {
  const eps = buildEpisodes([
    cyc('2026-01-01', '2026-01-11', 40),
    cyc('2026-03-01', '2026-03-11', 50),
    cyc('2026-07-20', null, 60), // live
  ], TODAY);
  const c = brandCadence(eps, TODAY);
  assert.equal(c.onRecord, 3);
  assert.equal(c.completedCount, 2);
  assert.deepEqual(c.gapsDays, [49]);
  assert.equal(c.confidence, 'thin');
  // Last COMPLETED, not the live one.
  assert.equal(c.lastCompleted.end, '2026-03-11');
});

test('brandCadence handles a single episode and a live-only brand', () => {
  const one = brandCadence(buildEpisodes([cyc('2026-01-01', '2026-01-11', 40)], TODAY), TODAY);
  assert.equal(one.confidence, 'none');
  assert.deepEqual(one.gapsDays, []);
  assert.equal(one.medianGapDays, null);

  const liveOnly = brandCadence(buildEpisodes([cyc('2026-07-20', null, 60)], TODAY), TODAY);
  assert.equal(liveOnly.completedCount, 0);
  assert.equal(liveOnly.confidence, 'none');
  assert.equal(liveOnly.daysSinceLastEnd, null);
  assert.equal(liveOnly.lastCompleted, null);

  const empty = brandCadence([], TODAY);
  assert.equal(empty.onRecord, 0);
  assert.equal(empty.confidence, 'none');
});

test('brandCadence drops overlapping cycles rather than reporting a negative gap', () => {
  const eps = buildEpisodes([
    cyc('2026-01-01', '2026-02-01', 40),
    cyc('2026-01-15', '2026-02-10', 50), // overlaps the previous — data error
  ], TODAY);
  const c = brandCadence(eps, TODAY);
  assert.deepEqual(c.gapsDays, [], 'no positive gap, so nothing to claim');
  assert.equal(c.medianGapDays, null);
});

test('cadenceSentence says nothing when history cannot support a claim', () => {
  const c = brandCadence(buildEpisodes([cyc('2026-01-01', '2026-01-11', 40)], TODAY), TODAY);
  assert.equal(cadenceSentence('Boden', c), null, 'caller must fall back to the calendar line');
});

test('cadenceSentence states the record and never forecasts', () => {
  const eps = buildEpisodes([
    cyc('2026-01-01', '2026-01-11', 40),
    cyc('2026-03-01', '2026-03-11', 50),
    cyc('2026-05-01', '2026-05-18', 60),
  ], TODAY);
  const s = cadenceSentence('Boden', brandCadence(eps, TODAY));
  assert.match(s, /Tide has recorded 3 Boden sales/);
  assert.match(s, /typically about \d+ weeks apart/);
  assert.match(s, /The last one ran 18 days, up to 60% off/);
  // No forward-looking language anywhere.
  assert.doesNotMatch(s, /will |expect|next sale (is|will)|due |predict/i);
});

test('cadenceSentence avoids "typically" on a two-episode brand', () => {
  const eps = buildEpisodes([
    cyc('2026-01-01', '2026-01-11', 40),
    cyc('2026-03-01', '2026-03-11', 50),
  ], TODAY);
  const s = cadenceSentence('Joules', brandCadence(eps, TODAY));
  assert.match(s, /Tide has recorded 2 Joules sales, about 7 weeks apart/);
  assert.doesNotMatch(s, /typically/, 'two points is an interval, not a pattern');
});

test('cadenceSentence omits the discount clause when the % is unrecorded', () => {
  const eps = buildEpisodes([
    cyc('2026-01-01', '2026-01-11', null),
    cyc('2026-03-01', '2026-03-11', null),
    cyc('2026-05-01', '2026-05-11', null),
  ], TODAY);
  const s = cadenceSentence('Jigsaw', brandCadence(eps, TODAY));
  assert.doesNotMatch(s, /up to/);
  assert.doesNotMatch(s, /null|undefined|NaN/);
});

test('cadenceFaqAnswer always says something true, cadence or not', () => {
  const stats = { onRecord: 1, avgLength: 10, deepest: 40, oldestStart: '2026-01-01' };
  const thin = brandCadence(buildEpisodes([cyc('2026-01-01', '2026-01-11', 40)], TODAY), TODAY);
  const a = cadenceFaqAnswer('Boden', thin, stats, fmtMonth);
  assert.match(a, /Tide has tracked 1 Boden sale since Jan 2026/);
  assert.doesNotMatch(a, /every/, 'no rhythm claim from one episode');

  const eps = buildEpisodes([cyc('2026-01-01', '2026-01-11', 40), cyc('2026-03-01', '2026-03-11', 50), cyc('2026-05-01', '2026-05-11', 60)], TODAY);
  const rich = cadenceFaqAnswer('Boden', brandCadence(eps, TODAY), { onRecord: 3, avgLength: 11, deepest: 60, oldestStart: '2026-01-01' }, fmtMonth);
  assert.match(rich, /roughly every \d+ weeks/);
});

test('short gaps read in days, not weeks', () => {
  const eps = buildEpisodes([
    cyc('2026-01-01', '2026-01-05'),
    cyc('2026-01-10', '2026-01-14'),
    cyc('2026-01-19', '2026-01-23'),
  ], TODAY);
  const s = cadenceSentence('Fastco', brandCadence(eps, TODAY));
  assert.match(s, /5 days apart/);
});
