// generate.mjs
// Build-time SEO page generator. Runs server-side (during `vercel build` or
// `node seo/generate.mjs`), so reading via supabase-js is fine here — the
// browser-only pgRead/pgUpsert rule applies to the GENERATED pages, not to this.
//
// Scope: ALL active centres that have a current Tide Score. Enforces "no data,
// no page": a centre needs a current Tide Score AND at least one present brand;
// a brand needs a centre_brands row (present=true). Centres failing that are
// skipped rather than shipped as thin/empty pages (which hurt SEO).
//
// Usage:
//   node seo/generate.mjs                      # live Supabase, write into repo root
//   node seo/generate.mjs --fixtures seo/fixtures.westquay.json --out .seo-sample
//
// Env (live mode): SUPABASE_URL, SUPABASE_SERVICE_KEY (read), SUPABASE_ANON_KEY
// (embedded in pages for the browser opt-in), SEO_ORIGIN (default https://tidego.co).

import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { renderBrandPage, renderBrandHub, renderCentreHub, renderGuidePage, renderGuideCalendar, renderBlogIndex, renderBlogPost, slugify, isOnSale } from './render.mjs';
import { buildBrandIndex, brandHasNationalPage } from './brand-index.mjs';
import { MIN_TRACKED_BRANDS, centreQualifies, centreSkipReason, extractAppCatalogue, compareCatalogue } from './catalogue-check.mjs';
import { GUIDES, guideOccurrences, calendarRows } from './guides.mjs';
import { buildWeeklyPosts } from './weekly-post.mjs';
import { loadPosts } from './blog.mjs';
import { nextSaleWindow } from './next-sale-window.mjs';

const ORIGIN = process.env.SEO_ORIGIN || 'https://tidego.co';

// By default a build that can't produce any SEO pages FAILS (non-zero exit) so
// Vercel keeps the last good deploy live instead of shipping an empty site that
// 404s every already-indexed /centre/ page. Set SEO_ALLOW_EMPTY=1 to opt back
// into the old "ship anyway" behaviour (e.g. an intentional teardown).
const ALLOW_EMPTY = /^(1|true|yes)$/i.test(process.env.SEO_ALLOW_EMPTY || '');

// Public Supabase read credentials — the same anon key the live dashboard ships
// to browsers. The SEO generator only reads anon-readable reference data, so it
// can build with these and needs NO private key / Vercel config. Env vars
// override if present.
const PUBLIC_SUPABASE_URL = 'https://vrezzwadwzrmumjpdgge.supabase.co';
const PUBLIC_SUPABASE_ANON_KEY = 'sb_publishable_qid8Ej6biCOmKLjLIY5DfA_nzJXmc9G';
const SUPABASE_URL = process.env.SUPABASE_URL || PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || PUBLIC_SUPABASE_ANON_KEY;

// Opening hours are NOT in the DB (see audit). Hardcoded per centre here.
// TODO(v2): confirm WestQuay hours / move to a small config table.
const CENTRE_HOURS = {
  'westquay-southampton': 'Mon–Fri 9am–8pm, Sat 9am–7pm, Sun 11am–5pm',
};

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}

