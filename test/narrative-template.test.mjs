// Guards for lib/narrative-template.js — the free, deterministic Centre
// Intelligence narratives that replace the three-sentence front-end fallback.
//
// The load-bearing invariants are the same two the AI path must honour
// (CLAUDE.md): NO NUMBERS and NO RECOMMENDATION LANGUAGE. These tests make both
// permanent gates across every verdict × brand-count combination.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildTemplateNarrative, verdictBucket, joinBrandNames, SKELETONS, EMPTY_NARRATIVES,
} from '../lib/narrative-template.js';

const brand = (name, days) => ({ name, days });

// Every verdict the app/scorer can emit (new + legacy), plus a few brand-count
// shapes, so the guards below sweep the whole surface.
const VERDICTS = ['Peak', 'Rising', 'Quiet', 'Easing', 'Over', 'Turning',
  'Go now', 'Worth watching', 'Last chance', "It's over", 'Nothing on', 'Starting to build'];
const SHAPES = [
  [],
  [brand('Next', 1)],
  [brand('Zara', 2), brand('Mango', 5)],
  [brand('COS', 1), brand('Reiss', 3), brand('Arket', 6), brand('Boden', 30)],
  [brand('M&S', 40), brand('White Stuff', 28)], // all stale, ampersand name
];

// Reserved recommendation vocabulary — action language belongs to the PEAK
// badge only, never the narrative (CLAUDE.md verdict-vocabulary section).
const RECO_WORDS = [
  'go now', 'worth it', 'worth a visit', 'worth a trip', 'worth going',
  "don't wait", 'dont wait', 'skip', "don't bother", 'wait a few days', 'you should',
];

test('never emits a digit, for any verdict × brand shape', () => {
  for (const verdict of VERDICTS) {
    for (const onSale of SHAPES) {
      const out = buildTemplateNarrative({ onSale, verdict, centreName: 'Bluewater', seed: 'x' });
      assert.doesNotMatch(out, /\d/, `digit leaked: "${out}" (verdict ${verdict})`);
    }
  }
});

test('never emits recommendation language', () => {
  for (const verdict of VERDICTS) {
    for (const onSale of SHAPES) {
      const out = buildTemplateNarrative({ onSale, verdict, centreName: 'Bluewater', seed: 'y' }).toLowerCase();
      for (const w of RECO_WORDS) {
        assert.ok(!out.includes(w), `reco word "${w}" in: "${out}" (verdict ${verdict})`);
      }
    }
  }
});

test('every verdict returns non-empty prose with a full stop', () => {
  for (const verdict of VERDICTS) {
    const out = buildTemplateNarrative({ onSale: [brand('Next', 2), brand('Zara', 4)], verdict, centreName: 'Trafford', seed: 's' });
    assert.ok(out.length > 0, `empty for ${verdict}`);
    assert.match(out, /[.!?]$/, `no terminal punctuation for ${verdict}: "${out}"`);
    assert.doesNotMatch(out, /!/, `exclamation mark for ${verdict}: "${out}"`); // no hype
  }
});

