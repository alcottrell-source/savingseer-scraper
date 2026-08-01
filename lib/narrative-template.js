// narrative-template.js
// Deterministic, stage-aware Centre Intelligence narratives — the FREE
// alternative to the Claude Haiku summariser (summarise.js). Same job, same
// hard copy rules, zero API cost and zero external dependency (so no quota to
// be withdrawn — the exact failure CLAUDE.md records for the Gemini free tier,
// which silently zeroed every narrative for days).
//
// Pure: no DB, no DOM, no Date.now — callers pass everything in, so this is
// unit-testable and can be imported by summarise.js (Node) AND inlined into
// index.html between SYNC(lib/narrative-template.js) markers (the front-end is
// unbundled and can't import). Keep the two copies identical; test/*.mjs pins
// the front-end copy against this one.
//
// HARD COPY RULES (identical to the AI path — CLAUDE.md):
//   - NO NUMBERS of any kind (no digits, no spelled-out counts, no "day 4").
//     A test asserts /\d/ never appears in any output.
//   - NO RECOMMENDATION LANGUAGE ("go now", "worth a visit", "skip", …). The
//     PEAK badge is the only place the dashboard tells the reader to act; the
//     narrative only describes what's happening. A test asserts the reserved
//     words never appear.
//   - Trend/description only, British English, no hype, no predictions.
//
// This never touches the Tide Score, verdict, or state machine — it only writes
// the descriptive card text from data the card already holds.

// Freshness thresholds (days running). "Fresh" mirrors the card's
// FRESH_WINDOW_DAYS = 7; "stale" is the picked-over end the AI prompt describes
// ("from week 3 onwards a brand is picked-over").
const FRESH_DAYS = 7;
const STALE_DAYS = 21;
const MAX_NAMES = 3; // cap — naming more would need a count ("+2 more"), and numbers are banned

// Every verdict the app or scorer can emit — new trend vocabulary and the
// legacy strings CLAUDE.md keeps resolvable — collapsed to the five narrative
// buckets. Mirrors STAGE_FROM_VERDICT in index.html / score.js.
const VERDICT_BUCKET = {
  Peak: 'peak', 'Go now': 'peak',
  Rising: 'rising', 'Worth watching': 'rising',
  Quiet: 'quiet', Turning: 'quiet', 'Starting to build': 'quiet', 'Nothing on': 'quiet',
  Easing: 'easing', 'Last chance': 'easing', 'Last chance — tide going out': 'easing',
  Over: 'over', "It's over": 'over',
};

export function verdictBucket(verdict) {
  return VERDICT_BUCKET[verdict] || 'quiet';
}

// Skeletons carry {fresh} (freshest brands), {stale} (longest-running brands)
// and {centre} placeholders. Plain strings — no numbers, no action words — so
// the parity test can extract and compare them, and so they inline cleanly.
// Multiple per bucket: the seed picks one, so two centres in the same stage on
// the same day read differently and a centre's wording shifts day to day.
// Skeletons use number-neutral phrasing — past-tense verbs ("joined",
// "landed", "opened up") or dash appositives ("{stale} — on sale for weeks
// now") — so they read correctly whether {fresh}/{stale} resolves to one brand
// or several, with no singular/plural agreement logic.
export const SKELETONS = {
  rising: [
    '{fresh} joined the sales this week, with stock still fresh.',
    'New in at {centre} this week: {fresh}.',
    '{fresh} opened up this week as the tide comes in.',
    'The newest arrivals at {centre}: {fresh}.',
  ],
  peak: [
    'Sales are open across the centre, {fresh} among the newest in.',
    '{fresh} just landed, with rails full right across {centre}.',
    'The centre is busy with sales — {fresh} among the freshest.',
    'Plenty on at {centre}, {fresh} among the latest to open.',
  ],
  easing: [
    '{stale} — on sale for weeks now, with fresher picks thinning out.',
    'Sales are winding down; {stale} looking picked-over.',
    'The tide is going out at {centre}; {stale} on sale a while now.',
    '{stale} the long-runners left as newer sales tail off.',
  ],
  quiet: [
    'Things are quiet at {centre}, {fresh} among the few sales on.',
    'A slow spell at {centre}, with {fresh} still discounting.',
    'Little on at the moment, {fresh} among the names on sale.',
  ],
  over: [
    'The cycle has wound down — only a couple of long-running sales remain.',
    'Sales at {centre} have largely ended; a few long-runners hang on.',
    'The tide is out — what is left has been discounting for a while.',
  ],
};

// Zero-on-sale copy, kept separate from the buckets (no brand names to fill).
export const EMPTY_NARRATIVES = [
  'No brands on sale here today — the score updates every morning.',
  'Nothing on sale at {centre} right now. Check back — it refreshes each morning.',
];

// Deterministic string hash (djb2). No Date.now: same seed ⇒ same pick.
function hashSeed(seed) {
  let h = 5381;
  const s = String(seed || '');
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

// "A" / "A and B" / "A, B and C" — British list, capped, no count word.
export function joinBrandNames(names) {
  const list = (names || []).filter(Boolean).slice(0, MAX_NAMES);
  if (list.length === 0) return '';
  if (list.length === 1) return list[0];
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

function fill(skeleton, ctx) {
  return skeleton
    .replace(/\{fresh\}/g, ctx.fresh)
    .replace(/\{stale\}/g, ctx.stale)
    .replace(/\{centre\}/g, ctx.centre)
    // "Fresh in at {centre}:" etc. read oddly with no centre — tidy the join.
    .replace(/ at :/g, ':')
    .replace(/ at \./g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

// Build a narrative.
//   onSale:     [{ name, days }]  (days = days the sale has been running)
//   verdict:    any app/scorer verdict string
//   centreName: display name (optional; skeletons referencing {centre} degrade)
//   seed:       string (e.g. centreName + score date) — picks the skeleton
export function buildTemplateNarrative({ onSale, verdict, centreName, seed } = {}) {
  const brands = (onSale || []).filter(b => b && b.name);
  const centre = centreName || 'this centre';
  const h = hashSeed(seed != null ? seed : centre);

  if (brands.length === 0) {
    const sk = EMPTY_NARRATIVES[h % EMPTY_NARRATIVES.length];
    return fill(sk, { fresh: '', stale: '', centre });
  }

  const byFreshest = brands.slice().sort((a, b) => (a.days || 0) - (b.days || 0));
  const byOldest = brands.slice().sort((a, b) => (b.days || 0) - (a.days || 0));

  const freshNames = byFreshest.filter(b => (b.days || 0) <= FRESH_DAYS).map(b => b.name);
  const staleNames = byOldest.filter(b => (b.days || 0) >= STALE_DAYS).map(b => b.name);

  // Fallbacks so a skeleton's placeholder is never empty: if nothing is
  // genuinely fresh, name the freshest we have; likewise for stale.
  const fresh = joinBrandNames(freshNames.length ? freshNames : byFreshest.map(b => b.name));
  const stale = joinBrandNames(staleNames.length ? staleNames : byOldest.map(b => b.name));

  const bucket = verdictBucket(verdict);
  const options = SKELETONS[bucket] || SKELETONS.quiet;
  const sk = options[h % options.length];
  return fill(sk, { fresh, stale, centre });
}
