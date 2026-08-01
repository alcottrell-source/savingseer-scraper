// render.mjs
// Pure HTML rendering for the SEO pages. No DB access here — generate.mjs loads
// the data (server-side, where supabase-js is fine) and passes plain objects in.
// The email opt-in inside the page writes from the BROWSER, so it uses a raw
// fetch to PostgREST (the pgUpsert pattern), never supabase-js (which hangs in
// the browser — see index.html).

import { nextSaleWindowSentence, nextSaleWindowSentenceNational } from './next-sale-window.mjs';
import { peakPhrase } from './guides.mjs';
import { brandCadence, cadenceSentence, cadenceFaqAnswer } from './brand-cadence.mjs';

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Brands have no slug column (ids are 'Bxxx' codes), so we derive a stable,
// URL-safe slug from the name. Shared by generate.mjs for link building.
export function slugify(name) {
  return String(name).toLowerCase().trim()
    .replace(/&/g, ' and ').replace(/['’.]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// ── The admin-verified "is this brand on sale?" rule ────────────────────────
// Mirrors score.js:336 and index.html:2006 EXACTLY. Public reads admin-verified
// state only — NEVER the scraper's raw sale_status.
export function isOnSale(sale) {
  if (!sale) return false;
  if (sale.active_cycle_id) return true;
  if (sale.last_verified_date) return !!sale.last_verified_status;
  return false;
}

// ── Sale-episode history (descriptive only — no predictions) ────────────────
// Mirrors index.html's BRAND_CYCLES + detail-sheet aggregates so the SEO pages
// and the live app tell the same story. Pure: `today` is passed in.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayMs = (s) => new Date(s + 'T12:00:00Z').getTime();
export function fmtDate(s) { if (!s) return ''; const [y, m, d] = String(s).split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; }
export function fmtMonth(s) { if (!s) return ''; const [y, m] = String(s).split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; }

// Raw brand_sale_cycles rows -> sale episodes, newest-first. A row with no
// end_date is the live episode; its length runs to `today`.
export function buildEpisodes(rawCycles, today) {
  const todayStr = (today instanceof Date ? today : new Date(today)).toISOString().slice(0, 10);
  const todayMs = dayMs(todayStr);
  const eps = (rawCycles || []).map(row => {
    const live = !row.end_date;
    const endRef = live ? todayMs : dayMs(row.end_date);
    const lengthDays = Math.max(1, Math.round((endRef - dayMs(row.start_date)) / 86400000) + 1);
    return {
      start: row.start_date, end: row.end_date || null,
      pct: Number.isFinite(row.max_discount_pct) ? row.max_discount_pct : null,
      saleType: row.sale_type || 'percent_off', live, lengthDays,
    };
  });
  eps.sort((a, b) => (a.start < b.start ? 1 : a.start > b.start ? -1 : 0));
  return eps;
}

// Historical aggregates (all-time, like the detail sheet): avg length excludes
// the live episode; deepest/typical ignore null discounts.
export function episodeStats(episodes) {
  const onRecord = episodes.length;
  const completed = episodes.filter(e => !e.live);
  const avgLength = completed.length
    ? Math.round(completed.reduce((a, e) => a + e.lengthDays, 0) / completed.length) : null;
  const pcts = episodes.map(e => e.pct).filter(p => p != null);
  const deepest = pcts.length ? Math.max(...pcts) : null;
  return {
    onRecord, completedCount: completed.length, avgLength, deepest,
    liveEp: episodes.find(e => e.live) || null,
    lastCompleted: completed[0] || null,           // newest-first
    oldestStart: onRecord ? episodes[episodes.length - 1].start : null,
  };
}

function saleTypeLabel(t) { return t === 'percent_off' ? 'Sale on' : (t ? String(t).replace(/_/g, ' ') : 'Sale on'); }

// Sale-history section — descriptive past episodes (no predictions). Shared by
// the brand×centre page and the national /brand/ page so both tell one story.
export function brandHistorySection(brandName, episodes, stats) {
  if (!stats.onRecord) return '';
  const SHOWN = 8;
  const histRows = episodes.slice(0, SHOWN).map(e => {
    const period = e.live
      ? `${escapeHtml(fmtDate(e.start))} – <span class="tag">live now</span>`
      : `${escapeHtml(fmtDate(e.start))} – ${escapeHtml(fmtDate(e.end))}`;
    const disc = e.pct != null ? `Up to ${e.pct}% off` : escapeHtml(saleTypeLabel(e.saleType));
    return `<tr><td>${period}</td><td>${disc}</td><td>${e.lengthDays} day${e.lengthDays === 1 ? '' : 's'}</td></tr>`;
  }).join('');
  const moreNote = stats.onRecord > SHOWN
    ? `<p class="muted">Showing the ${SHOWN} most recent. ${stats.onRecord - SHOWN} earlier sale${stats.onRecord - SHOWN === 1 ? '' : 's'} also on record.</p>` : '';
  const histIntro = `Tide has tracked <strong>${stats.onRecord}</strong> ${escapeHtml(brandName)} sale${stats.onRecord === 1 ? '' : 's'} since ${escapeHtml(fmtMonth(stats.oldestStart))}.${stats.avgLength != null ? ` They've typically run for about ${stats.avgLength} days.` : ''}${stats.deepest != null ? ` The deepest discount we've recorded was up to ${stats.deepest}% off.` : ''}`;
  return `
<h2>${escapeHtml(brandName)} sale history</h2>
<p>${histIntro}</p>
<table><thead><tr><th>Sale period</th><th>Discount</th><th>Length</th></tr></thead><tbody>${histRows}</tbody></table>
${moreNote}
<p class="muted">Based on Tide's tracked, admin-verified sale episodes — descriptive history only, not a forecast of future sales.</p>`;
}

// Short centre-context phrase for the supporting line on a brand page.
export function centreContext(verdict) {
  switch (verdict) {
    case 'Peak':    return 'lots of shops on sale across the centre';
    case 'Rising':  return 'sale activity building across the centre';
    case 'Easing':
    case 'Falling': return 'sales easing off across the centre';
    default:        return 'few shops on sale across the centre right now';
  }
}

// The brand-specific headline answer — this is what the searcher actually asked.
export function brandAnswer(onSale, cycle, brandName, centreName) {
  if (onSale) {
    const pct = cycle && cycle.maxDiscountPct ? `, up to ${cycle.maxDiscountPct}% off` : '';
    return {
      tone: 'go',
      headline: `Yes — ${brandName} is on sale at ${centreName} now${pct}.`,
      sub: cycle && cycle.startDate ? `Sale tracked and admin-verified by Tide, started ${cycle.startDate}.` : 'Sale tracked and admin-verified by Tide.',
    };
  }
  return {
    tone: 'wait',
    headline: `Not right now — ${brandName} isn't on sale at ${centreName} today.`,
    sub: `Set an alert below and we'll email you the moment a ${brandName} sale starts.`,
  };
}

// Shopper-facing "go now vs wait" copy from the centre's live verdict/trajectory.
export function verdictCopy(verdict, trajectory) {
  switch (verdict) {
    case 'Peak':   return { tone: 'go',   headline: 'Go now.', line: 'Lots of shops on sale across the centre right now.' };
    case 'Rising': return { tone: 'wait', headline: 'Building — not at its peak yet.', line: "Sale activity is climbing. Get an alert below and we'll tell you when it peaks." };
    case 'Easing':
    case 'Falling':return { tone: 'soft', headline: 'Just past its best.', line: 'Still worth a look, but the choice is starting to thin out.' };
    default:       return { tone: 'wait', headline: 'Quiet right now.', line: 'Not much on. Better to wait for the next sale window below.' };
  }
}

const HEAD = (title, desc, canonical, ogImage) => `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(desc)}">
<link rel="canonical" href="${escapeHtml(canonical)}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(desc)}">
<meta property="og:type" content="website">
<meta property="og:url" content="${escapeHtml(canonical)}">
<meta property="og:site_name" content="Tide">
${ogImage ? `<meta property="og:image" content="${escapeHtml(ogImage)}">` : ''}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(desc)}">
${ogImage ? `<meta name="twitter:image" content="${escapeHtml(ogImage)}">` : ''}
<style>
:root{--bg:#0b1410;--card:#11201a;--ink:#f5f1eb;--muted:#9fb3a8;--neon:#5EFFB0;--line:rgba(245,241,235,.12)}
*{box-sizing:border-box}body{margin:0;font:16px/1.55 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;background:var(--bg);color:var(--ink)}
.wrap{max-width:760px;margin:0 auto;padding:28px 20px 64px}
a{color:var(--neon)}h1{font-size:1.9rem;line-height:1.2;margin:.2em 0 .4em}h2{font-size:1.2rem;margin:1.8em 0 .6em}
.crumbs{font-size:.85rem;color:var(--muted);margin-bottom:14px}.crumbs a{color:var(--muted)}
.answer{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px 22px;margin:6px 0 22px}
.score{display:flex;align-items:baseline;gap:10px;margin-bottom:8px}
.score b{font-size:2.2rem;color:var(--neon);line-height:1}.score span{color:var(--muted)}
.verdict{font-size:1.15rem;font-weight:600;margin:.3em 0}.verdict.go{color:var(--neon)}
.win{color:var(--muted);font-size:.95rem;margin-top:6px}
table{width:100%;border-collapse:collapse;margin:.4em 0}th,td{text-align:left;padding:9px 8px;border-bottom:1px solid var(--line);font-size:.95rem}
th{color:var(--muted);font-weight:600}.tag{display:inline-block;font-size:.78rem;padding:2px 8px;border-radius:999px;background:rgba(94,255,176,.14);color:var(--neon)}
.tag.off{background:rgba(245,241,235,.08);color:var(--muted)}
.optin{background:linear-gradient(180deg,#13241d,#0e1b16);border:1px solid var(--neon);border-radius:14px;padding:20px 22px;margin:24px 0}
.optin h2{margin-top:0}.optin form{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.optin input{flex:1;min-width:200px;padding:11px 12px;border-radius:10px;border:1px solid var(--line);background:#0b1410;color:var(--ink)}
.optin button{padding:11px 18px;border:0;border-radius:10px;background:var(--neon);color:#06231a;font-weight:700;cursor:pointer}
.optin .ok{color:var(--neon);margin-top:8px}.muted{color:var(--muted)}
ul.links{list-style:none;padding:0;display:flex;flex-wrap:wrap;gap:8px}ul.links li a{display:inline-block;padding:7px 12px;border:1px solid var(--line);border-radius:999px;text-decoration:none}
footer{margin-top:40px;color:var(--muted);font-size:.82rem;border-top:1px solid var(--line);padding-top:16px}
details{border-bottom:1px solid var(--line);padding:10px 0}summary{cursor:pointer;font-weight:600}
.post-list{list-style:none;padding:0;margin:8px 0}
.post-card{border:1px solid var(--line);border-radius:14px;padding:16px 18px;margin:12px 0;background:var(--card)}
.post-card a{font-size:1.15rem;font-weight:600;text-decoration:none;color:var(--ink)}.post-card a:hover{color:var(--neon)}
.post-card .post-date{display:block;color:var(--muted);font-size:.8rem;margin-bottom:4px}
.post-card .desc{color:var(--muted);margin-top:6px;font-size:.95rem}
.post-meta{color:var(--muted);font-size:.85rem;margin:.2em 0 1.4em;display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.post-hero{width:100%;border-radius:14px;margin:6px 0 20px;border:1px solid var(--line)}
.post-body{font-size:1.05rem}
.post-body p{margin:1em 0}.post-body h2{font-size:1.3rem;margin:1.6em 0 .5em}.post-body h3{font-size:1.1rem;margin:1.4em 0 .4em}
.post-body ul,.post-body ol{padding-left:1.3em;margin:1em 0}.post-body li{margin:.3em 0}
.post-body a{color:var(--neon)}
.post-body blockquote{border-left:3px solid var(--line);margin:1.2em 0;padding:2px 0 2px 16px;color:var(--muted)}
.post-body code{background:rgba(245,241,235,.08);padding:1px 5px;border-radius:6px;font-size:.92em}
.post-body pre{background:#0b1410;border:1px solid var(--line);border-radius:10px;padding:14px;overflow:auto}.post-body pre code{background:none;padding:0}
.post-body table{margin:1.2em 0}
.post-body hr{border:none;border-top:1px solid var(--line);margin:1.8em 0}
.cookie-banner{position:fixed;left:16px;right:16px;bottom:16px;margin:0 auto;max-width:460px;background:var(--card);color:var(--ink);border:1px solid var(--line);border-radius:14px;padding:16px 18px;display:none;flex-direction:column;gap:12px;z-index:950;box-shadow:0 10px 30px rgba(0,0,0,.45)}
.cookie-banner.is-open{display:flex}
.cookie-banner-text{font-size:13px;line-height:1.5;color:var(--muted)}
.cookie-banner-text strong{display:block;color:var(--ink);margin-bottom:4px}
.cookie-banner-text a{color:var(--neon)}
.cookie-banner-actions{display:flex;gap:10px;justify-content:flex-end}
.cookie-banner-actions button{font:inherit;font-size:14px;font-weight:700;border-radius:10px;padding:9px 16px;cursor:pointer;border:0}
.cookie-accept{background:var(--neon);color:#06231a}
.cookie-decline{background:transparent;color:var(--muted);border:1px solid var(--line)}
</style>
</head>
<body><div class="wrap">`;

// ── Analytics (consent-gated, PECR / UK GDPR opt-in) ────────────────────────
// GA4 + Microsoft Clarity. Neither loads (and no cookie / session recording
// happens) until the visitor clicks Accept. Consent is stored under the same
// origin-wide localStorage key as the main app (index.html), so a visitor who
// already chose on tidego.co is not re-prompted here. Clarity records sessions,
// so opt-in gating matters even more than for GA.
const SEO_GA_MEASUREMENT_ID = 'G-4P73L0ZE9X';
const SEO_CLARITY_PROJECT_ID = 'wo2ya32cp6';

function analyticsAndConsent() {
  return `
<div id="cookie-banner" class="cookie-banner" role="dialog" aria-live="polite" aria-label="Cookie consent">
  <div class="cookie-banner-text">
    <strong>We use cookies for analytics.</strong>
    We'd like to use Google Analytics and Microsoft Clarity to understand how this page is used. No analytics cookies are set unless you accept. See our <a href="/privacy">Privacy Policy</a>.
  </div>
  <div class="cookie-banner-actions">
    <button type="button" class="cookie-decline" onclick="tideDeclineCookies()">Decline</button>
    <button type="button" class="cookie-accept" onclick="tideAcceptCookies()">Accept</button>
  </div>
</div>
<script>
(function(){
  var GA_ID='${SEO_GA_MEASUREMENT_ID}', CLARITY_ID='${SEO_CLARITY_PROJECT_ID}', KEY='tide_cookie_consent';
  var gaDone=false, clarityDone=false;
  function gaOk(){ return /^G-[A-Z0-9]+$/.test(GA_ID) && GA_ID!=='G-XXXXXXXXXX'; }
  function clarityOk(){ return !!CLARITY_ID && CLARITY_ID!=='XXXXXXXX'; }
  function loadGA(){
    if(gaDone||!gaOk())return; gaDone=true;
    window.dataLayer=window.dataLayer||[];
    window.gtag=function(){window.dataLayer.push(arguments);};
    gtag('js',new Date()); gtag('config',GA_ID);
    var s=document.createElement('script'); s.async=true;
    s.src='https://www.googletagmanager.com/gtag/js?id='+encodeURIComponent(GA_ID);
    document.head.appendChild(s);
  }
  function loadClarity(){
    if(clarityDone||!clarityOk())return; clarityDone=true;
    (function(c,l,a,r,i,t,y){
      c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
      t=l.createElement(r);t.async=1;t.src='https://www.clarity.ms/tag/'+i;
      y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);
    })(window,document,'clarity','script',CLARITY_ID);
  }
  function loadAll(){ loadGA(); loadClarity(); }
  function getConsent(){ try{return localStorage.getItem(KEY);}catch(e){return null;} }
  function setConsent(v){ try{localStorage.setItem(KEY,v);}catch(e){} }
  function el(){ return document.getElementById('cookie-banner'); }
  function show(){ var e=el(); if(e)e.classList.add('is-open'); }
  function hide(){ var e=el(); if(e)e.classList.remove('is-open'); }
  window.tideAcceptCookies=function(){ setConsent('granted'); hide(); loadAll(); };
  window.tideDeclineCookies=function(){ setConsent('denied'); hide(); };
  window.tideCookieSettings=function(){ show(); };
  var c=getConsent();
  if(c==='granted'){ loadAll(); }
  else if(c!=='denied' && (gaOk()||clarityOk())){ show(); }
})();
</script>`;
}

const FOOT = (origin) => `
<footer>
Sale timing is shown for guidance, based on Tide's tracked, admin-verified sale data and the UK retail sale calendar. Always check in store.
<a href="${origin}/">Tide home</a> · <a href="${origin}/guides/uk-sale-calendar">UK sale calendar</a> · <a href="${origin}/blog">Blog</a> · <a href="${origin}/privacy">Privacy</a> · <a href="#" onclick="event.preventDefault();tideCookieSettings()">Cookie settings</a>
</footer>
</div>
${analyticsAndConsent()}
<script>
// Browser write: raw PostgREST fetch (the pgUpsert pattern). NOT supabase-js.
window.__tideOptIn = async function(form, ctx){
  const email = form.email.value.trim(); if(!email) return false;
  const status = form.querySelector('.ok'); status.textContent = 'Saving…';
  try{
    const r = await fetch(SUPABASE_URL + '/rest/v1/seo_alert_signups', {
      method:'POST',
      headers:{'apikey':SUPABASE_ANON_KEY,'Authorization':'Bearer '+SUPABASE_ANON_KEY,
               'Content-Type':'application/json','Prefer':'resolution=merge-duplicates'},
      body: JSON.stringify({ email, centre_slug: ctx.centre, brand_slug: ctx.brand || null, source_url: location.pathname })
    });
    status.textContent = r.ok ? "Done. We'll email you when "+ctx.label+" peaks." : 'Something went wrong, please try again.';
  }catch(e){ status.textContent = 'Something went wrong, please try again.'; }
  return false;
};
// First-party, cookieless visit counter (aggregate per-day counts only — see
// docs/architecture/funnel-events.md; consent-free like a server log). Also
// stores the session's source/landing under the app's sessionStorage key, so
// a click from this page into the app keeps its original attribution instead
// of reading 'internal'.
(function(){
  var src='direct', land='other';
  try{
    var p=location.pathname;
    if(p.indexOf('/centre/')===0)land='centre';
    else if(p.indexOf('/brand/')===0)land='brand';
    else if(p.indexOf('/guides/')===0)land='guide';
    else if(p.indexOf('/blog')===0)land='blog';
    var ref=document.referrer||'', h='';
    if(ref){ try{h=new URL(ref).hostname.toLowerCase();}catch(e){} }
    if(/[?&]ref=/.test(location.search))src='referral';
    else if(!h)src='direct';
    else if(h===location.hostname)src='internal';
    else if(/(^|\\.)((google|bing|duckduckgo|yahoo|ecosia|startpage)\\.[a-z.]+)$/.test(h))src='search';
    else if(/(^|\\.)(facebook\\.com|instagram\\.com|twitter\\.com|x\\.com|t\\.co|reddit\\.com|linkedin\\.com|pinterest\\.[a-z.]+|tiktok\\.com|youtube\\.com)$/.test(h))src='social';
    else if(/(^|\\.)(mail\\.google\\.com|outlook\\.(live|office)\\.com|mail\\.yahoo\\.com)$/.test(h))src='email';
    else src='other';
  }catch(e){}
  try{ if(!sessionStorage.getItem('tide_attr')) sessionStorage.setItem('tide_attr', JSON.stringify({source:src,landing:land})); }catch(e){}
  try{
    if(sessionStorage.getItem('tide_visit_sent'))return;
    sessionStorage.setItem('tide_visit_sent','1');
  }catch(e){}
  try{
    var payload=JSON.stringify({event:'visit',source:src,landing:land});
    if(navigator.sendBeacon)navigator.sendBeacon('/api/event',new Blob([payload],{type:'application/json'}));
    else fetch('/api/event',{method:'POST',headers:{'Content-Type':'application/json'},body:payload,keepalive:true}).catch(function(){});
  }catch(e){}
})();
</script>
</body></html>`;

// Signups are DELIVERED by notify-high-tide's pass 4 (centre rows fire the
// day the centre enters Peak; brand rows the day the brand's sale starts;
// ctx.centre 'blog' rows when any centre peaks) and every email carries a
// one-click /api/unsubscribe link — so this promise is kept, keep it honest.
// ctx.centre must never be null: centre_slug is NOT NULL, the insert 400s.
function optInBlock(label, ctx) {
  return `<div class="optin">
<h2>Alert me when ${escapeHtml(label)} hits peak</h2>
<p class="muted">One email when the Tide Score says it's the moment to go. No spam, unsubscribe anytime.</p>
<form onsubmit="return window.__tideOptIn(this, ${escapeHtml(JSON.stringify(ctx))})">
<input type="email" name="email" placeholder="you@email.com" required aria-label="Email address">
<button type="submit">Alert me</button>
<div class="ok" role="status"></div>
</form></div>`;
}

function configScript(supabase) {
  return `<script>const SUPABASE_URL=${JSON.stringify(supabase.url)};const SUPABASE_ANON_KEY=${JSON.stringify(supabase.anonKey)};</script>`;
}

// Context-preserving handoff into the SPA. The app deep-links via ?centre=
// (index.html reads it on load); a bare "/" link dropped the visitor on the
// generic picker and made them re-find their centre.
function appLink(origin, centreSlug, centreName) {
  return `<p class="muted"><a href="${origin}/?centre=${centreSlug}">Open ${escapeHtml(centreName)} live in the Tide app — score history, every shop, alerts →</a></p>`;
}

// ── Brand × centre page (the workhorse) ─────────────────────────────────────
export function renderBrandPage(d) {
  const { centre, brand, sale, cycle, hours, siblings, supabase, origin, today, brandHubSlug } = d;
  const onSale = isOnSale(sale);
  const ans = brandAnswer(onSale, cycle, brand.name, centre.name);
  const ctx = centreContext(centre.verdict);
  const episodes = buildEpisodes(brand.cyclesRaw, today);
  const stats = episodeStats(episodes);
  const title = `When does ${brand.name} go on sale at ${centre.name}? | Tide`;
  const histBit = stats.onRecord
    ? ` Tide has tracked ${stats.onRecord} ${brand.name} sale${stats.onRecord === 1 ? '' : 's'} since ${fmtMonth(stats.oldestStart)}${stats.deepest != null ? `, up to ${stats.deepest}% off` : ''}.`
    : '';
  // Centre-specific live data (today's Tide Score) differentiates this
  // description from the same brand's ~23 sibling pages at other centres,
  // which otherwise differ only by centre name — the near-duplication the
  // acquisition audit flagged as diluting the brand-head query.
  const scoreBit = centre.tideScore != null && Number.isFinite(+centre.tideScore) ? ` — Tide Score ${centre.tideScore}/100 at ${centre.name} today` : '';
  const desc = `Is ${brand.name} on sale at ${centre.name} right now? Live status${scoreBit}, past sale history, and the next likely UK sale window.${histBit}`.slice(0, 320);
  const canonical = `${origin}/centre/${centre.slug}/${brand.slug}`;
  const winSentence = nextSaleWindowSentence(today, centre.name);

  const saleRow = cycle
    ? `<tr><td>${escapeHtml(brand.name)}</td><td><span class="tag">On sale</span></td><td>${cycle.maxDiscountPct ? 'Up to ' + cycle.maxDiscountPct + '% off' : escapeHtml(cycle.saleType || 'Sale on')}</td><td>${escapeHtml(cycle.startDate || '')}</td></tr>`
    : onSale
      ? `<tr><td>${escapeHtml(brand.name)}</td><td><span class="tag">On sale</span></td><td>Sale confirmed</td><td>—</td></tr>`
      : `<tr><td>${escapeHtml(brand.name)}</td><td><span class="tag off">Not on sale</span></td><td>No verified sale right now</td><td>—</td></tr>`;

  const faq = [
    { q: `Is ${brand.name} on sale at ${centre.name} right now?`,
      a: onSale ? `Yes — ${brand.name} has a sale confirmed at ${centre.name}. ${cycle && cycle.maxDiscountPct ? 'Up to ' + cycle.maxDiscountPct + '% off.' : ''}`.trim()
                : `Not right now — there's no verified ${brand.name} sale at ${centre.name} today. Set an alert above and we'll email you when one starts.` },
    { q: `When is the next sale at ${centre.name}?`,
      a: winSentence || `Sales tend to follow the UK retail calendar — Boxing Day, summer, and Black Friday are the biggest windows.` },
    { q: `What time should I go to ${centre.name} to avoid crowds?`,
      a: `${centre.name} is generally quietest on weekday mornings shortly after opening${hours ? ' (' + escapeHtml(hours) + ')' : ''}.` },
  ];
  if (stats.onRecord) {
    faq.splice(1, 0, {
      q: `How often does ${brand.name} go on sale at ${centre.name}?`,
      a: `Tide has tracked ${stats.onRecord} ${brand.name} sale${stats.onRecord === 1 ? '' : 's'} since ${fmtMonth(stats.oldestStart)}${stats.avgLength != null ? `, typically lasting about ${stats.avgLength} days` : ''}${stats.deepest != null ? `, with discounts up to ${stats.deepest}% off` : ''}.`,
    });
  }
  const faqLd = {
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faq.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  };
  const breadcrumbLd = {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Tide', item: `${origin}/` },
      { '@type': 'ListItem', position: 2, name: centre.name, item: `${origin}/centre/${centre.slug}` },
      { '@type': 'ListItem', position: 3, name: brand.name, item: canonical },
    ],
  };

  const sibLinks = siblings.slice(0, 12)
    .map(s => `<li><a href="${origin}/centre/${centre.slug}/${s.slug}">${escapeHtml(s.name)}${s.onSale ? ' • on sale' : ''}</a></li>`).join('');

  // Last completed sale, surfaced on the answer card when the brand is off-sale —
  // the single most useful unique fact for a "not on sale today" page.
  const lastSaleLine = (!onSale && stats.lastCompleted)
    ? `<div class="muted" style="margin-top:8px">Last sale ended ${escapeHtml(fmtDate(stats.lastCompleted.end))}${stats.lastCompleted.pct != null ? `, up to ${stats.lastCompleted.pct}% off` : ''}.</div>`
    : '';

  const historySection = brandHistorySection(brand.name, episodes, stats);

  return HEAD(title, desc, canonical, `${origin}/api/og?centre=${centre.slug}`) + configScript(supabase) + `
<div class="crumbs"><a href="${origin}/">Tide</a> › <a href="${origin}/centre/${centre.slug}">${escapeHtml(centre.name)}</a> › ${escapeHtml(brand.name)}</div>
<h1>When does ${escapeHtml(brand.name)} go on sale at ${escapeHtml(centre.name)}?</h1>
<div class="answer">
  <div class="verdict ${ans.tone === 'go' ? 'go' : ''}">${escapeHtml(ans.headline)}</div>
  <div>${escapeHtml(ans.sub)}</div>
  ${lastSaleLine}
  <div class="score" style="margin-top:14px"><b>${escapeHtml(String(centre.tideScore))}</b><span>/100 — ${escapeHtml(centre.name)}'s Tide Score today, ${escapeHtml(ctx)}</span></div>
  ${winSentence ? `<div class="win">${escapeHtml(winSentence)}</div>` : ''}
</div>
${appLink(origin, centre.slug, centre.name)}

<h2>${escapeHtml(brand.name)} sales at ${escapeHtml(centre.name)}</h2>
<table><thead><tr><th>Brand</th><th>Status</th><th>Offer</th><th>Started</th></tr></thead><tbody>${saleRow}</tbody></table>
${brand.saleUrl ? `<p class="muted">Official ${escapeHtml(brand.name)} sale page: <a href="${escapeHtml(brand.saleUrl)}" rel="nofollow noopener" target="_blank">${escapeHtml(brand.name)}</a></p>` : ''}
${brandHubSlug ? `<p class="muted">Not near ${escapeHtml(centre.name)}? <a href="${origin}/brand/${brandHubSlug}">When does ${escapeHtml(brand.name)} go on sale? — the national guide →</a></p>` : ''}
${historySection}

${optInBlock(`${brand.name} at ${centre.name}`, { centre: centre.slug, brand: brand.slug, label: brand.name })}

${hours ? `<h2>Visiting ${escapeHtml(centre.name)}</h2><p>Opening hours: ${escapeHtml(hours)}.</p>` : ''}

<h2>Other shops at ${escapeHtml(centre.name)}</h2>
<ul class="links">${sibLinks}<li><a href="${origin}/centre/${centre.slug}">All of ${escapeHtml(centre.name)} →</a></li></ul>

<h2>FAQ</h2>
${faq.map(f => `<details><summary>${escapeHtml(f.q)}</summary><p>${escapeHtml(f.a)}</p></details>`).join('')}
<script type="application/ld+json">${JSON.stringify(faqLd)}</script>
<script type="application/ld+json">${JSON.stringify(breadcrumbLd)}</script>
` + FOOT(origin);
}

// ── National brand page (/brand/<slug>) ─────────────────────────────────────
// Targets the brand-only head query — "when does {brand} go on sale?" — which
// the centre-scoped pages can't own (up to 24 of them competed for it). This
// page is the canonical brand answer; child pages link up to it, it links down
// to every centre child, so the hierarchy resolves the cannibalisation.
export function renderBrandHub(d) {
  const { brand, supabase, origin, today } = d; // brand = a buildBrandIndex record with .slug
  const episodes = buildEpisodes(brand.cyclesRaw, today);
  const stats = episodeStats(episodes);
  const title = `When does ${brand.name} go on sale? | Tide`;
  const histBit = stats.onRecord
    ? ` Tide has tracked ${stats.onRecord} ${brand.name} sale${stats.onRecord === 1 ? '' : 's'} since ${fmtMonth(stats.oldestStart)}${stats.deepest != null ? `, up to ${stats.deepest}% off` : ''}.`
    : '';
  const desc = `Is ${brand.name} on sale right now? Live admin-verified UK status, every ${brand.name} sale on record, and the next likely sale window.${histBit}`.slice(0, 320);
  const canonical = `${origin}/brand/${brand.slug}`;
  // The page's own question is "when does {brand} go on sale?". Answer it from
  // THIS brand's record where the record supports it; the UK-calendar line is
  // the fallback only. Previously every brand page carried the same calendar
  // sentence, which answered the head query with boilerplate and made ~90
  // pages near-duplicates of each other.
  const cadence = brandCadence(episodes, today);
  const cadenceLine = cadenceSentence(brand.name, cadence);
  const winSentence = cadenceLine || nextSaleWindowSentenceNational(today);

  const pct = brand.cycle && brand.cycle.maxDiscountPct ? `, up to ${brand.cycle.maxDiscountPct}% off` : '';
  const ans = brand.onSale
    ? { tone: 'go', headline: `Yes — ${brand.name} is on sale now${pct}.`,
        sub: brand.cycle && brand.cycle.startDate ? `Sale tracked and admin-verified by Tide, started ${brand.cycle.startDate}.` : 'Sale tracked and admin-verified by Tide.' }
    : { tone: 'wait', headline: `Not right now — there's no verified ${brand.name} sale today.`,
        sub: `Set an alert below and we'll email you the moment the next ${brand.name} sale starts.` };
  const lastSaleLine = (!brand.onSale && stats.lastCompleted)
    ? `<div class="muted" style="margin-top:8px">Last sale ended ${escapeHtml(fmtDate(stats.lastCompleted.end))}${stats.lastCompleted.pct != null ? `, up to ${stats.lastCompleted.pct}% off` : ''}.</div>`
    : '';

  const linkedCentres = brand.centres.filter(c => c.hasChildPage);
  const centreLinks = linkedCentres
    .map(c => `<li><a href="${origin}/centre/${c.slug}/${c.childSlug}">${escapeHtml(c.name)}${brand.onSale ? ' • on sale' : ''}</a></li>`).join('');
  // A brand stocked at none of the tracked centres still gets a full page —
  // sale cycles are national. Say so plainly rather than dropping the section
  // and leaving the page looking truncated. (25 of the 90 tracked brands are
  // in this position; several are online-only or concession-only in the UK.)
  const centresSection = linkedCentres.length ? `
<h2>${escapeHtml(brand.name)} ${brand.onSale ? 'sale near you' : 'at your centre'}</h2>
<p class="muted">Tide tracks ${escapeHtml(brand.name)} at ${brand.centres.length} UK shopping centre${brand.centres.length === 1 ? '' : 's'}. See the live status where you shop:</p>
<ul class="links">${centreLinks}</ul>` : `
<h2>Where to shop the ${escapeHtml(brand.name)} sale</h2>
<p class="muted">Tide doesn't track a ${escapeHtml(brand.name)} store at any of the shopping centres it covers, so this page follows ${escapeHtml(brand.name)}'s national sale activity — ${escapeHtml(brand.name)} sales apply online and in their own stores.</p>`;

  const faq = [
    { q: `Is ${brand.name} on sale right now?`,
      a: brand.onSale
        ? `Yes — ${brand.name} has a sale confirmed today${brand.cycle && brand.cycle.maxDiscountPct ? `, up to ${brand.cycle.maxDiscountPct}% off` : ''}. ${brand.name} sales are national, so you'll find it at any centre that stocks them.`
        : `Not right now — there's no verified ${brand.name} sale today. Set an alert on this page and we'll email you when one starts.` },
    { q: `When is the next ${brand.name} sale?`,
      // Descriptive only — the record plus the calendar context, never a
      // predicted date (PRD §4.4).
      a: cadenceLine
        ? `${cadenceLine} ${nextSaleWindowSentenceNational(today) || ''}`.trim()
        : (winSentence || `Sales tend to follow the UK retail calendar — Boxing Day, summer, and Black Friday are the biggest windows.`) },
    { q: `Where can I shop the ${brand.name} sale?`,
      a: linkedCentres.length
        ? `Tide tracks ${brand.name} at ${brand.centres.length} UK shopping centres, including ${brand.centres.slice(0, 3).map(c => c.name).join(', ')}.`
        : `Check ${brand.name}'s own site, or track a centre on Tide to see live sale status.` },
  ];
  if (stats.onRecord) {
    faq.splice(1, 0, {
      q: `How often does ${brand.name} go on sale?`,
      a: cadenceFaqAnswer(brand.name, cadence, stats, fmtMonth),
    });
  }
  const faqLd = {
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faq.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  };
  const breadcrumbLd = {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Tide', item: `${origin}/` },
      { '@type': 'ListItem', position: 2, name: brand.name, item: canonical },
    ],
  };

  // This page is national, so its opt-in is too: NATIONAL_SLUG tells
  // notify-high-tide pass 4 to deliver on the brand's sale wherever it starts,
  // instead of gating on the brand being stocked at one particular centre.
  // (seo_alert_signups.centre_slug is NOT NULL with no FK, so a sentinel is
  // fine — 'blog' already works the same way for the national peak list.)
  // Without this, every signup from a brand stocked at no tracked centre — 25
  // of the 90 — would be silently discarded and never emailed.
  const optCentre = 'national';

  return HEAD(title, desc, canonical, `${origin}/og-default.png`) + configScript(supabase) + `
<div class="crumbs"><a href="${origin}/">Tide</a> › ${escapeHtml(brand.name)}</div>
<h1>When does ${escapeHtml(brand.name)} go on sale?</h1>
<div class="answer">
  <div class="verdict ${ans.tone === 'go' ? 'go' : ''}">${escapeHtml(ans.headline)}</div>
  <div>${escapeHtml(ans.sub)}</div>
  ${lastSaleLine}
  ${winSentence ? `<div class="win">${escapeHtml(winSentence)}</div>` : ''}
</div>
${brand.saleUrl ? `<p class="muted">Official ${escapeHtml(brand.name)} sale page: <a href="${escapeHtml(brand.saleUrl)}" rel="nofollow noopener" target="_blank">${escapeHtml(brand.name)}</a></p>` : ''}
${brandHistorySection(brand.name, episodes, stats)}

${optInBlock(`the next ${brand.name} sale`, { centre: optCentre, brand: brand.slug, label: brand.name })}
${centresSection}

<h2>FAQ</h2>
${faq.map(f => `<details><summary>${escapeHtml(f.q)}</summary><p>${escapeHtml(f.a)}</p></details>`).join('')}
<script type="application/ld+json">${JSON.stringify(faqLd)}</script>
<script type="application/ld+json">${JSON.stringify(breadcrumbLd)}</script>
` + FOOT(origin);
}

// ── Centre hub page ─────────────────────────────────────────────────────────
export function renderCentreHub(d) {
  const { centre, brands, hours, supabase, origin, today } = d;
  const title = `${centre.name} sales today — what's on sale | Tide`;
  const desc = `Live sale tracker for ${centre.name}: today's Tide Score, which shops are on sale right now, and the next likely sale window.`;
  const canonical = `${origin}/centre/${centre.slug}`;
  const v = verdictCopy(centre.verdict, centre.trajectory);
  const winSentence = nextSaleWindowSentence(today, centre.name);
  const onSaleBrands = brands.filter(b => b.onSale);

  const rows = brands.map(b => {
    const onRecord = (b.cyclesRaw || []).length;
    const recCell = onRecord ? `${onRecord} sale${onRecord === 1 ? '' : 's'}` : '<span class="muted">—</span>';
    // Brands with no page (off-sale, no history) stay in the roster for an honest
    // "X of Y tracked" count, but as plain text — never a link to a 404.
    const hasPage = b.hasPage != null ? b.hasPage : (b.onSale || onRecord > 0);
    const nameCell = hasPage
      ? `<a href="${origin}/centre/${centre.slug}/${b.slug}">${escapeHtml(b.name)}</a>`
      : escapeHtml(b.name);
    return `<tr><td>${nameCell}</td><td>${b.onSale ? '<span class="tag">On sale</span>' : '<span class="tag off">—</span>'}</td><td>${recCell}</td></tr>`;
  }).join('');

  return HEAD(title, desc, canonical, `${origin}/api/og?centre=${centre.slug}`) + configScript(supabase) + `
<div class="crumbs"><a href="${origin}/">Tide</a> › ${escapeHtml(centre.name)}</div>
<h1>${escapeHtml(centre.name)} sales today</h1>
<div class="answer">
  <div class="score"><b>${escapeHtml(String(centre.tideScore))}</b><span>/100 Tide Score · ${escapeHtml(String(onSaleBrands.length))} of ${escapeHtml(String(brands.length))} tracked shops on sale</span></div>
  <div class="verdict ${v.tone === 'go' ? 'go' : ''}">${escapeHtml(v.headline)}</div>
  <div>${escapeHtml(v.line)}</div>
  ${winSentence ? `<div class="win">${escapeHtml(winSentence)}</div>` : ''}
</div>
${appLink(origin, centre.slug, centre.name)}

${optInBlock(centre.name, { centre: centre.slug, brand: null, label: centre.name })}

<h2>Shops tracked at ${escapeHtml(centre.name)}</h2>
<table><thead><tr><th>Shop</th><th>Today</th><th>Sales on record</th></tr></thead><tbody>${rows}</tbody></table>
${hours ? `<p class="muted">Opening hours: ${escapeHtml(hours)}.</p>` : ''}
` + FOOT(origin);
}

// ── Seasonal guides (/guides/*) ─────────────────────────────────────────────
// Evergreen year-free URLs whose titles/dates recompute each build (see
// seo/guides.mjs). Copy rule: trend/plan language only — "go now" stays
// reserved for the app's PEAK badge.

const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
function fmtDateLong(d) { return `${d.getUTCDate()} ${MONTHS_FULL[d.getUTCMonth()]} ${d.getUTCFullYear()}`; }

function liveSnapshotLine(national) {
  if (!national || !Number.isFinite(national.avgPct)) return '';
  return `<div class="win">Right now, across the ${national.centreCount} UK shopping centres Tide tracks live, an average of ${Math.round(national.avgPct)}% of shops are on sale.</div>`;
}

function topCentresBlock(topCentres, origin) {
  if (!topCentres || !topCentres.length) return '';
  return `
<h2>Where the tide is highest today</h2>
<ul class="links">${topCentres.map(c => `<li><a href="${origin}/centre/${c.slug}">${escapeHtml(c.name)} — ${escapeHtml(String(c.tideScore))}/100</a></li>`).join('')}</ul>`;
}

export function renderGuidePage(d) {
  const { guide, occurrences, national, topCentres, supabase, origin } = d;
  const first = occurrences[0];
  const year = first.year;
  const title = `${guide.title(year)} | Tide`;
  const h1 = guide.h1(year);
  const desc = `${guide.h1(year)}: from ~${fmtDateLong(first.date)} — ${peakPhraseText(first.peak)}. What to expect and when to go, from Tide's live UK sale tracking.`.slice(0, 320);
  const canonical = `${origin}/guides/${guide.slug}`;

  const occRows = occurrences.length > 1
    ? `<table><thead><tr><th>Window</th><th>From (approx.)</th><th>How big</th></tr></thead><tbody>${occurrences.map(o =>
        `<tr><td>${escapeHtml(capFirst(o.label))}</td><td>~${escapeHtml(fmtDateLong(o.date))}</td><td>${escapeHtml(peakPhraseText(o.peak))}</td></tr>`).join('')}</tbody></table>`
    : '';

  const faq = [
    { q: `When do the ${h1.toLowerCase().startsWith('uk') ? h1.slice(3) : h1} start?`,
      a: `From around ${fmtDateLong(first.date)}, based on the UK retail sale calendar. Exact start days vary by retailer.` },
    ...guide.faqExtra(year),
  ];
  const faqLd = {
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faq.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  };
  const breadcrumbLd = {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Tide', item: `${origin}/` },
      { '@type': 'ListItem', position: 2, name: 'UK sale calendar', item: `${origin}/guides/uk-sale-calendar` },
      { '@type': 'ListItem', position: 3, name: h1, item: canonical },
    ],
  };

  return HEAD(title, desc, canonical, `${origin}/og-default.png`) + configScript(supabase) + `
<div class="crumbs"><a href="${origin}/">Tide</a> › <a href="${origin}/guides/uk-sale-calendar">UK sale calendar</a> › ${escapeHtml(h1)}</div>
<h1>${escapeHtml(h1)}</h1>
<div class="answer">
  <div class="verdict">From ~${escapeHtml(fmtDateLong(first.date))}</div>
  <div>${escapeHtml(capFirst(first.label))} — ${escapeHtml(peakPhraseText(first.peak))}, based on the UK retail sale calendar.</div>
  ${liveSnapshotLine(national)}
</div>
${guide.intro.map(p => `<p>${escapeHtml(p)}</p>`).join('\n')}
${occRows}
${topCentresBlock(topCentres, origin)}

${optInBlock('the tide', { centre: 'blog', brand: null, label: 'the tide' })}

<h2>FAQ</h2>
${faq.map(f => `<details><summary>${escapeHtml(f.q)}</summary><p>${escapeHtml(f.a)}</p></details>`).join('')}
<p class="muted">All the year's windows: <a href="${origin}/guides/uk-sale-calendar">the UK sale calendar →</a></p>
<script type="application/ld+json">${JSON.stringify(faqLd)}</script>
<script type="application/ld+json">${JSON.stringify(breadcrumbLd)}</script>
` + FOOT(origin);
}

