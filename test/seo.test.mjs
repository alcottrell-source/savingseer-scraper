import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextSaleWindow } from '../seo/next-sale-window.mjs';
import { isOnSale, slugify, verdictCopy, renderBrandPage, renderBrandHub, renderCentreHub } from '../seo/render.mjs';
import { buildBrandIndex, brandHasNationalPage, primaryCentreSlug } from '../seo/brand-index.mjs';
import { GUIDES, guideOccurrences, calendarRows, nextOccurrence } from '../seo/guides.mjs';
import { renderGuidePage, renderGuideCalendar } from '../seo/render.mjs';
import { mondayOf, buildWeekDigest, buildWeeklyPosts } from '../seo/weekly-post.mjs';
import { readFile } from 'node:fs/promises';

test('nextSaleWindow returns the soonest future window', () => {
  // Early June → next notable window is the summer sale (8 July).
  const w = nextSaleWindow(new Date(Date.UTC(2026, 5, 3)));
  assert.equal(w.label, 'summer sale season');
  assert.equal(w.date.getUTCMonth(), 6); // July
});

test('nextSaleWindow rolls December anchors into next year', () => {
  // Late December after Boxing Day → next window is mid-Jan clearance next year.
  const w = nextSaleWindow(new Date(Date.UTC(2026, 11, 28)));
  assert.equal(w.label, 'January winter clearance');
  assert.equal(w.date.getUTCFullYear(), 2027);
});

test('isOnSale follows the admin-verified rule, ignores scraper sale_status', () => {
  assert.equal(isOnSale({ active_cycle_id: 'c1' }), true);
  assert.equal(isOnSale({ last_verified_date: '2026-06-01', last_verified_status: true }), true);
  assert.equal(isOnSale({ last_verified_date: '2026-06-01', last_verified_status: false }), false);
  assert.equal(isOnSale({ sale_status: true }), false); // scraper-raw must NOT make it on-sale
  assert.equal(isOnSale(null), false);
});

test('slugify handles ampersands and apostrophes', () => {
  assert.equal(slugify('M&S'), 'm-and-s');
  assert.equal(slugify("The White Company"), 'the-white-company');
});

test('verdictCopy maps Peak to a go-now tone', () => {
  assert.equal(verdictCopy('Peak', 'FLAT').tone, 'go');
  assert.equal(verdictCopy('Rising', 'RISING').tone, 'wait');
});

