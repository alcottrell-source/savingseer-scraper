# Why nobody uses Tide, and what would actually change that

Date: 2026-08-01. Written after reading the code, replaying the production
pipeline logs, and simulating the score against the real presence matrix.

Supersedes nothing — `GROWTH-PLAN.md` and `TIDE_ACQUISITION_AUDIT.md` are both
still correct about what they measured. They just measured the wrong layer.
Both assumed the problem was that people can't *find* Tide. The evidence says
the product in production is not the product in this repo, and underneath that,
the thing Tide measures is not a thing anyone needs measured.

---

## 0. The number

From the production scorer log, 1 Aug 2026 and 15 Jul 2026, identical:

```
✓ 184 personal scores written for 4 user(s)
```

**Four users, flat for at least three weeks.** Not a traffic problem at the
margin — a standing start. Everything below is written against that fact.

---

## Part 1 — Three switches were never flipped

The repo is months ahead of production. Three shipped features have never run
once in the live environment, and all three are the *headline* items of the
previous two planning documents.

### 1.1 Centre Intelligence has produced zero narratives since mid-July

Production log, today:

```
ANTHROPIC_API_KEY:
ANTHROPIC_API_KEY not set — skipping narrative generation
```

And on 15 July, before the migration:

```
Narratives: 0 written, 0 skipped, 0 failed (daily quota hit — non-fatal)
Quota exceeded ... limit: 0, model: gemini-2.0-flash-lite
```

The Gemini free tier died, the migration to Claude Haiku shipped, **the key was
never added to the repo secrets.** So the feature has been dead continuously
across both regimes. Every centre has been serving the fallback template
narrative for a month. `CLAUDE.md` documents the `::warning::` annotation added
so "a total outage can't hide behind a green tick again" — the annotation works,
the outage is still running.

**Fix:** add `ANTHROPIC_API_KEY` to repo secrets. Minutes.

### 1.2 Every SEO page is frozen at the last git push

```
##[warning]VERCEL_DEPLOY_HOOK_URL secret not set — static SEO pages stay
frozen at the last git push.
```

This was named the **single biggest finding** of the July acquisition audit
("the machine is switched off between git pushes"). The code to fix it shipped
in commit `467427f` (Row 1). The secret was never created, so the step has
soft-skipped every day since. Several hundred pages titled "{centre} sales
today" currently serve whatever was true on the day of the last deploy.

**Fix:** create a Deploy Hook in Vercel (Settings → Git → Deploy Hooks, branch
`main`), add it as `VERCEL_DEPLOY_HOOK_URL`. Minutes.

### 1.3 The July centre audit was never applied to the database

`supabase/migrations/20260709_centre_audit.sql` deactivates six centres and
rebuilds eleven presence lists. `score.js` and `seo/generate.mjs` both filter on
`active = true`. Today's scorer output:

```
⭐ Queensgate: High Tide (72.7) | 8/11 brands
⭐ Touchwood: High Tide (47.6) | 10/21 brands
...
Writing scores... (48 fresh, 0 carried forward)
```

Queensgate and Touchwood are two of the six the migration deactivates. They are
still active. **The migration never ran.** Consequences:

- **48 centres are scored; the app knows 24.** `seo/generate.mjs` emits pages
  for every active centre with a score, so roughly half your search surface
  funnels visitors into an app that cannot display the centre they searched for.
  That is a broken acquisition funnel at exactly the conversion point.
- **The presence rebuild never happened**, so the app's hardcoded `PRESENCE`
  matrix and the DB's `centre_brands` disagree badly. Highcross: app 14 tracked
  brands, DB 41. Meadowhall: app 18, DB 46. Braehead: app 11, DB 9. The hero
  count comes from the server row and the brand grid below it comes from the
  client matrix, so the page contradicts itself.
- **Junk pages exist.** Today's log scores `The Walks: 0/1 brands` and
  `The Centre: 2/3 brands`. Those are indexable "sales today" pages built on
  one and three shops.

**Fix:** apply the migration. Then decide the centre set once and make the app,
the DB, and the generator agree — see §4.1.

---

Flipping these three switches is roughly a day of work and it is unambiguously
worth doing. It will not make Tide massively successful. It gets the machine
that was designed to run, running. The rest of this document is about why the
machine, running perfectly, still would not have worked.

---

## Part 2 — The centre is not a real unit of measurement

This is the structural finding, and it is provable from the code.

### 2.1 Sale state is national, per brand

`score.js:502-518` resolves "is this brand on sale" from `brandSaleMap`, keyed
by `brand_id` alone. There is no centre dimension. `seo/brand-index.mjs:7` says
it outright in a comment:

> Sale cycles are brand-level (national) in the DB, so every centre carrying a
> brand fetched identical cycle rows — first occurrence wins, no merging needed.

So a centre's Tide Score is one national signal (~65–90 brand facts) divided
through a brand-mix mask. The centre dimension carries **no independent
information**. It cannot: nobody verifies whether Zara-at-Bluewater is on sale
separately from Zara-at-Lakeside.