// ── Data loading ────────────────────────────────────────────────────────────
async function loadFromFixtures(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function loadCentreData(sb, centreRow) {
  const centreId = centreRow.id;

  const { data: scoreRows } = await sb.from('centre_seer_scores')
    .select('tide_score,verdict,trajectory,bluf,score_date')
    .eq('centre_id', centreId).order('score_date', { ascending: false }).limit(1);
  const score = scoreRows && scoreRows[0];

  // Recent score history for the auto-generated weekly blog posts
  // (seo/weekly-post.mjs). 90 days comfortably covers the 12-week archive.
  const histCutoff = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  const { data: historyRows } = await sb.from('centre_seer_scores')
    .select('tide_score,verdict,score_date')
    .eq('centre_id', centreId).gte('score_date', histCutoff)
    .order('score_date', { ascending: true });

  const { data: cb } = await sb.from('centre_brands')
    .select('brand_id,present').eq('centre_id', centreId).eq('present', true);
  const brandIds = (cb || []).map(r => r.brand_id);

  // Skip the brand/sale/cycle reads entirely for a centre with no present
  // brands — an empty `.in('id', [])` is wasteful and the centre is skipped
  // downstream anyway.
  let brandRows = [], saleRows = [], cycleRows = [];
  if (brandIds.length) {
    ({ data: brandRows } = await sb.from('brands')
      .select('id,name,cluster,sale_url').in('id', brandIds));
    ({ data: saleRows } = await sb.from('brand_sale_events')
      .select('brand_id,last_verified_status,last_verified_date,active_cycle_id').in('brand_id', brandIds));
    // ALL cycles (not just the open one): closed cycles ARE the past-sale history
    // the brand pages render. The open cycle (end_date null) is the live episode.
    ({ data: cycleRows } = await sb.from('brand_sale_cycles')
      .select('brand_id,start_date,end_date,max_discount_pct,sale_type').in('brand_id', brandIds)
      .order('start_date', { ascending: false }));
  }

  return {
    centre: { slug: centreRow.id, name: centreRow.name },
    score,
    scoreHistory: historyRows || [],
    brands: brandRows || [],
    sales: saleRows || [],
    cycles: cycleRows || [],
  };
}

// Every tracked brand, with no centre join — the source for the national
// /brand/ pages. Sale state and sale cycles are brand-level (national) in the
// DB, so a brand needs no shop in a tracked centre to have a complete answer
// to "when does {brand} go on sale?". Sourcing brand pages through centres
// silently excluded the 25 tracked brands that are present at none of them.
async function loadAllBrandsNational(sb) {
  const { data: brandRows, error } = await sb.from('brands').select('id,name,cluster,sale_url').order('id');
  if (error) throw new Error(error.message);
  const brandIds = (brandRows || []).map(b => b.id);
  if (!brandIds.length) return { brands: [], sales: [], cycles: [] };

  const { data: saleRows } = await sb.from('brand_sale_events')
    .select('brand_id,last_verified_status,last_verified_date,active_cycle_id').in('brand_id', brandIds);
  const { data: cycleRows } = await sb.from('brand_sale_cycles')
    .select('brand_id,start_date,end_date,max_discount_pct,sale_type').in('brand_id', brandIds)
    .order('start_date', { ascending: false });

  return { brands: brandRows || [], sales: saleRows || [], cycles: cycleRows || [] };
}

async function loadAllFromSupabase() {
  const { createClient } = await import('@supabase/supabase-js');
  // Read-only via the public anon key (RLS-protected). No private key needed.
  const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

  const { data: centres, error } = await sb.from('centres')
    .select('id,name,active').eq('active', true).order('id');
  if (error) throw new Error(error.message);
  if (!centres || !centres.length) throw new Error('no active centres found');

  // Sequential to stay gentle on the anon endpoint; dozens of centres at build
  // time is still fast.
  const list = [];
  for (const c of centres) list.push(await loadCentreData(sb, c));
  return { list, national: await loadAllBrandsNational(sb) };
}

// ── Shaping ─────────────────────────────────────────────────────────────────
// Shared by the per-centre path and the national path so a brand's sale state,
// live cycle and hasPage rule are derived identically wherever it's rendered.
function shapeBrandList(brandRows, saleRows, cycleRows) {
  const saleByBrand = Object.fromEntries((saleRows || []).map(s => [s.brand_id, s]));
  // All cycles per brand (newest-first); the open one (no end_date) is the live sale.
  const cyclesByBrand = {};
  for (const c of (cycleRows || [])) (cyclesByBrand[c.brand_id] ||= []).push(c);

  const usedSlugs = new Set();
  return (brandRows || []).map(b => {
    let slug = slugify(b.name), n = 2;
    while (usedSlugs.has(slug)) slug = `${slugify(b.name)}-${n++}`;
    usedSlugs.add(slug);
    const sale = saleByBrand[b.id] || null;
    const cyclesRaw = cyclesByBrand[b.id] || [];
    const open = cyclesRaw.find(c => !c.end_date) || null;
    const onSale = isOnSale(sale);
    return {
      id: b.id, name: b.name, slug, cluster: b.cluster, saleUrl: b.sale_url,
      sale, cycle: open ? { startDate: open.start_date, maxDiscountPct: open.max_discount_pct, saleType: open.sale_type } : null,
      cyclesRaw,
      onSale,
      // A brand earns its own page only if it has something unique to say:
      // a live sale, or at least one tracked past sale episode. A brand that's
      // off-sale with zero history would render a near-duplicate template (only
      // the brand + centre name differ), which Google flags "Crawled – currently
      // not indexed". Such brands stay on the centre hub roster but get no URL.
      hasPage: onSale || cyclesRaw.length > 0,
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

function shape(raw, today) {
  const brands = shapeBrandList(raw.brands, raw.sales, raw.cycles);

  const s = raw.score || {};
  const centre = {
    slug: raw.centre.slug, name: raw.centre.name,
    tideScore: s.tide_score ?? 0, verdict: s.verdict || 'Quiet', trajectory: s.trajectory || 'FLAT',
    bluf: s.bluf || '', scoreDate: s.score_date || null,
  };
  return { centre, brands, hasScore: !!raw.score, scoreHistory: raw.scoreHistory || [] };
}

// ── Redirect validation ──────────────────────────────────────────────────────
// Read vercel.json's `redirects` and check each /centre/<slug> rule against the
// authoritative set of current active centre slugs. Pure diagnostics: it logs
// build-log warnings and NEVER throws or fails the build (a wrong redirect is a
// soft-404, not a reason to drop the whole deploy). Resolves vercel.json
// relative to this module so it works regardless of the build's cwd.
async function validateRedirects(currentSlugs) {
  let cfg;
  try {
    cfg = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  } catch (e) {
    console.error(`[seo] redirect check skipped — could not read vercel.json (${e.message}).`);
    return;
  }
  const centreSlug = (path) => {
    const m = /^\/centre\/([^/]+)/.exec(path || '');
    return m ? m[1] : null;
  };
  let checked = 0;
  for (const r of (cfg.redirects || [])) {
    const dest = centreSlug(r.destination);
    const src = centreSlug(r.source);
    if (dest && !currentSlugs.has(dest)) {
      console.error(`[seo] WARNING: redirect ${r.source} → ${r.destination} points at a slug that is NOT a current active centre — it will 301 into a 404. Fix the destination in vercel.json.`);
    }
    if (src && currentSlugs.has(src)) {
      console.error(`[seo] WARNING: redirect source ${r.source} matches a CURRENT active centre — Vercel 301s away from pages this build is still generating, so Google de-indexes them (see D20). Remove it from vercel.json.`);
    }
    if (dest || src) checked++;
  }
  if (checked) console.log(`[seo] redirect check: ${checked} centre redirect(s) validated against ${currentSlugs.size} active centres.`);
}

// ── Centre catalogue drift ───────────────────────────────────────────────────
// The app's centre catalogue is hardcoded in index.html (CENTRE_NAMES + the
// PRESENCE matrix); the DB's is `centres.active` + `centre_brands.present`.
// Nothing enforced agreement and they drifted hard (Aug 2026: 48 active DB
// centres to the app's 24; Highcross 41 tracked in the DB vs 14 in the app).
// A /centre/ page for a centre the app can't render is a dead end for the
// search visitor it was built to catch, so make the gap loud in the build log.
// Diagnostics only — warn, never throw (same posture as validateRedirects).
async function validateCentreCatalogue(dbCentres) {
  let html;
  try {
    html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  } catch (e) {
    console.error(`[seo] catalogue check skipped — could not read index.html (${e.message}).`);
    return;
  }
  const app = extractAppCatalogue(html);
  if (!app) {
    console.error('[seo] catalogue check skipped — could not parse CENTRE_NAMES/PRESENCE from index.html.');
    return;
  }
  const { unrenderable, countDrift, matchedCount } = compareCatalogue(dbCentres, app);

  for (const c of unrenderable) {
    console.error(`[seo] WARNING: active centre "${c.name}" (${c.slug}, ${c.tracked} tracked brand(s)) has NO match in index.html's CENTRE_NAMES — its pages link into an app that cannot display it. Deactivate it in the DB or add it to the app.`);
  }
  for (const d of countDrift) {
    console.error(`[seo] WARNING: "${d.name}" tracked-brand count drift — app PRESENCE says ${d.appCount}, DB centre_brands says ${d.dbCount}. The hub page and the app's brand grid will disagree.`);
  }
  console.log(`[seo] catalogue check: ${matchedCount}/${dbCentres.length} active centre(s) resolve to the app's ${app.names.length}-centre catalogue; ${unrenderable.length} unrenderable, ${countDrift.length} with count drift.`);
}

// ── Main ────────────────────────────────────────────────────────────────────
async function main() {
  const fixtures = arg('--fixtures');
  const outDir = arg('--out') || '.';
  // today is passed explicitly into pure helpers (no hidden Date.now in them).
  const today = new Date();

  // If the data source can't be reached (missing build-time env vars, transient
  // DB error, etc.) we must NOT ship an empty site: doing so blanks the sitemap
  // and 404s every already-indexed /centre/ page at once. Fail the build instead
  // so Vercel keeps the last good deploy serving. SEO_ALLOW_EMPTY=1 restores the
  // old "warn and ship anyway" behaviour.
  let rawList, rawNational = null;
  try {
    if (fixtures) {
      rawList = [await loadFromFixtures(fixtures)];
    } else {
      ({ list: rawList, national: rawNational } = await loadAllFromSupabase());
    }
  } catch (e) {
    console.error(`[seo] ERROR: could not load data (${e.message}).`);
    console.error('[seo] Check SUPABASE_URL / SUPABASE_ANON_KEY are available to the BUILD step in Vercel.');
    if (ALLOW_EMPTY) {
      console.error('[seo] SEO_ALLOW_EMPTY set — shipping the site WITHOUT SEO pages (exit 0).');
      process.exit(0);
    }
    console.error('[seo] FAILING THE BUILD so Vercel keeps the last good deploy live and the');
    console.error('[seo] already-indexed /centre/ pages do NOT all start returning 404.');
    console.error('[seo] (Set SEO_ALLOW_EMPTY=1 to ship without SEO pages anyway.)');
    process.exit(1);
  }

  const supabase = { url: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY };
  const buildDay = today.toISOString().slice(0, 10);
  const urls = [];
  const centresBySlug = {}; // slug -> { name }, for resolving blog relatedCentres
  let centreCount = 0, skipped = 0, brandPagesSkipped = 0;

  // Latest sane YYYY-MM-DD from the candidates, falling back to the build day so
  // every <url> still gets a <lastmod> even when a centre/brand has no date.
  function lastmodFrom(...candidates) {
    const days = candidates.filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d)).map(d => d.slice(0, 10));
    return days.length ? days.sort().at(-1) : buildDay;
  }

  // Replace the marker blocks in index.html with real anchors so the homepage's
  // static HTML links every generated /centre/ hub AND /brand/ hub (without the
  // brand block, the national pages sit 3 hops from the homepage with JS off).
  // Escapes names, sorts alphabetically, leaves a block untouched (with a
  // warning) if its markers are missing, and writes the file once.
  async function injectHomepageLinks(dir, centres, brands) {
    const file = join(dir, 'index.html');
    let html;
    try { html = await readFile(file, 'utf8'); } catch { return; } // sample builds have no homepage
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const inject = (marker, label, items, hrefOf) => {
      const START = `<!-- SEO:${marker}:START -->`, END = `<!-- SEO:${marker}:END -->`;
      const a = html.indexOf(START), b = html.indexOf(END);
      if (a < 0 || b < 0 || b < a) { console.error(`[seo] WARNING: ${marker} markers missing in index.html — homepage keeps no ${label} links.`); return; }
      const links = items.slice().sort((x, y) => x.name.localeCompare(y.name))
        .map(i => `<a href="${hrefOf(i)}">${esc(i.name)} sales</a>`).join('\n    ');
      const block = `${START}\n  <nav class="footer-centres" aria-label="${esc(label[0].toUpperCase() + label.slice(1))} we track">\n    ${links}\n  </nav>\n  ${END}`;
      html = html.slice(0, a) + block + html.slice(b + END.length);
      console.log(`[seo] homepage: injected ${items.length} ${label.replace(/s$/, '')}-hub links into index.html.`);
    };
    inject('CENTRE_LINKS', 'centres', centres, c => `/centre/${c.slug}`);
    inject('BRAND_LINKS', 'brands', brands, b => `/brand/${b.slug}`);
    await writeFile(file, html, 'utf8');
  }

  async function emit(relPath, html, lastmod) {
    const full = join(outDir, relPath, 'index.html');
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, html, 'utf8');
    urls.push({ loc: `${ORIGIN}/${relPath}`, lastmod: lastmod || buildDay });
  }

  // Shape everything first so the national brand index (below) sees the same
  // per-centre data — including the per-centre child slugs — the pages use.
  const shapedAll = rawList.map(raw => shape(raw, today));
  const generatedShaped = []; // centres that passed the no-data gate

  // The national brand index must exist BEFORE the centre loop so child pages
  // can link up to their /brand/ parent. Built from gate-passing centres only,
  // so every centre link on a /brand/ page points at an emitted child page.
  for (const s of shapedAll) {
    if (centreQualifies(s)) generatedShaped.push(s);
  }
  // Catalogue drift (live builds only — a single-centre fixture set would
  // false-positive every other centre as "missing"). Runs before the emit loop
  // so the warnings sit above the per-centre page lines in the build log.
  if (!fixtures) {
    await validateCentreCatalogue(shapedAll.map(s => ({
      slug: s.centre.slug, name: s.centre.name, tracked: (s.brands || []).length,
    })));
  }

  // National brand records come from the centre-independent read, so a brand
  // stocked at none of the tracked centres still gets its /brand/ page. Falls
  // back to centre-derived brands only (fixture builds pass no national set).
  const shapedNational = rawNational
    ? shapeBrandList(rawNational.brands, rawNational.sales, rawNational.cycles)
    : null;
  const brandIndex = buildBrandIndex(generatedShaped, shapedNational);
  const nationalBrands = brandIndex.filter(brandHasNationalPage);
  if (shapedNational) {
    const centreless = nationalBrands.filter(b => !b.centres.length).length;
    console.log(`[seo] brand index: ${brandIndex.length} tracked brand(s), ${nationalBrands.length} with a page, ${centreless} of those stocked at no tracked centre.`);
  }
  const hubSlugByBrandId = new Map(nationalBrands.map(b => [b.id, b.slug]));

  for (const shaped of shapedAll) {
    const { centre, brands } = shaped;
    // NO DATA, NO PAGE: a centre needs a current Tide Score and a real roster.
    // The MIN_TRACKED_BRANDS floor is the part that matters in practice — the
    // scorer happily emits centres with 1, 3 or 7 tracked shops, where the
    // Tide Score is noise (one shop flipping moves a 10-brand centre 10 points)
    // and the page presents that as a centre-wide signal.
    if (!centreQualifies(shaped)) {
      console.error(`[seo] ${centre.slug}: skipping (no data, no page — ${centreSkipReason(shaped)}).`);
      skipped++;
      continue;
    }

    const hours = CENTRE_HOURS[centre.slug] || null;

    // Only brands with a live sale or tracked history get their own URL (see
    // `hasPage` in shape()). The hub still lists every tracked brand — skipped
    // ones render as plain text there, never as links to a page that 404s.
    const pageBrands = brands.filter(b => b.hasPage);
    const thinSkipped = brands.length - pageBrands.length;

    // Centre hub — freshness = the centre's score date.
    await emit(`centre/${centre.slug}`, renderCentreHub({ centre, brands, hours, supabase, origin: ORIGIN, today }),
      lastmodFrom(centre.scoreDate));

    // Brand × centre pages (the workhorse) — freshness = newest of the brand's
    // last verified date and the centre score date. Siblings link only to other
    // brands that also have a page, so "Other shops" never points at a 404.
    for (const b of pageBrands) {
      const siblings = pageBrands.filter(x => x.slug !== b.slug).map(x => ({ slug: x.slug, name: x.name, onSale: x.onSale }));
      await emit(`centre/${centre.slug}/${b.slug}`,
        renderBrandPage({ centre, brand: b, sale: b.sale, cycle: b.cycle, hours, siblings, supabase, origin: ORIGIN, today,
          brandHubSlug: hubSlugByBrandId.get(b.id) || null }),
        lastmodFrom(centre.scoreDate, b.sale && b.sale.last_verified_date));
    }
    centresBySlug[centre.slug] = { name: centre.name };
    centreCount++;
    brandPagesSkipped += thinSkipped;
    console.log(`[seo] ${centre.slug}: ${1 + pageBrands.length} pages (Tide Score ${centre.tideScore}, ${centre.verdict})${thinSkipped ? `, ${thinSkipped} thin brand page${thinSkipped === 1 ? '' : 's'} skipped` : ''}.`);
  }

  // Homepage internal links: inject crawlable /centre/ and /brand/ hub anchors
  // into index.html's static footer (between the SEO:CENTRE_LINKS and
  // SEO:BRAND_LINKS markers). The homepage is the domain's highest-authority
  // URL and its centre <select> options are not anchors — without this, the
  // hubs are reachable only via the sitemap and a couple of blog posts. Runs on
  // the build copy of index.html (Vercel), so the repo file itself keeps empty
  // marker blocks; skipped harmlessly when index.html isn't in outDir
  // (fixture/sample builds).
  await injectHomepageLinks(outDir,
    Object.entries(centresBySlug).map(([slug, { name }]) => ({ slug, name })),
    nationalBrands);

  // Redirect sanity-check (live builds only). vercel.json 301s retired centre
  // slugs (the July 2026 audit renamed some centre ids; Google crawled the OLD
  // /centre/<slug> URLs and they now 404). Those redirect targets were guessed
  // from Search Console + repo hints and can't be verified without the live DB —
  // so cross-check them here, where we DO hold the authoritative active-slug set.
  // Warn (never fail) on a destination that isn't a current centre (a 301 → 404
  // chain) or a source that IS one (shadowing a live page). Skipped for fixture
  // builds, whose single-centre set would false-positive. See vercel.json.
  if (!fixtures) await validateRedirects(new Set(Object.keys(centresBySlug)));

  // National /brand/ pages — the brand-only head query ("when does {brand} go
  // on sale?"). Same thin-page rule as the children; freshness = newest of the
  // brand's last-verified date and its latest cycle activity.
  for (const b of nationalBrands) {
    const newest = (b.cyclesRaw && b.cyclesRaw[0]) || null;
    await emit(`brand/${b.slug}`, renderBrandHub({ brand: b, supabase, origin: ORIGIN, today }),
      lastmodFrom(b.sale && b.sale.last_verified_date, newest && newest.end_date, newest && newest.start_date));
  }
  if (nationalBrands.length) console.log(`[seo] brand: ${nationalBrands.length} national brand page(s).`);

  // Guard: 0 pages means the data load succeeded but every centre was skipped
  // (no score / no present brands), or RLS silently returned nothing. Writing
  // the empty sitemap now would de-index every live /centre/ page, so fail the
  // build and keep the last good deploy — unless SEO_ALLOW_EMPTY says otherwise.
  if (!urls.length && !ALLOW_EMPTY) {
    console.error('[seo] ERROR: 0 pages generated — every centre was skipped or returned no data.');
    console.error('[seo] Refusing to overwrite sitemap.xml with an empty one and de-index every');
    console.error('[seo] live /centre/ page. FAILING THE BUILD so the last good deploy stays up.');
    console.error('[seo] (Set SEO_ALLOW_EMPTY=1 if a genuinely empty site is intended.)');
    process.exit(1);
  }

  // Seasonal guides (/guides/*) — evergreen year-free URLs targeting the
  // seasonal head queries ("boxing day sales", "when do summer sales start
  // uk"). Titles and dates recompute per build, so the pages never carry a
  // stale year (unlike the hand-written uk-sale-calendar-2026 post). Emitted
  // after the 0-pages guard, like the blog, so the guard stays keyed on
  // centre output. The live-snapshot line self-omits when no centres built.
  const guideNational = generatedShaped.length ? {
    centreCount: generatedShaped.length,
    avgPct: generatedShaped.reduce((a, s) => a + (Number(s.centre.tideScore) || 0), 0) / generatedShaped.length,
  } : null;
  const guideTopCentres = generatedShaped.slice()
    .sort((a, b) => (Number(b.centre.tideScore) || 0) - (Number(a.centre.tideScore) || 0))
    .slice(0, 3).map(s => ({ slug: s.centre.slug, name: s.centre.name, tideScore: s.centre.tideScore }));
  await emit('guides/uk-sale-calendar',
    renderGuideCalendar({ rows: calendarRows(today), national: guideNational, topCentres: guideTopCentres, supabase, origin: ORIGIN, today }));
  for (const g of GUIDES) {
    await emit(`guides/${g.slug}`,
      renderGuidePage({ guide: g, occurrences: guideOccurrences(g, today), national: guideNational, topCentres: guideTopCentres, supabase, origin: ORIGIN, today }));
  }
  console.log(`[seo] guides: ${GUIDES.length} guide(s) + calendar.`);

  // Blog (hand-written Markdown posts). Emitted AFTER the 0-pages guard above so
  // that guard stays keyed on CENTRE output — the blog index always emits (even
  // empty), which would otherwise mask a Supabase outage and de-index every
  // /centre/ page. Routed through emit() so /blog and /blog/<slug> land in the
  // sitemap automatically. relatedCentres resolve only against centres actually
  // generated this run (centresBySlug).
  const posts = await loadPosts(join('seo', 'blog'), { centresBySlug });
  // Auto-generated weekly digests ("This week's tide") from the centres' score
  // history — a new dated post lands every Monday via the daily rebuild, with
  // zero hand-writing (seo/weekly-post.mjs). Merged into the same blog index.
  const weeklyPosts = buildWeeklyPosts(generatedShaped, today, { origin: ORIGIN });
  const allPosts = [...posts, ...weeklyPosts]
    .sort((a, b) => ((a.date || '') < (b.date || '') ? 1 : -1));
  await emit('blog', renderBlogIndex(allPosts, { origin: ORIGIN, supabase }));
  for (const post of allPosts) {
    const siblings = allPosts.filter(p => p.slug !== post.slug);
    await emit(`blog/${post.slug}`, renderBlogPost(post, { origin: ORIGIN, supabase, siblings }));
  }
  console.log(`[seo] blog: ${posts.length} post(s) + ${weeklyPosts.length} weekly digest(s) + index.`);

  // Sitemap (every generated page, across all centres). Ensure outDir exists
  // even if every centre was skipped, so the sitemap write never ENOENTs.
  await mkdir(outDir, { recursive: true });
  // Homepage first — the dynamic app at / carries its own canonical/description
  // and is the entry point, so it belongs in the sitemap alongside the /centre/
  // pages (which are the only URLs collected in `urls` during page emit).
  urls.unshift({ loc: `${ORIGIN}/`, lastmod: buildDay });
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls.map(u => `  <url><loc>${u.loc}</loc><lastmod>${u.lastmod}</lastmod></url>`).join('\n') + `\n</urlset>\n`;
  await writeFile(join(outDir, 'sitemap.xml'), sitemap, 'utf8');

  const w = nextSaleWindow(today);
  console.log(`[seo] Generated ${urls.length} pages across ${centreCount} centre(s) (${skipped} centre(s) skipped, ${brandPagesSkipped} thin brand page(s) skipped).`);
  console.log(`[seo] Next sale window: ${w ? w.label + ' ' + w.approx : 'n/a'}`);
  console.log(`[seo] Sitemap: ${join(outDir, 'sitemap.xml')} (${urls.length} urls)`);
}

main().catch(e => {
  // An unexpected crash mid-build can leave a partial/inconsistent page set, so
  // fail the build (Vercel keeps the last good deploy) rather than silently
  // shipping it. SEO_ALLOW_EMPTY=1 restores the old "ship anyway" behaviour.
  console.error('[seo] ERROR: SEO generation failed unexpectedly:', e.message);
  if (ALLOW_EMPTY) {
    console.error('[seo] SEO_ALLOW_EMPTY set — exiting 0 so the rest of the site still deploys.');
    process.exit(0);
  }
  console.error('[seo] Failing the build so Vercel keeps the last good deploy (avoids mass 404s).');
  process.exit(1);
});
