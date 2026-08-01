// brand-cadence.mjs
// Pure: turns a brand's sale episodes into the rhythm facts its /brand/ page
// needs. No DB, no fs, no Date.now — callers pass `today` in.
//
// Why: renderBrandHub's H1 is "When does {brand} go on sale?" and the answer
// was nextSaleWindowSentenceNational() — a generic UK retail-calendar line,
// IDENTICAL on all ~90 brand pages. That's a weak answer to the head query and
// near-duplicate content across an entire page type. The DB already holds the
// real answer: brand_sale_cycles is an admin-verified record of when each
// retailer discounts, how deep, and for how long. This module reads that
// record; the page states it.
//
// HARD RULE — descriptive only, never predictive (PRD §4.4; the brand detail
// sheet honours the same rule). "Has gone on sale about every 11 weeks" is a
// statement about the past. "The next sale will be in November" is a forecast
// and must never appear. The confidence tiers below exist to keep the copy
// honest when there isn't enough history to characterise a rhythm at all.

const DAY_MS = 86400000;

function dayMs(s) {
  const [y, m, d] = String(s).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function median(nums) {
  if (!nums.length) return null;
  const s = nums.slice().sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

// Confidence in the cadence claim, driven purely by how many COMPLETED
// episodes we've seen — one completed sale tells you nothing about rhythm,
// two gives a single interval (a fact, not a pattern), three or more supports
// a "typically" claim.
//   'none' → say nothing about cadence; the page falls back to the calendar.
//   'thin' → state the interval(s) factually, no "typically".
//   'ok'   → a characterisation is fair.
export function cadenceConfidence(completedCount) {
  if (completedCount >= 3) return 'ok';
  if (completedCount === 2) return 'thin';
  return 'none';
}

// episodes: output of render.mjs buildEpisodes (newest-first, `live` flagged).
// today: Date.
export function brandCadence(episodes, today) {
  const eps = (episodes || []).filter(e => e && e.start);
  const completed = eps.filter(e => !e.live && e.end);
  // Oldest-first for gap maths.
  const chron = completed.slice().sort((a, b) => dayMs(a.start) - dayMs(b.start));

  // Gap = days from one sale ENDING to the next one STARTING (the stretch a
  // shopper would actually be waiting). Negative/zero gaps would mean
  // overlapping cycles — a data error rather than a rhythm, so drop them.
  const gapsDays = [];
  for (let i = 1; i < chron.length; i++) {
    const gap = Math.round((dayMs(chron[i].start) - dayMs(chron[i - 1].end)) / DAY_MS);
    if (gap > 0) gapsDays.push(gap);
  }

  const todayMs = today instanceof Date
    ? Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
    : dayMs(today);

  // Newest completed episode (chron is oldest-first).
  const lastCompleted = chron.length ? chron[chron.length - 1] : null;
  const daysSinceLastEnd = lastCompleted
    ? Math.max(0, Math.round((todayMs - dayMs(lastCompleted.end)) / DAY_MS))
    : null;

  const starts = eps.map(e => dayMs(e.start));
  const spanDays = starts.length
    ? Math.round((Math.max(...starts) - Math.min(...starts)) / DAY_MS)
    : 0;

  // Distinct calendar months a sale has STARTED in — the honest version of
  // seasonality, with no claim about what happens next.
  const monthsSeen = [...new Set(eps.map(e => Number(String(e.start).split('-')[1])))]
    .filter(Number.isFinite).sort((a, b) => a - b);

  return {
    onRecord: eps.length,
    completedCount: completed.length,
    gapsDays,
    medianGapDays: median(gapsDays),
    daysSinceLastEnd,
    lastCompleted,
    monthsSeen,
    spanDays,
    confidence: cadenceConfidence(completed.length),
  };
}

// Weeks, rounded, for copy. Below ~10 days weeks read badly, so keep days.
function humanInterval(days) {
  if (days == null) return null;
  if (days < 14) return `${days} day${days === 1 ? '' : 's'}`;
  const weeks = Math.round(days / 7);
  return `${weeks} week${weeks === 1 ? '' : 's'}`;
}

// The headline cadence sentence. Returns null when there's no honest claim to
// make — the caller then falls back to the UK-calendar line.
//
// Deliberately makes no forward-looking statement. Even at 'ok' confidence the
// strongest form is "has gone on sale about every N weeks", which is a summary
// of the record.
export function cadenceSentence(brandName, cadence) {
  if (!cadence || cadence.confidence === 'none') return null;

  const parts = [];
  if (cadence.confidence === 'ok') {
    const iv = humanInterval(cadence.medianGapDays);
    parts.push(iv
      ? `Tide has recorded ${cadence.onRecord} ${brandName} sales, typically about ${iv} apart.`
      : `Tide has recorded ${cadence.onRecord} ${brandName} sales.`);
  } else {
    // 'thin' — exactly two COMPLETED episodes, so exactly one measured
    // interval. Attribute it to those two rather than to every sale on record:
    // a brand with 2 completed + 1 live has 3 sales but only one gap, and
    // "3 sales, about 24 weeks apart" would claim more than we measured.
    const iv = humanInterval(cadence.gapsDays[0]);
    const total = `Tide has recorded ${cadence.onRecord} ${brandName} sale${cadence.onRecord === 1 ? '' : 's'}`;
    if (!iv) {
      parts.push(`${total}.`);
    } else if (cadence.onRecord === cadence.completedCount) {
      // Every sale on record is completed, so the one interval spans them all.
      parts.push(`${total}, about ${iv} apart.`);
    } else {
      // There's a live (or otherwise uncounted) episode too — attribute the
      // interval to the two it was actually measured from.
      parts.push(`${total}. The last two completed ones started about ${iv} apart.`);
    }
  }

  const last = cadence.lastCompleted;
  if (last && cadence.daysSinceLastEnd != null) {
    const depth = last.pct != null ? `, up to ${last.pct}% off` : '';
    const when = cadence.daysSinceLastEnd === 0
      ? 'ended today'
      : `ended ${cadence.daysSinceLastEnd} day${cadence.daysSinceLastEnd === 1 ? '' : 's'} ago`;
    parts.push(`The last one ran ${last.lengthDays} day${last.lengthDays === 1 ? '' : 's'}${depth}, and ${when}.`);
  }
  return parts.join(' ');
}

// Fuller answer for the "How often does {brand} go on sale?" FAQ. Falls back to
// the plain episode-count line when cadence can't be characterised, so the FAQ
// always says something true.
export function cadenceFaqAnswer(brandName, cadence, stats, fmtMonth) {
  const base = `Tide has tracked ${stats.onRecord} ${brandName} sale${stats.onRecord === 1 ? '' : 's'} since ${fmtMonth(stats.oldestStart)}`;
  const tail = `${stats.avgLength != null ? `, typically lasting about ${stats.avgLength} days` : ''}${stats.deepest != null ? `, with discounts up to ${stats.deepest}% off` : ''}.`;
  if (!cadence || cadence.confidence === 'none') return base + tail;

  const iv = humanInterval(cadence.medianGapDays ?? cadence.gapsDays[0]);
  if (!iv) return base + tail;
  const gapPhrase = cadence.confidence === 'ok'
    ? `, starting a new sale roughly every ${iv}`
    : `, with about ${iv} between the two`;
  return base + gapPhrase + tail;
}
