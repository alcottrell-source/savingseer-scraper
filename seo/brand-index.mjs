// brand-index.mjs
// Pure aggregation: per-centre shaped data -> one national record per brand,
// for the /brand/<slug> pages ("when does {brand} go on sale?" — the brand-only
// head query that the centre-scoped pages can't own). No DB access here;
// generate.mjs passes in the already-shaped centre list and renders the result.
//
// Sale cycles are brand-level (national) in the DB, so every centre carrying a
// brand fetched identical cycle rows — first occurrence wins, no merging needed.

import { slugify } from './render.mjs';

function newRecord(b) {
  return {
    id: b.id, name: b.name, cluster: b.cluster, saleUrl: b.saleUrl,
    sale: b.sale, cycle: b.cycle, cyclesRaw: b.cyclesRaw,
    onSale: b.onSale, hasPage: b.hasPage,
    centres: [],
  };
}

// shapedList: [{ centre: {slug,name,...}, brands: [shaped brand] }] — ONLY the
// centres that passed the "no data, no page" gate (their child pages exist, so
// the national page's centre links can never 404).
//
// nationalBrands (optional): every tracked brand, shaped the same way, loaded
// WITHOUT a centre join. This is what lets a brand that is stocked at none of
// the tracked centres still get its national page. 25 of the 90 tracked brands
// are in exactly that position (Barbour, Patagonia, UGG, Boden, Joules…) — the
// admin verifies them weekly and, sourced only through centres, they appeared
// on no page anywhere. Sale cycles are national, so a brand with no shop in a
// tracked mall still has a complete, honest answer to "when does it go on sale".
export function buildBrandIndex(shapedList, nationalBrands = null) {
  const byId = new Map();

  // National base first, so presence at a centre is an ENRICHMENT of the brand
  // record rather than the thing that brings it into existence.
  for (const b of (nationalBrands || [])) {
    if (!byId.has(b.id)) byId.set(b.id, newRecord(b));
  }

  for (const { centre, brands } of shapedList) {
    for (const b of brands) {
      let rec = byId.get(b.id);
      // Still create on demand: fixture builds pass no national list, and a
      // brand present at a centre but missing from the national read should
      // never silently vanish.
      if (!rec) { rec = newRecord(b); byId.set(b.id, rec); }
      // Link only to child pages that were actually emitted (b.hasPage). The
      // brand is still listed as stocked at the centre either way.
      rec.centres.push({ slug: centre.slug, name: centre.name, childSlug: b.slug, hasChildPage: !!b.hasPage });
    }
  }

  // Stable national slugs: slugify(name) with global dedupe, same suffix rule
  // as the per-centre child slugs so collisions resolve predictably.
  //
  // Assignment order is sorted by brand id, NOT Map insertion order. Insertion
  // order depends on which centres happened to be generated, so adding a brand
  // (or a centre dropping below the roster floor) could renumber the `-2`
  // dedupe suffix of an UNRELATED brand and 404 an already-indexed URL. Sorting
  // by id makes each brand's slug depend only on the brands that sort before
  // it. No two tracked brands currently collide, so this is a no-op today — it
  // exists so that stays true when the brand set changes.
  const used = new Set();
  const out = [];
  for (const rec of [...byId.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)))) {
    let slug = slugify(rec.name), n = 2;
    while (used.has(slug)) slug = `${slugify(rec.name)}-${n++}`;
    used.add(slug);
    rec.slug = slug;
    rec.centres.sort((a, b) => a.name.localeCompare(b.name));
    out.push(rec);
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

// Same thin-page rule as the child pages: a national brand page only exists if
// the brand has a live sale or at least one tracked episode.
export function brandHasNationalPage(rec) {
  return !!(rec.onSale || (rec.cyclesRaw && rec.cyclesRaw.length > 0));
}

// First tracked centre alphabetically — a stable, always-stocked centre for
// the brand. Used for centre-scoped context; the /brand/ page's own opt-in now
// writes the 'national' sentinel instead (see renderBrandHub), because that
// page is national and a brand stocked at no tracked centre has no valid
// centre slug to offer.
export function primaryCentreSlug(rec) {
  return rec.centres.length ? rec.centres[0].slug : null;
}