export function renderGuideCalendar(d) {
  const { rows, national, topCentres, supabase, origin, today } = d;
  const year = today.getUTCFullYear();
  const title = `UK sale calendar ${year} — every major sale window and when it starts | Tide`;
  const desc = `When do the sales start in the UK? Every major sale window — Boxing Day, January, Easter, summer, Black Friday — with dates, how deep each one goes, and live tracking.`;
  const canonical = `${origin}/guides/uk-sale-calendar`;

  const tableRows = rows.map(r =>
    `<tr><td><a href="${origin}/guides/${r.guideSlug}">${escapeHtml(capFirst(r.label))}</a></td><td>~${escapeHtml(fmtDateLong(r.date))}</td><td>${escapeHtml(peakPhraseText(r.peak))}</td></tr>`).join('');

  const breadcrumbLd = {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Tide', item: `${origin}/` },
      { '@type': 'ListItem', position: 2, name: 'UK sale calendar', item: canonical },
    ],
  };

  return HEAD(title, desc, canonical, `${origin}/og-default.png`) + configScript(supabase) + `
<div class="crumbs"><a href="${origin}/">Tide</a> › UK sale calendar</div>
<h1>The UK sale calendar</h1>
<p>Every major UK sale window on one page, with its next start date and how deep it usually goes. Dates recompute daily from the UK retail sale calendar; the live numbers come from Tide's admin-verified sale tracking across UK shopping centres.</p>
<div class="answer">
  <div class="verdict">Next up: ${escapeHtml(capFirst(rows[0].label))}, from ~${escapeHtml(fmtDateLong(rows[0].date))}</div>
  ${liveSnapshotLine(national)}
</div>
<table><thead><tr><th>Sale window</th><th>Next starts (approx.)</th><th>How big</th></tr></thead><tbody>${tableRows}</tbody></table>
<p class="muted">Approximate anchors — exact start days vary by retailer and year. Each window links to its full guide.</p>
${topCentresBlock(topCentres, origin)}

${optInBlock('the tide', { centre: 'blog', brand: null, label: 'the tide' })}
<script type="application/ld+json">${JSON.stringify(breadcrumbLd)}</script>
` + FOOT(origin);
}

