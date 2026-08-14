// tide-statement.js
// Composes the centre-hero "Based on {basis} — …" statement (renderTideVessel
// in index.html) from two INDEPENDENT weekly signals — breadth (shop count)
// and depth (average discount) — rather than deriving the whole sentence from
// the verdict word alone. Fixes a bug where the depth clause was driven by a
// per-retailer "N deepened this week" COUNT instead of the actual direction
// of the average discount, so the sentence could assert "cutting deeper"
// while the average discount had fallen.
//
// Pure: no DB, no DOM, callers pass in the two deltas already computed from
// the same series that render the visible stat blocks (single source of
// truth — see tideWeeklyDelta in index.html). Unit-tested here and inlined
// into index.html between SYNC(lib/tide-statement.js) markers (the front-end
// is unbundled and can't import).

// breadthDelta = shopsOnSale(now) - shopsOnSale(lastWeek)  — a COUNT, not a %.
// depthDelta   = avgDiscountPct(now) - avgDiscountPct(lastWeek) — percentage points.
export function classifyBreadth(breadthDelta) {
  const d = Number(breadthDelta) || 0;
  if (d >= 1) return 'RISING';
  if (d <= -1) return 'EASING';
  return 'FLAT';
}

export function classifyDepth(depthDelta) {
  const d = Number(depthDelta) || 0;
  if (d >= 2) return 'DEEPER';
  if (d <= -2) return 'SHALLOWER';
  return 'HOLDING';
}

export const BREADTH_CLAUSE = {
  RISING: 'building from last week',
  EASING: 'easing down from the peak',
  FLAT: 'holding steady',
};

export const DEPTH_CLAUSE = {
  DEEPER: 'the remaining cuts are going deeper',
  SHALLOWER: 'the remaining cuts are getting shallower',
  HOLDING: 'discount depth is unchanged',
};

// "and" when breadth + depth point the same direction (RISING+DEEPER or
// EASING+SHALLOWER — both intensifying or both cooling), "but" when they
// diverge (RISING+SHALLOWER or EASING+DEEPER), "though" whenever either
// signal is too small to call (FLAT breadth or HOLDING depth).
export function chooseConnector(breadthState, depthState) {
  if (breadthState === 'FLAT' || depthState === 'HOLDING') return 'though';
  const samePolarity = (breadthState === 'RISING') === (depthState === 'DEEPER');
  return samePolarity ? 'and' : 'but';
}

// Returns { breadthState, depthState, connector, text }. `text` is the
// clause-only sentence body, e.g. "easing down from the peak, and the
// remaining cuts are getting shallower" — callers prepend "Based on {basis}
// — " and a trailing full stop.
export function composeCycleStatement({ breadthDelta, depthDelta }) {
  const breadthState = classifyBreadth(breadthDelta);
  const depthState = classifyDepth(depthDelta);
  const connector = chooseConnector(breadthState, depthState);
  const text = BREADTH_CLAUSE[breadthState] + ', ' + connector + ' ' + DEPTH_CLAUSE[depthState];
  return { breadthState, depthState, connector, text };
}
