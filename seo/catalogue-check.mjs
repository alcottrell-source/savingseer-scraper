// catalogue-check.mjs
// Pure build-time integrity checks for the centre catalogue. No DB, no fs —
// generate.mjs reads the files and passes strings/rows in, so all of this is
// unit-testable (generate.mjs itself calls main() on import and can't be).
//
// Why this exists: the app's centre catalogue is HARDCODED in index.html
// (CENTRE_NAMES + the PRESENCE matrix, one column per centre) while the score,
// the SEO pages and the admin console all read the DB (`centres.active` +
// `centre_brands.present`). Nothing kept the two in sync, and they drifted
// badly — as of Aug 2026 the DB had 48 active centres to the app's 24, and
// per-centre tracked-brand counts disagreed by up to 3x (Highcross: app 14,
// DB 41). A visitor landing on a /centre/ page for a centre the app can't
// render is a dead end, and a hub whose brand count contradicts the app's own
// grid reads as broken. These checks make that drift LOUD in the build log.
//
// Diagnostics only: callers warn, never throw. A drifted catalogue is a
// content-quality problem, not a reason to drop a deploy and mass-404 the
// live pages (same posture as validateRedirects).

// A centre needs a real roster to answer "what's on sale here?". Below this,
// the page is thin (one shop's sale presented as a centre-wide signal) and the
// Tide Score is noise: at 10 brands a single shop flipping moves the score 10
// points, more than twice the trajectory band the state machine uses to decide
// RISING vs FALLING. Today's production scorer emits centres at 1, 3, 7, 8 and
// 9 tracked brands — those must not become indexable pages.
export const MIN_TRACKED_BRANDS = 10;

// Per-centre brand-count drift beyond this fraction is reported. Some slack is
// expected and fine (the app's matrix is conservative by design — D17 notes it
// may under-count), but 3x is not slack, it's a broken catalogue.
export const COUNT_DRIFT_TOLERANCE = 0.2;

// The "no data, no page" gate, as one predicate.
//
// It MUST be the single source of truth for which centres exist: generate.mjs
// uses it both to decide what to emit AND to build the list the /brand/ pages
// link into. If those two ever diverge, every national brand page links to
// centre pages that were never written — i.e. 404s on the highest-value URLs.
export function centreQualifies(shaped) {
  return !!(shaped && shaped.hasScore && (shaped.brands || []).length >= MIN_TRACKED_BRANDS);
}

// Human-readable reason a centre failed the gate, for the build log.
export function centreSkipReason(shaped) {
  if (!shaped || !shaped.hasScore) return 'no Tide Score';
  const n = (shaped.brands || []).length;
  if (!n) return 'no tracked brands';
  if (n < MIN_TRACKED_BRANDS) return `only ${n} tracked brand${n === 1 ? '' : 's'} (floor is ${MIN_TRACKED_BRANDS})`;
  return null;
}

// Same name normalisation the app uses to map its position codes onto DB slugs
// (index.html `ensureCentreIdMaps`). Kept identical on purpose: this check must
// agree with what the app can ACTUALLY resolve at runtime, not with a stricter
// or looser rule of its own.
export function normCentreName(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

// Mirror of ensureCentreIdMaps' match: exact normalised hit, then a
// prefix/substring fallback ("St David's" ↔ "St Davids", "Westquay" ↔
// "WestQuay Southampton").
export function matchesAppName(appName, dbName) {
  const target = normCentreName(appName);
  const k = normCentreName(dbName);
  if (!target || !k) return false;
  if (k === target) return true;
  if (k.startsWith(target) || target.startsWith(k)) return true;
  return target.length >= 4 && (k.includes(target) || target.includes(k));
}

// Pull the app's hardcoded catalogue out of index.html: the centre display
// names and, from the PRESENCE matrix, how many tracked brands the app thinks
// each centre has (the count of 1s in that centre's column).
//
// Returns null when either block can't be found — the caller then skips the
// check rather than reporting phantom drift off a failed regex.
export function extractAppCatalogue(html) {
  const namesM = /const CENTRE_NAMES = \[([\s\S]*?)\];/.exec(html || '');
  const presM = /const PRESENCE = \{([\s\S]*?)\n\};/.exec(html || '');
  if (!namesM || !presM) return null;

  const names = [...namesM[1].matchAll(/['"]([^'"]+)['"]/g)].map(m => m[1]);
  if (!names.length) return null;

  const rows = [...presM[1].matchAll(/[A-Z]\d+\s*:\s*\[([01,\s]+)\]/g)]
    .map(m => m[1].split(',').map(v => Number(v.trim())));
  if (!rows.length) return null;

  const trackedCounts = names.map((_, i) => rows.reduce((n, r) => n + (r[i] === 1 ? 1 : 0), 0));
  return { names, trackedCounts };
}

// Compare the DB's active centres against the app's catalogue.
//
// dbCentres: [{ slug, name, tracked }]  (tracked = present brand count)
// app:       output of extractAppCatalogue
//
// Returns { unrenderable, countDrift, matchedCount } — all plain data, so the
// caller owns the log formatting and the test can assert on structure.
export function compareCatalogue(dbCentres, app) {
  const unrenderable = [];
  const countDrift = [];
  let matchedCount = 0;

  for (const c of (dbCentres || [])) {
    const idx = (app.names || []).findIndex(n => matchesAppName(n, c.name));
    if (idx < 0) {
      unrenderable.push({ slug: c.slug, name: c.name, tracked: c.tracked });
      continue;
    }
    matchedCount++;
    const appCount = app.trackedCounts[idx];
    const dbCount = c.tracked;
    // Guard against divide-by-zero AND against calling drift on two tiny
    // numbers, where one brand's difference is a huge percentage.
    const base = Math.max(appCount, dbCount);
    if (base > 0 && Math.abs(appCount - dbCount) / base > COUNT_DRIFT_TOLERANCE) {
      countDrift.push({ slug: c.slug, name: c.name, appName: app.names[idx], appCount, dbCount });
    }
  }
  return { unrenderable, countDrift, matchedCount };
}