function capFirst(s) { return /^[a-z]/.test(s) ? s[0].toUpperCase() + s.slice(1) : s; }
const peakPhraseText = peakPhrase; // single source of truth in guides.mjs

// ── Blog ────────────────────────────────────────────────────────────────────
// Hand-written Markdown posts (seo/blog/*.md), loaded by blog.mjs and rendered
// here so the blog shares the SEO pages' HEAD/FOOT/styles/analytics. Descriptive,
// owned content that feeds organic search and internally links to /centre pages.

function postCard(p, origin) {
  return `<li class="post-card">
${p.date ? `<span class="post-date">${escapeHtml(fmtDate(p.date))}</span>` : ''}
<a href="${origin}/blog/${p.slug}">${escapeHtml(p.title)}</a>
${p.description ? `<div class="desc">${escapeHtml(p.description)}</div>` : ''}
</li>`;
}

export function renderBlogIndex(posts, { origin, supabase }) {
  const title = 'The Tide blog: UK shopping centre sales, explained';
  const desc = 'Guides to when UK shopping centres go on sale, how the Tide Score works, and how to time your trip, from the team tracking sales across the UK.';
  const canonical = `${origin}/blog`;
  const list = posts.length
    ? `<ul class="post-list">${posts.map(p => postCard(p, origin)).join('')}</ul>`
    : `<div class="answer"><div class="verdict">No posts yet.</div><div class="muted">We're just getting started. Check back soon for guides on UK sale timing.</div></div>`;

  const breadcrumbLd = {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Tide', item: `${origin}/` },
      { '@type': 'ListItem', position: 2, name: 'Blog', item: canonical },
    ],
  };

  return HEAD(title, desc, canonical, `${origin}/og-default.png`) + configScript(supabase) + `
<div class="crumbs"><a href="${origin}/">Tide</a> › Blog</div>
<h1>The Tide blog</h1>
<p class="muted">When UK shopping centres go on sale, what the Tide Score means, and how to catch the peak, not the start.</p>
${list}

${optInBlock('the tide', { centre: 'blog', brand: null, label: 'the tide' })}

<h2>Track a centre live</h2>
<p class="muted">Every guide here is backed by Tide's live, admin-verified sale tracker. <a href="${origin}/">See today's scores →</a></p>
<script type="application/ld+json">${JSON.stringify(breadcrumbLd)}</script>
` + FOOT(origin);
}