### 2.2 The variation you see between centres is noise, not signal

Simulating against the real `PRESENCE` matrix — drawing sale states from a
single national probability, so that by construction **there is no true
difference between centres** — still produces:

| National sale rate | SD across centres | Avg max−min spread |
|---|---|---|
| 20% | 6.0 pts | 25.5 pts |
| 40% | 7.5 pts | 32.6 pts |
| 60% | 7.5 pts | 32.9 pts |

Median pairwise correlation between centre time-series: **0.88**.

A 30-point spread between the "best" and "worst" centre, generated entirely by
sampling noise from small denominators. When Tide tells a user that Bluewater
(47 brands) is better than Braehead (11 brands) today, that is, on the evidence,
mostly an artefact of counting 11 things instead of 47.

### 2.3 The state machine is finer than the data it reads

One brand flipping moves a centre's score by 100/N points:

| | 1 brand flip | vs `TRAJECTORY_FLIP_BAND` (4.0) |
|---|---|---|
| Westfield London (56) | 1.8 | under |
| Bluewater (47) | 2.1 | under |
| Metrocentre (24) | 4.2 | **over** |
| Meadowhall (18) | 5.6 | **over** |
| Highcross (14) | 7.1 | **over** |
| Braehead (11) | 9.1 | **over** |

**14 of 24 centres have a data quantum larger than the band the trajectory
logic uses to decide RISING vs FALLING**, and larger than `CREST_DROP_BAND`
(4.0) which D19 uses to release a stale Peak. At those centres, a single admin
verification is not a signal — it is a state change.

