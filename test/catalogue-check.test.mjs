// Guards for the build-time centre-catalogue checks (seo/catalogue-check.mjs).
//
// Context: the app's centre list lives hardcoded in index.html while the score,
// the SEO pages and admin all read the DB. They drifted to 48 active DB centres
// vs the app's 24, with per-centre brand counts off by up to 3x. These tests
// pin the floor that stops thin centres becoming pages, and the drift detector
// that makes the mismatch loud.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  MIN_TRACKED_BRANDS, centreQualifies, centreSkipReason,
  normCentreName, matchesAppName, extractAppCatalogue, compareCatalogue,
} from '../seo/catalogue-check.mjs';

const shaped = (n, hasScore = true) => ({ hasScore, brands: Array.from({ length: n }, (_, i) => ({ id: 'B' + i })) });

test('centreQualifies enforces the tracked-brand floor', () => {
  assert.equal(centreQualifies(shaped(MIN_TRACKED_BRANDS)), true);
  assert.equal(centreQualifies(shaped(MIN_TRACKED_BRANDS - 1)), false);
  assert.equal(centreQualifies(shaped(0)), false);
  // No score is still a hard fail regardless of roster size.
  assert.equal(centreQualifies(shaped(50, false)), false);
  assert.equal(centreQualifies(null), false);
});

test('centreQualifies rejects the thin centres production actually emits', () => {
  // Real counts from the 1 Aug 2026 scorer log.
  for (const n of [1, 3, 7, 8, 9]) {
    assert.equal(centreQualifies(shaped(n)), false, `${n} tracked brands must not earn a page`);
  }
});

test('centreSkipReason explains each failure mode', () => {
  assert.match(centreSkipReason(shaped(50, false)), /no Tide Score/);
  assert.match(centreSkipReason(shaped(0)), /no tracked brands/);
  assert.match(centreSkipReason(shaped(3)), /only 3 tracked brands/);
  assert.equal(centreSkipReason(shaped(MIN_TRACKED_BRANDS)), null);
});

test('normCentreName strips punctuation and case', () => {
  assert.equal(normCentreName("St David's"), 'stdavids');
  assert.equal(normCentreName('St Davids'), 'stdavids');
  assert.equal(normCentreName('WestQuay'), 'westquay');
});

test('matchesAppName mirrors the app runtime match, including prefix fallback', () => {
  assert.equal(matchesAppName("St David's", 'St Davids'), true);
  assert.equal(matchesAppName('Westquay', 'WestQuay Southampton'), true);
  assert.equal(matchesAppName('Bluewater', 'Bluewater'), true);
  // Genuinely different centres must not collide.
  assert.equal(matchesAppName('Bluewater', 'Braehead'), false);
  assert.equal(matchesAppName('Highcross', 'The Walks'), false);
});

test('extractAppCatalogue reads the real index.html', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const app = extractAppCatalogue(html);
  assert.ok(app, 'should parse the shipped index.html');
  assert.equal(app.names.length, 24, 'app ships 24 centres');
  assert.equal(app.trackedCounts.length, 24);
  // Every live centre must clear the floor in the app's own matrix, else the
  // app is itself shipping a centre the generator would refuse to publish.
  for (let i = 0; i < 24; i++) {
    assert.ok(app.trackedCounts[i] >= MIN_TRACKED_BRANDS,
      `${app.names[i]} has ${app.trackedCounts[i]} tracked brands, below the floor`);
  }
});

test('extractAppCatalogue returns null rather than guessing on unparseable input', () => {
  assert.equal(extractAppCatalogue(''), null);
  assert.equal(extractAppCatalogue('const CENTRE_NAMES = [];'), null);
});

test('compareCatalogue flags centres the app cannot render', () => {
  const app = { names: ['Bluewater', 'Highcross'], trackedCounts: [47, 41] };
  const { unrenderable, matchedCount } = compareCatalogue([
    { slug: 'bluewater', name: 'Bluewater', tracked: 47 },
    { slug: 'the-walks', name: 'The Walks', tracked: 1 },
  ], app);
  assert.equal(matchedCount, 1);
  assert.equal(unrenderable.length, 1);
  assert.equal(unrenderable[0].slug, 'the-walks');
});

test('compareCatalogue flags per-centre count drift beyond tolerance', () => {
  const app = { names: ['Highcross', 'Bluewater'], trackedCounts: [14, 47] };
  const { countDrift } = compareCatalogue([
    { slug: 'highcross', name: 'Highcross', tracked: 41 },  // the real Aug 2026 drift
    { slug: 'bluewater', name: 'Bluewater', tracked: 46 },  // within tolerance
  ], app);
  assert.equal(countDrift.length, 1);
  assert.equal(countDrift[0].slug, 'highcross');
  assert.equal(countDrift[0].appCount, 14);
  assert.equal(countDrift[0].dbCount, 41);
});

test('compareCatalogue is quiet when the catalogues agree', () => {
  const app = { names: ['Bluewater'], trackedCounts: [47] };
  const r = compareCatalogue([{ slug: 'bluewater', name: 'Bluewater', tracked: 47 }], app);
  assert.deepEqual(r.unrenderable, []);
  assert.deepEqual(r.countDrift, []);
});