export function renderBlogPost(post, { origin, supabase, siblings = [] }) {
  const canonical = `${origin}/blog/${post.slug}`;
  const ogImage = post.hero ? `${origin}${post.hero}` : `${origin}/og-default.png`;
  const title = `${post.title} | Tide`;
  const desc = (post.description || post.title).slice(0, 320);

  const tagsHtml = (post.tags || []).map(t => `<span class="tag">${escapeHtml(t)}</span>`).join(' ');
  const metaBits = [];
  if (post.date) metaBits.push(escapeHtml(fmtDate(post.date)));
  const metaLine = `<div class="post-meta">${metaBits.join(' · ')}${tagsHtml ? ' ' + tagsHtml : ''}</div>`;

  const relatedBlock = post.relatedCentres.length ? `
<h2>From the Tide tracker</h2>
<p class="muted">See live sale data for the centre${post.relatedCentres.length === 1 ? '' : 's'} mentioned here:</p>
<ul class="links">${post.relatedCentres.map(c => `<li><a href="${origin}/centre/${c.slug}">${escapeHtml(c.name)} →</a></li>`).join('')}</ul>
${post.relatedCentres.map(c => appLink(origin, c.slug, c.name)).join('')}` : '';

  const moreBlock = siblings.length ? `
<h2>More from the blog</h2>
<ul class="post-list">${siblings.slice(0, 5).map(p => postCard(p, origin)).join('')}</ul>` : '';

  const blogPostingLd = {
    '@context': 'https://schema.org', '@type': 'BlogPosting',
    headline: post.title,
    description: post.description || '',
    ...(post.date ? { datePublished: post.date, dateModified: post.date } : {}),
    image: ogImage,
    author: { '@type': 'Organization', name: 'Tide' },
    publisher: { '@type': 'Organization', name: 'Tide', logo: { '@type': 'ImageObject', url: `${origin}/favicon.png` } },
    mainEntityOfPage: canonical,
  };
  const breadcrumbLd = {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Tide', item: `${origin}/` },
      { '@type': 'ListItem', position: 2, name: 'Blog', item: `${origin}/blog` },
      { '@type': 'ListItem', position: 3, name: post.title, item: canonical },
    ],
  };

  return HEAD(title, desc, canonical, ogImage) + configScript(supabase) + `
<div class="crumbs"><a href="${origin}/">Tide</a> › <a href="${origin}/blog">Blog</a> › ${escapeHtml(post.title)}</div>
<article>
<h1>${escapeHtml(post.title)}</h1>
${metaLine}
${post.hero ? `<img class="post-hero" src="${escapeHtml(post.hero)}" alt="${escapeHtml(post.title)}">` : ''}
<div class="post-body">${post.html}</div>
</article>
${relatedBlock}

${optInBlock('the tide', { centre: 'blog', brand: null, label: 'the tide' })}
${moreBlock}
<script type="application/ld+json">${JSON.stringify(blogPostingLd)}</script>
<script type="application/ld+json">${JSON.stringify(breadcrumbLd)}</script>
` + FOOT(origin);
}