test('the zero-on-sale case names no brand and points at the daily refresh', () => {
  const out = buildTemplateNarrative({ onSale: [], verdict: 'Quiet', centreName: 'Meadowhall', seed: 'z' });
  assert.match(out, /morning/);
  assert.doesNotMatch(out, /undefined|null|\{/); // no unfilled placeholder
});

test('verdictBucket maps new and legacy strings to the five buckets', () => {
  assert.equal(verdictBucket('Peak'), 'peak');
  assert.equal(verdictBucket('Go now'), 'peak');
  assert.equal(verdictBucket('Easing'), 'easing');
  assert.equal(verdictBucket('Last chance — tide going out'), 'easing');
  assert.equal(verdictBucket('Over'), 'over');
  assert.equal(verdictBucket('anything unknown'), 'quiet'); // safe default
});

test('joinBrandNames is British and caps at three', () => {
  assert.equal(joinBrandNames(['A']), 'A');
  assert.equal(joinBrandNames(['A', 'B']), 'A and B');
  assert.equal(joinBrandNames(['A', 'B', 'C']), 'A, B and C');
  assert.equal(joinBrandNames(['A', 'B', 'C', 'D']), 'A, B and C'); // 4th dropped, no "+1"
  assert.equal(joinBrandNames([]), '');
});

test('names the freshest brands first when rising/peak', () => {
  const onSale = [brand('OldCo', 40), brand('FreshCo', 1), brand('MidCo', 5)];
  const out = buildTemplateNarrative({ onSale, verdict: 'Rising', centreName: 'Lakeside', seed: 'a' });
  assert.match(out, /FreshCo/);
  // Freshest should appear before the 40-day-old brand in the sentence.
  assert.ok(out.indexOf('FreshCo') < out.indexOf('OldCo') || !out.includes('OldCo'));
});

test('leads with the picked-over brands when easing', () => {
  const onSale = [brand('FreshCo', 2), brand('OldCo', 40), brand('AgedCo', 30)];
  const out = buildTemplateNarrative({ onSale, verdict: 'Easing', centreName: 'Arndale', seed: 'b' });
  // Easing skeletons speak to the long-runners.
  assert.ok(out.includes('OldCo') || out.includes('AgedCo'), `easing didn't name a stale brand: "${out}"`);
});

test('is deterministic on the seed, and the seed actually varies the wording', () => {
  const onSale = [brand('Zara', 2), brand('Mango', 4), brand('COS', 6)];
  const a1 = buildTemplateNarrative({ onSale, verdict: 'Rising', centreName: 'X', seed: 'seed-one' });
  const a2 = buildTemplateNarrative({ onSale, verdict: 'Rising', centreName: 'X', seed: 'seed-one' });
  assert.equal(a1, a2, 'same seed must give the same sentence');

  // Across many seeds, more than one distinct skeleton should be produced.
  const seen = new Set();
  for (let i = 0; i < 40; i++) {
    seen.add(buildTemplateNarrative({ onSale, verdict: 'Rising', centreName: 'X', seed: 'seed-' + i }));
  }
  assert.ok(seen.size > 1, 'seed never changed the wording — rotation is broken');
});

test('skeletons themselves are clean (no digits, no reserved words, no stray braces)', () => {
  const all = [...Object.values(SKELETONS).flat(), ...EMPTY_NARRATIVES];
  for (const sk of all) {
    assert.doesNotMatch(sk, /\d/, `digit in skeleton: "${sk}"`);
    const low = sk.toLowerCase();
    for (const w of RECO_WORDS) assert.ok(!low.includes(w), `reco word "${w}" in skeleton: "${sk}"`);
    // Only the known placeholders are allowed.
    assert.doesNotMatch(sk.replace(/\{(fresh|stale|centre)\}/g, ''), /[{}]/, `stray brace in: "${sk}"`);
  }
});

// ── Parity: index.html's inlined copy must match the module ─────────────────
// index.html is unbundled and can't import lib/, so it carries an inlined copy
// of the generator between SYNC(lib/narrative-template.js) markers. If the two
// drift, the live site shows different narratives than the tested module. This
// pins the copy verbatim on the two data blocks that matter — the skeletons and
// the empty-state lines. Whitespace is normalised so indentation can differ.
test('index.html inlined SKELETONS + EMPTY_NARRATIVES match the module', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const sync = html.match(/SYNC\(lib\/narrative-template\.js\)([\s\S]*?)END SYNC\(lib\/narrative-template\.js\)/);
  assert.ok(sync, 'SYNC markers for narrative-template not found in index.html');
  const block = sync[1];

  const norm = s => s.replace(/\s+/g, ' ').trim();
  // Every skeleton string in the module must appear verbatim in the inlined block.
  for (const sk of [...Object.values(SKELETONS).flat(), ...EMPTY_NARRATIVES]) {
    assert.ok(norm(block).includes(norm(sk)),
      `inlined copy is missing skeleton: "${sk}" — re-sync index.html with lib/narrative-template.js`);
  }
  // And the inlined block must not carry an EXTRA skeleton the module dropped:
  // count the bucket arrays' entries by counting "'{...}'"-style lines is brittle,
  // so instead assert the five bucket names all appear, guarding a partial paste.
  for (const bucket of Object.keys(SKELETONS)) {
    assert.match(block, new RegExp(bucket + '\\s*:\\s*\\['), `inlined copy missing bucket ${bucket}`);
  }
});