test('renderBrandPage embeds FAQ JSON-LD and the question H1', () => {
  const html = renderBrandPage({
    centre: { slug: 'westquay-southampton', name: 'Westquay', tideScore: 34, verdict: 'Rising', trajectory: 'RISING' },
    brand: { id: 'B001', name: 'Next', slug: 'next', saleUrl: 'https://x' },
    sale: { last_verified_date: '2026-06-02', last_verified_status: true },
    cycle: null, hours: 'Mon–Fri 9am–8pm', siblings: [],
    supabase: { url: 'u', anonKey: 'k' }, origin: 'https://tidego.co',
    today: new Date(Date.UTC(2026, 5, 3)),
  });
  assert.match(html, /<h1>When does Next go on sale at Westquay\?<\/h1>/);
  // The answer block must LEAD with the brand's own sale status (what was searched),
  // not the centre verdict.
  assert.match(html, /Yes — Next is on sale at Westquay now\./);
  assert.match(html, /application\/ld\+json/);
  assert.match(html, /"@type":"FAQPage"/);
  assert.match(html, /"@type":"BreadcrumbList"/);
  assert.match(html, /\/rest\/v1\//, 'opt-in must post to raw PostgREST');
  assert.ok(!/@supabase\/supabase-js|createClient\(/.test(html), 'must not load supabase-js in the browser');
});

test('renderBrandPage meta description carries the centre\'s live Tide Score, differentiating sibling pages', () => {
  const common = {
    brand: { id: 'B001', name: 'Next', slug: 'next', saleUrl: 'https://x' },
    sale: null, cycle: null, hours: null, siblings: [],
    supabase: { url: 'u', anonKey: 'k' }, origin: 'https://tidego.co',
    today: new Date(Date.UTC(2026, 5, 3)),
  };
  const westquay = renderBrandPage({ ...common,
    centre: { slug: 'westquay-southampton', name: 'Westquay', tideScore: 34, verdict: 'Rising', trajectory: 'RISING' } });
  const bluewater = renderBrandPage({ ...common,
    centre: { slug: 'bluewater', name: 'Bluewater', tideScore: 61, verdict: 'Peak', trajectory: 'RISING' } });
  const descOf = (html) => (html.match(/<meta name="description" content="([^"]*)"/) || [])[1];
  assert.match(descOf(westquay), /Tide Score 34\/100 at Westquay today/);
  assert.match(descOf(bluewater), /Tide Score 61\/100 at Bluewater today/);
  assert.notEqual(descOf(westquay).replace(/Westquay/g, 'X'), descOf(bluewater).replace(/Bluewater/g, 'X'),
    'two centres with different scores must yield genuinely different descriptions, not name-swaps');
  // A centre with no score (null) must omit the clause, never render "null/100".
  const noScore = renderBrandPage({ ...common,
    centre: { slug: 'x', name: 'X', tideScore: null, verdict: 'Quiet', trajectory: 'FLAT' } });
  assert.ok(!/null\/100|Tide Score/.test(descOf(noScore)), 'null score must drop the score clause');
});

test('buildBrandIndex aggregates a brand across centres with a stable national slug', () => {
  const shaped = (centreSlug, centreName, brands) => ({ centre: { slug: centreSlug, name: centreName }, brands });
  const next = { id: 'B001', name: 'Next', slug: 'next', cluster: 'High Street', saleUrl: 'https://x',
    sale: { active_cycle_id: 'c1' }, cycle: { startDate: '2026-06-20', maxDiscountPct: 50 },
    cyclesRaw: [{ brand_id: 'B001', start_date: '2026-06-20', end_date: null, max_discount_pct: 50 }],
    onSale: true, hasPage: true };
  const thin = { id: 'B099', name: 'Quietco', slug: 'quietco', cluster: null, saleUrl: null,
    sale: null, cycle: null, cyclesRaw: [], onSale: false, hasPage: false };
  const idx = buildBrandIndex([
    shaped('westquay-southampton', 'Westquay', [next, thin]),
    shaped('bluewater', 'Bluewater', [{ ...next }]),
  ]);
  const n = idx.find(b => b.id === 'B001');
  assert.equal(n.slug, 'next');
  assert.equal(n.centres.length, 2);
  // Centres sort alphabetically; the primary (opt-in) centre is stable.
  assert.equal(primaryCentreSlug(n), 'bluewater');
  assert.equal(brandHasNationalPage(n), true);
  // Thin brands (off-sale, no history) get no national page, same as children.
  assert.equal(brandHasNationalPage(idx.find(b => b.id === 'B099')), false);
});

test('buildBrandIndex gives centre-less brands a national record', () => {
  // 25 of the 90 tracked brands are stocked at none of the tracked centres
  // (Barbour, Patagonia, UGG…). Sourced through centres they appeared nowhere,
  // despite being admin-verified weekly and having real national sale cycles.
  const stocked = { id: 'B001', name: 'Next', slug: 'next', cluster: null, saleUrl: null,
    sale: { active_cycle_id: 'c1' }, cycle: { startDate: '2026-06-20', maxDiscountPct: 50 },
    cyclesRaw: [{ brand_id: 'B001', start_date: '2026-06-20', end_date: null, max_discount_pct: 50 }],
    onSale: true, hasPage: true };
  const orphan = { id: 'B050', name: 'Barbour', slug: 'barbour', cluster: null, saleUrl: null,
    sale: null, cycle: null,
    cyclesRaw: [{ brand_id: 'B050', start_date: '2026-01-04', end_date: '2026-01-24', max_discount_pct: 40 }],
    onSale: false, hasPage: true };

  const idx = buildBrandIndex(
    [{ centre: { slug: 'bluewater', name: 'Bluewater' }, brands: [stocked] }],
    [stocked, orphan],
  );
  const b = idx.find(x => x.id === 'B050');
  assert.ok(b, 'centre-less brand must appear in the index');
  assert.equal(b.slug, 'barbour');
  assert.deepEqual(b.centres, [], 'it is stocked nowhere tracked');
  assert.equal(brandHasNationalPage(b), true, 'it has cycle history, so it earns a page');
  // The stocked brand still picks up its centre association.
  assert.equal(idx.find(x => x.id === 'B001').centres.length, 1);
});

test('buildBrandIndex slugs do not shift when the brand set changes', () => {
  // Slug assignment used to follow Map insertion order, i.e. centre iteration
  // order — so adding a brand could renumber an unrelated brand's dedupe suffix
  // and 404 an already-indexed /brand/ URL.
  const mk = (id, name) => ({ id, name, slug: name.toLowerCase(), cluster: null, saleUrl: null,
    sale: null, cycle: null, cyclesRaw: [{ brand_id: id, start_date: '2026-01-01', end_date: '2026-01-10', max_discount_pct: 30 }],
    onSale: false, hasPage: true });

  const before = buildBrandIndex([], [mk('B001', 'Next'), mk('B090', 'Zara')]);
  const after = buildBrandIndex([], [mk('B001', 'Next'), mk('B045', 'Barbour'), mk('B090', 'Zara')]);
  for (const id of ['B001', 'B090']) {
    assert.equal(after.find(b => b.id === id).slug, before.find(b => b.id === id).slug,
      `slug for ${id} must survive adding a brand`);
  }
});

test('buildBrandIndex without a national list keeps the centre-derived behaviour', () => {
  // Fixture builds pass no national set; brands must still come through.
  const b = { id: 'B001', name: 'Next', slug: 'next', cluster: null, saleUrl: null,
    sale: null, cycle: null, cyclesRaw: [], onSale: true, hasPage: true };
  const idx = buildBrandIndex([{ centre: { slug: 'westquay-southampton', name: 'Westquay' }, brands: [b] }]);
  assert.equal(idx.length, 1);
  assert.equal(idx[0].slug, 'next');
  assert.equal(idx[0].centres.length, 1);
});

test('renderBrandHub covers a brand stocked at no tracked centre', () => {
  const brand = { id: 'B050', name: 'Barbour', slug: 'barbour', cluster: null, saleUrl: null,
    sale: null, cycle: null, onSale: false, centres: [],
    cyclesRaw: [{ brand_id: 'B050', start_date: '2026-01-04', end_date: '2026-01-24', max_discount_pct: 40 }] };
  const html = renderBrandHub({ brand, supabase: { url: 'u', anonKey: 'k' }, origin: 'https://tidego.co', today: new Date(Date.UTC(2026, 7, 1)) });
  assert.match(html, /When does Barbour go on sale\?/);
  // Must state the national framing rather than silently dropping the section.
  assert.match(html, /doesn't track a Barbour store/);
  // And must not render an empty centre list.
  assert.doesNotMatch(html, /<ul class="links"><\/ul>/);
});

test('renderBrandHub answers the brand-only head query with FAQ LD and centre links', () => {
  const idx = buildBrandIndex([{
    centre: { slug: 'westquay-southampton', name: 'Westquay' },
    brands: [{ id: 'B001', name: 'Next', slug: 'next', cluster: null, saleUrl: 'https://x',
      sale: { active_cycle_id: 'c1' }, cycle: { startDate: '2026-06-20', maxDiscountPct: 50 },
      cyclesRaw: [{ brand_id: 'B001', start_date: '2026-06-20', end_date: null, max_discount_pct: 50 }],
      onSale: true, hasPage: true }],
  }]);
  const html = renderBrandHub({ brand: idx[0], supabase: { url: 'u', anonKey: 'k' },
    origin: 'https://tidego.co', today: new Date(Date.UTC(2026, 5, 25)) });
  assert.match(html, /<h1>When does Next go on sale\?<\/h1>/);
  assert.match(html, /Yes — Next is on sale now, up to 50% off\./);
  assert.match(html, /"@type":"FAQPage"/);
  assert.match(html, /"@type":"BreadcrumbList"/);
  assert.match(html, /rel="canonical" href="https:\/\/tidego\.co\/brand\/next"/);
  // Links down to the emitted child page — the anti-cannibalisation hierarchy.
  assert.match(html, /href="https:\/\/tidego\.co\/centre\/westquay-southampton\/next"/);
  // Opt-in centre_slug must be a REAL stocked centre (NOT NULL + pass-4 rule).
  assert.match(html, /westquay-southampton/);
  assert.ok(!/@supabase\/supabase-js|createClient\(/.test(html), 'must not load supabase-js in the browser');
});

test('renderBrandPage links up to its national /brand/ parent when given', () => {
  const html = renderBrandPage({
    centre: { slug: 'westquay-southampton', name: 'Westquay', tideScore: 34, verdict: 'Rising', trajectory: 'RISING' },
    brand: { id: 'B001', name: 'Next', slug: 'next', saleUrl: 'https://x' },
    sale: { last_verified_date: '2026-06-02', last_verified_status: true },
    cycle: null, hours: null, siblings: [],
    supabase: { url: 'u', anonKey: 'k' }, origin: 'https://tidego.co',
    today: new Date(Date.UTC(2026, 5, 3)), brandHubSlug: 'next',
  });
  assert.match(html, /href="https:\/\/tidego\.co\/brand\/next"/);
});

test('guide dates roll into next year and titles carry the computed year', () => {
  // Two days after Boxing Day, the boxing-day guide's next occurrence is NEXT year.
  const after = new Date(Date.UTC(2026, 11, 28));
  const bd = GUIDES.find(g => g.slug === 'boxing-day-sales');
  const occ = guideOccurrences(bd, after);
  assert.equal(occ[0].year, 2027);
  assert.equal(bd.title(occ[0].year), 'Boxing Day sales 2027 — dates and what to expect');
  // Before it, same year.
  assert.equal(nextOccurrence({ m: 12, d: 26 }, new Date(Date.UTC(2026, 10, 1))).getUTCFullYear(), 2026);
});

test('calendarRows covers every guide anchor, soonest first', () => {
  const rows = calendarRows(new Date(Date.UTC(2026, 0, 2)));
  const anchorCount = GUIDES.reduce((a, g) => a + g.anchors.length, 0);
  assert.equal(rows.length, anchorCount);
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].date <= rows[i].date, 'rows must be date-sorted');
  assert.ok(rows.every(r => r.guideSlug), 'every row links a guide');
});

test('renderGuidePage and renderGuideCalendar emit LD, canonical, and live snapshot', () => {
  const today = new Date(Date.UTC(2026, 6, 19));
  const g = GUIDES.find(x => x.slug === 'summer-sales');
  const common = { national: { centreCount: 24, avgPct: 41.2 }, topCentres: [{ slug: 'bluewater', name: 'Bluewater', tideScore: 62 }], supabase: { url: 'u', anonKey: 'k' }, origin: 'https://tidego.co', today };
  const page = renderGuidePage({ guide: g, occurrences: guideOccurrences(g, today), ...common });
  assert.match(page, /<h1>UK summer sales 2026<\/h1>/);
  assert.match(page, /"@type":"FAQPage"/);
  assert.match(page, /rel="canonical" href="https:\/\/tidego\.co\/guides\/summer-sales"/);
  assert.match(page, /an average of 41% of shops are on sale/);
  assert.match(page, /href="https:\/\/tidego\.co\/centre\/bluewater"/);
  const cal = renderGuideCalendar({ rows: calendarRows(today), ...common });
  assert.match(cal, /rel="canonical" href="https:\/\/tidego\.co\/guides\/uk-sale-calendar"/);
  assert.match(cal, /href="https:\/\/tidego\.co\/guides\/black-friday"/);
  assert.match(cal, /"@type":"BreadcrumbList"/);
});

test('centre hub links page-worthy brands but renders thin ones as plain text', () => {
  // A thin brand (off-sale, no tracked cycles) gets no page, so it must NOT be
  // linked from the hub — only kept in the roster as plain text. A brand with
  // a live sale OR history is linked.
  const html = renderCentreHub({
    centre: { slug: 'westquay-southampton', name: 'Westquay', tideScore: 20, verdict: 'Rising', trajectory: 'RISING' },
    brands: [
      { name: 'Next', slug: 'next', onSale: true, cyclesRaw: [], hasPage: true },
      { name: 'Clarks', slug: 'clarks', onSale: false, cyclesRaw: [{ start_date: '2026-01-01', end_date: '2026-01-10' }], hasPage: true },
      { name: 'Quietco', slug: 'quietco', onSale: false, cyclesRaw: [], hasPage: false },
    ],
    hours: null, supabase: { url: 'u', anonKey: 'k' }, origin: 'https://tidego.co',
    today: new Date(Date.UTC(2026, 5, 3)),
  });
  assert.match(html, /<a href="https:\/\/tidego\.co\/centre\/westquay-southampton\/next">Next<\/a>/);
  assert.match(html, /<a href="https:\/\/tidego\.co\/centre\/westquay-southampton\/clarks">Clarks<\/a>/);
  // Thin brand stays in the roster (denominator stays honest) but is NOT a link.
  assert.match(html, /Quietco/);
  assert.ok(!/centre\/westquay-southampton\/quietco/.test(html), 'thin brand must not be linked');
  assert.match(html, /3 tracked shops/, 'roster denominator still counts all tracked brands');
});

test('weekly digest aggregates a completed week and flags peaks', () => {
  const shaped = [{
    centre: { slug: 'westquay-southampton', name: 'Westquay' },
    scoreHistory: [
      { score_date: '2026-07-06', tide_score: 20, verdict: 'Rising' },
      { score_date: '2026-07-09', tide_score: 41, verdict: 'Peak' },
      { score_date: '2026-07-12', tide_score: 38, verdict: 'Easing' },
    ],
  }, {
    centre: { slug: 'bluewater', name: 'Bluewater' },
    scoreHistory: [
      { score_date: '2026-07-06', tide_score: 50, verdict: 'Peak' },
      { score_date: '2026-07-12', tide_score: 40, verdict: 'Easing' },
    ],
  }];
  // Monday 6 July 2026 → week 6–12 July.
  const d = buildWeekDigest(shaped, new Date(Date.UTC(2026, 6, 6)));
  assert.equal(d.centreCount, 2);
  assert.equal(d.natStart, 35); // (20+50)/2
  assert.equal(d.natEnd, 39);   // (38+40)/2
  assert.equal(d.risers.length, 1);
  assert.equal(d.risers[0].slug, 'westquay-southampton');
  assert.equal(d.peaked.length, 2);
  // No data in the week → null (week skipped).
  assert.equal(buildWeekDigest(shaped, new Date(Date.UTC(2026, 4, 4))), null);
});

test('buildWeeklyPosts emits dated, trend-only posts for completed weeks', () => {
  const shaped = [{
    centre: { slug: 'westquay-southampton', name: 'Westquay' },
    scoreHistory: [
      { score_date: '2026-07-06', tide_score: 20, verdict: 'Rising' },
      { score_date: '2026-07-12', tide_score: 38, verdict: 'Peak' },
    ],
  }];
  // "Today" = Wed 15 July → most recent completed week is 6–12 July.
  const posts = buildWeeklyPosts(shaped, new Date(Date.UTC(2026, 6, 15)), { origin: 'https://tidego.co' });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].slug, 'this-weeks-tide-2026-07-06');
  assert.equal(posts[0].date, '2026-07-12');
  assert.match(posts[0].title, /w\/c 6 July 2026/);
  assert.match(posts[0].html, /href="https:\/\/tidego\.co\/centre\/westquay-southampton"/);
  assert.ok(!/go now/i.test(posts[0].html), 'recommendation language is forbidden outside the PEAK badge');
  assert.equal(mondayOf(new Date(Date.UTC(2026, 6, 19))).toISOString().slice(0, 10), '2026-07-13'); // Sunday → its own week's Monday
});

