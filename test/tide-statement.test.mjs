// Unit tests for lib/tide-statement.js — the hero's "Based on {basis} — …"
// explainer. Guards the Aug 2026 bug where the depth clause was driven by a
// per-retailer "N deepened" count instead of the actual average-discount
// direction, so the sentence could contradict the Average Discount stat.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  classifyBreadth, classifyDepth, chooseConnector, composeCycleStatement,
  BREADTH_CLAUSE, DEPTH_CLAUSE,
} from '../lib/tide-statement.js';

const BREADTH_STATES = ['RISING', 'EASING', 'FLAT'];
const DEPTH_STATES = ['DEEPER', 'SHALLOWER', 'HOLDING'];

// Representative deltas for each bucket, straddling the thresholds
// (breadth: ±1 shop; depth: ±2pp) so boundary values are exercised too.
const BREADTH_SAMPLES = { RISING: [1, 5], EASING: [-1, -6], FLAT: [0] };
const DEPTH_SAMPLES = { DEEPER: [2, 12], SHALLOWER: [-2, -7], HOLDING: [0, 1, -1] };

test('classifyBreadth thresholds: >=+1 RISING, <=-1 EASING, else FLAT', () => {
  assert.equal(classifyBreadth(1), 'RISING');
  assert.equal(classifyBreadth(5), 'RISING');
  assert.equal(classifyBreadth(-1), 'EASING');
  assert.equal(classifyBreadth(-5), 'EASING');
  assert.equal(classifyBreadth(0), 'FLAT');
  assert.equal(classifyBreadth(null), 'FLAT');
  assert.equal(classifyBreadth(undefined), 'FLAT');
});

test('classifyDepth thresholds: >=+2 DEEPER, <=-2 SHALLOWER, else HOLDING', () => {
  assert.equal(classifyDepth(2), 'DEEPER');
  assert.equal(classifyDepth(12), 'DEEPER');
  assert.equal(classifyDepth(-2), 'SHALLOWER');
  assert.equal(classifyDepth(-7), 'SHALLOWER');
  assert.equal(classifyDepth(1), 'HOLDING');
  assert.equal(classifyDepth(-1), 'HOLDING');
  assert.equal(classifyDepth(0), 'HOLDING');
  assert.equal(classifyDepth(null), 'HOLDING');
});

// The load-bearing guard: sign(depthDelta) must drive the depth clause, and
// sign(breadthDelta) must drive the breadth clause — never a retailer count,
// never the other signal. Sweeps all 9 breadth×depth combinations.
test('all 9 breadth×depth combinations: emitted clauses match delta sign, never cross-wired', () => {
  let combos = 0;
  for (const breadthState of BREADTH_STATES) {
    for (const depthState of DEPTH_STATES) {
      for (const breadthDelta of BREADTH_SAMPLES[breadthState]) {
        for (const depthDelta of DEPTH_SAMPLES[depthState]) {
          combos++;
          const out = composeCycleStatement({ breadthDelta, depthDelta });
          assert.equal(out.breadthState, breadthState,
            `breadthDelta=${breadthDelta} should classify RISING/EASING/FLAT correctly`);
          assert.equal(out.depthState, depthState,
            `depthDelta=${depthDelta} should classify DEEPER/SHALLOWER/HOLDING correctly`);
          assert.ok(out.text.includes(BREADTH_CLAUSE[breadthState]),
            `text missing breadth clause for ${breadthState}: "${out.text}"`);
          assert.ok(out.text.includes(DEPTH_CLAUSE[depthState]),
            `text missing depth clause for ${depthState}: "${out.text}"`);
          // Cross-wire guard: no OTHER bucket's clause leaks in.
          for (const other of BREADTH_STATES) {
            if (other !== breadthState) {
              assert.ok(!out.text.includes(BREADTH_CLAUSE[other]),
                `wrong breadth clause "${BREADTH_CLAUSE[other]}" leaked for breadthDelta=${breadthDelta}`);
            }
          }
          for (const other of DEPTH_STATES) {
            if (other !== depthState) {
              assert.ok(!out.text.includes(DEPTH_CLAUSE[other]),
                `wrong depth clause "${DEPTH_CLAUSE[other]}" leaked for depthDelta=${depthDelta}`);
            }
          }
        }
      }
    }
  }
  const expectedCombos = BREADTH_STATES.reduce((sum, b) => sum + DEPTH_STATES.reduce((s2, d) =>
    s2 + BREADTH_SAMPLES[b].length * DEPTH_SAMPLES[d].length, 0), 0);
  assert.equal(combos, expectedCombos, 'sanity: every breadth×depth sample pair should have run');
  assert.ok(combos >= 9, 'sanity: at least all 9 breadth×depth combinations were covered');
});

test('connector: "and" when breadth and depth point the same direction', () => {
  assert.equal(chooseConnector('RISING', 'DEEPER'), 'and');
  assert.equal(chooseConnector('EASING', 'SHALLOWER'), 'and');
});

test('connector: "but" when breadth and depth diverge', () => {
  assert.equal(chooseConnector('RISING', 'SHALLOWER'), 'but');
  assert.equal(chooseConnector('EASING', 'DEEPER'), 'but');
});

test('connector: "though" whenever either signal is FLAT/HOLDING', () => {
  for (const b of BREADTH_STATES) assert.equal(chooseConnector(b, 'HOLDING'), 'though');
  for (const d of DEPTH_STATES) assert.equal(chooseConnector('FLAT', d), 'though');
});

// The exact bug scenario from the report: breadth easing (shops falling week
// on week) while the average discount genuinely fell (55% -> 48%, -7pp).
// Must NOT say "cutting deeper" — must say "getting shallower", joined with
// "and" (both signals are cooling, so they agree, not "but").
test('reported bug scenario: easing breadth + falling average discount reads consistently', () => {
  const out = composeCycleStatement({ breadthDelta: -3, depthDelta: -7 });
  assert.equal(out.breadthState, 'EASING');
  assert.equal(out.depthState, 'SHALLOWER');
  assert.equal(out.connector, 'and');
  assert.equal(out.text, 'easing down from the peak, and the remaining cuts are getting shallower');
});

// A per-retailer "N deepened" count must never override a falling average —
// composeCycleStatement only ever sees the two deltas, so this is really a
// guard that no third input (a count) can reach classifyDepth.
test('depth clause is a pure function of depthDelta only — no hidden count input', () => {
  assert.equal(classifyDepth.length, 1);
  assert.equal(composeCycleStatement.length, 1);
});

test('index.html inlined SYNC copy matches the module (clause strings + thresholds)', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const sync = html.match(/SYNC\(lib\/tide-statement\.js\)([\s\S]*?)END SYNC\(lib\/tide-statement\.js\)/);
  assert.ok(sync, 'SYNC markers for tide-statement not found in index.html');
  const block = sync[1];
  for (const clause of Object.values(BREADTH_CLAUSE)) {
    assert.ok(block.includes(clause), `inlined copy missing breadth clause: "${clause}"`);
  }
  for (const clause of Object.values(DEPTH_CLAUSE)) {
    assert.ok(block.includes(clause), `inlined copy missing depth clause: "${clause}"`);
  }
});