This reframes a lot of recent engineering. D18 ("47 of 48 centres read Go now
with a FALLING trajectory") and D19 (crest-distance release) were both built to
stop the verdict misbehaving. They were not logic bugs. They were the machine
faithfully tracking noise, and each fix added a finer rule below the resolution
of the input.

### 2.4 And today, every centre says the same thing

From today's production log, 47 of 48 centres:

```
⭐ WestQuay: High Tide (57.1) | RISING
⭐ Bluewater: ... High Tide | RISING
⭐ Braehead: High Tide (44.4) | RISING
... (47 of 48 High Tide, all RISING)
⬛ The Walks: Low (0) | 0/1 brands
```

It is August, so the summer sales are on everywhere. Which is the point: the
product's entire output today is **"GO NOW", identically, for every centre in
the country.** A user comparing two centres learns nothing. A user receiving a
peak alert learns something they could see from any high street window, and
that every retailer on their mailing list has already emailed them about.

The "which centre" question has no answer in this data. The "when" question has
one national answer, delivered 24 (or 48) times.

---

## Part 3 — The demand problem

Even measured perfectly, the question Tide answers is one people rarely ask.

- **Frequency.** People visit a shopping centre something like 6–12 times a
  year, and the decision is driven by having a free Saturday, not by sale
  density. A product consulted per-trip cannot build a weekly habit. The peak
  alert for a given centre fires perhaps 2–3 times a year. That is not a
  retention loop; it is a postcard.
- **The trigger the audit itself identified** — "I'm about to buy this, should
  I wait?" — is a *brand and product* question, fires constantly, and is
  overwhelmingly asked online, not while deciding which mall to drive to.
- **25 of 90 tracked brands are present at no centre at all** (Barbour,
  Patagonia, UGG, Boden, Joules, Mountain Warehouse, Radley, French Connection,
  Jigsaw, LK Bennett, Seasalt, Arket…). The admin verifies them weekly. Because
  `buildBrandIndex` derives from centres that passed the centre gate
  (`generate.mjs:279`), those brands get **no centre page and no brand page**.
  A quarter of the verification labour currently produces nothing at all —
  and several of those names carry more UK search volume than any mall does.

That last point is the whole thesis in miniature. The brand layer is the asset.
The centre layer is a lossy projection of it that is throwing away a quarter of
the input.

---

## Part 4 — The reframe: Tide is a brand-timing product

`DECISIONS.md` D12 already states the moat correctly:

> Moat target = **consumer timing edge**. The proprietary value is knowing
> WHEN: per-brand/per-centre sale-cycle rhythms.

Drop the "per-centre" and this is right, and valuable. `brand_sale_cycles` is a
human-verified longitudinal record of when ~90 UK retailers discount, how deep,
and for how long. That genuinely does not exist anywhere else in a clean form.
It is being surfaced as a mall score.

**The product question changes from "which centre should I visit, and when?" to
"should I buy this now, or wait?"**

| | Today | Reframed |
|---|---|---|
| Unit | 24–48 centres | ~90 brands, national |
| Core answer | Tide Score % + verdict | Buy now / wait — with the reason |
| Evidence shown | % of shops on sale | this brand's last N sales: start, length, depth |
| Alert trigger | your centre peaked (2–3×/yr) | a brand you follow started/deepened (weekly in season) |
| SEO target | "{centre} sales today" | "when does {brand} go on sale" |
| Verification value | 65 of 90 brands count | all 90 count |
| Role of centres | the product | a filter: "and it's in these malls near you" |

The centre layer does not get deleted — it becomes the differentiator against
purely-online deal sites ("Zara's sale is on, and your nearest store carrying it
is Bluewater"). It stops being the unit of measurement, which is the thing it
was never able to support.

Note how little needs building. The cycle data exists. The alert delivery
exists. The brand pages half-exist. The brand sheet in the app already shows
episode history, average length and deepest discount — the reframed product is
largely a matter of **promoting what is currently a bottom sheet to being the
front door**, and demoting the centre score to a filter.

---

## Part 5 — Sequenced plan

### Tier 0 — turn the machine on (≈1 day, do this first regardless)

1. Set `ANTHROPIC_API_KEY` → narratives resume.
2. Set `VERCEL_DEPLOY_HOOK_URL` → the whole SEO surface stops being stale.
3. Apply `20260709_centre_audit.sql` → 48 centres becomes 24.
4. Reconcile the centre set in one place. The app's `PRESENCE` matrix and the
   DB's `centre_brands` must agree; today they disagree by up to 3×. Pick the
   DB as source of truth and generate the matrix from it at build time, so this
   cannot silently drift again.
5. Add a floor: no centre page for a centre with fewer than ~10 tracked brands.
   `The Walks: 0/1 brands` should not be an indexable page.

**Kill criterion:** this is maintenance, not growth. If it does not move
Search Console impressions within 3–4 weeks, the SEO channel is not merely
stale, it is not ranking — and §5.2 matters more, not less.

### Tier 1 — ship the brand-first product (2–4 weeks)

6. **`/brand/<slug>` for all ~90 verified brands**, independent of centre
   presence. Source it from `brand_sale_cycles` directly, not from
   `generatedShaped`. This alone puts the 25 orphan brands on the map.
7. **Answer the actual question on that page.** Not a Tide Score — a verdict:
   on sale now (how deep, how many days in, how it compares to this brand's own
   typical depth), or not on sale (days since the last one ended, typical gap,
   the historical window the next one tends to fall in). Descriptive and
   evidence-backed, consistent with the no-prediction rule in PRD §4.4: showing
   "their last four sales started 12 Jan, 24 Jun, 8 Sep, 26 Dec" is a fact, not
   a forecast.
8. **Make brand-follow the primary onboarding**, ahead of centre-save. The
   wizard currently leads with gender and style clusters; lead with "pick the
   shops you buy from" — it is the one input that makes every downstream email
   useful, and it is the input the moat is built on.
9. **Demote the centre score** to a secondary "where" panel on the brand page
   and a filter in the app. Keep the machine; stop making it the headline.

**Kill criterion:** brand pages indexed and ranking within ~8 weeks. If
"when does {brand} go on sale" does not reach page 1–2 for a handful of the 90
by then, evergreen search is not going to carry this and Tier 2 becomes the
only remaining path.

### Tier 2 — the ceiling raiser (only after Tier 1 proves demand)

10. **The browser extension.** The audit already identified it and correctly
    deferred it. In the reframed product it stops being a side channel and
    becomes the main event: on any of ~90 retailer product pages, "this brand's
    sale usually starts in the next N weeks and runs ~X% off" — delivered at
    the exact moment the user is deciding whether to buy. That is the trigger,
    it is national, it needs no presence matrix, and it is the one surface
    where Tide's data is uniquely, obviously useful.
11. **Break the manual verification ceiling.** One person verifying ~90 brands
    weekly is the hard cap on the entire business. ADR-001 already defines an
    evidence-source interface for exactly this. Brand-level national state is
    far easier to automate than centre-level presence — one page per retailer,
    not 2,000 combinations.

---

## Part 6 — Honest ceiling

Being straight about the size of this: a UK sale-timing service over ~90
high-street brands is a real business but a modest one. The realistic good
outcome is a compounding evergreen search asset with an affiliate line and an
email list in the tens of thousands — not a venture-scale product. "Massively
successful" for Tide most plausibly means **owning the "when does X go on sale"
question in the UK**, which is winnable precisely because the data required to
answer it well is tedious to collect and Tide has already been collecting it
for months.

The centre-first framing caps it far below even that, for a reason no amount of
marketing fixes: it divides one national signal into 24 noisy copies and asks
users to care about the difference.

### What to verify next (needs credentials this session did not have)

- **Actual account count** vs the 4 with preferences — how many signed up and
  abandoned the wizard? That ratio decides whether onboarding or acquisition is
  the nearer problem.
- **`seo_alert_signups` row count** — the accountless list is the real audience
  number, and it is invisible from here.
- **Search Console**: impressions and average position for the existing
  `/centre/` pages. If impressions are near zero after months, the pages are not
  merely stale — the whole channel needs the brand-page reframe to have a chance.
- **`funnel_events`**: `centre_selected` vs `alert_optin` gives the on-site
  conversion rate that decides whether Tier 1's onboarding change is urgent.