test('static pages hand off into the app with the centre context intact', () => {
  const common = {
    centre: { slug: 'westquay-southampton', name: 'Westquay', tideScore: 20, verdict: 'Rising', trajectory: 'RISING' },
    supabase: { url: 'u', anonKey: 'k' }, origin: 'https://tidego.co', today: new Date(Date.UTC(2026, 5, 3)),
  };
  const hub = renderCentreHub({ ...common, brands: [], hours: null });
  const brandPage = renderBrandPage({ ...common, brand: { id: 'B001', name: 'Next', slug: 'next' }, sale: null, cycle: null, hours: null, siblings: [] });
  assert.match(hub, /href="https:\/\/tidego\.co\/\?centre=westquay-southampton"/);
  assert.match(brandPage, /href="https:\/\/tidego\.co\/\?centre=westquay-southampton"/);
});

// D20 regression. Commit 92de9ba added four vercel.json 301s on the false
// premise that the July 2026 centre audit renamed centre ids. It renamed
// nothing: `westfield-london-shepherds` and `bluewater-kent` are the live
// slugs, and the invented destinations (`westfield-london`, `bluewater`) 404.
// Because a Vercel redirect is evaluated BEFORE the static file is served, the
// rules 301'd away from pages seo/generate.mjs was still emitting — Google
// de-indexed two of the largest centres and every one of their brand pages.
//
// No centre has ever been renamed, so a /centre/ redirect is never correct
// without a rename migration in supabase/migrations/ to point at. If you are
// adding one, add that migration first and relax this test deliberately.
test('vercel.json ships no /centre/ redirect (D20 — none has ever been legitimate)', async () => {
  const cfg = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const centreRules = (cfg.redirects || []).filter(r =>
    /^\/centre\//.test(r.source || '') || /^\/centre\//.test(r.destination || ''));
  assert.deepEqual(centreRules, [],
    'a /centre/ redirect whose source is a live centre 301s away from generated pages and de-indexes them — see DECISIONS.md D20');
});
