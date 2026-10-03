# Tide Retail Scraper

## Overview

The retail scraper detects active sales on major UK fashion & footwear retailers and writes candidate sales to the database for admin verification. It runs daily at **08:30 UTC**, ~90 minutes before the Tide scorer runs at 10:00 UTC.

## How It Works

1. **Detection**: Scraper hits each retailer's sale page and checks for sale indicators (page loads, HTML contains "Sale", "% off", etc.)
2. **Candidates**: If a sale is detected and no open cycle already exists for that brand, a new row is written to `brand_sale_cycles` with `source='scraper'`
3. **Admin Approval**: Admins review candidates in the admin console (`tidego.co/admin`) and confirm/dismiss them
4. **Scoring**: The next scorer run at 10:00 UTC picks up confirmed sales and calculates Tide scores

## Retailers Covered

Currently monitors: Next, M&S, Zara, H&M, John Lewis, Nike, Adidas, Primark, River Island (9 brands)

Add more by adding entries to the `DETECTORS` object in `scraper.js`.

## Important Limitations

### ❌ What It Can't Do

- **Centre-specific sales**: Retailers rarely publish per-location sale info. The scraper detects **national** sales only. Admins must verify which centres are actually participating.
- **Accurate discount %**: Percentages are estimates. Admins must confirm via the admin UI.
- **Sale end dates**: The scraper only detects starts. Admins must manually end sales when they close.
- **Specific products**: Doesn't identify which categories/items are on sale—just that *something* is.

### ⚠️ Maintenance Required

Retailers change their HTML structures frequently. If a detector breaks:

1. Check the error in the GitHub Actions log
2. Visit the retailer's sale page (e.g., `next.co.uk/shop/sale`)
3. Update the CSS selector or URL in `scraper.js`
4. Test locally with `node scraper.js --verbose`

## Running Locally

### Prerequisites

```bash
npm install
export SUPABASE_URL="your_supabase_url"
export SUPABASE_SERVICE_KEY="your_service_key"
```

### Commands

```bash
# Run with full logging
node scraper.js --verbose

# Dry run (logs only, no DB writes)
node scraper.js --dry-run --verbose

# Via npm
npm run scrape
```

### Example Output

```
📊 Tide Scraper started at 03/10/2026, 10:45:32
Checking 9 retailers for active sales...

✅ Next               – Sale detected (est. 25% off)
✅ Zara               – Sale detected (est. 40% off)
⊘  M&S                – No sale detected
⚠️  John Lewis        – Fetch error: timeout
❌ Nike               – Network error

📝 Processing 2 candidate(s)...

  ⊘  Next: open cycle already exists
  ✓  Zara: candidate written to DB

✨ Scraper complete — 1 candidate(s) written.
```

## How Admins Use It

### In the admin console:

1. **Candidates appear** in "Needs review" section under "Unverified" column
2. **Click "Confirm on sale"** to approve (or edit details first)
3. **Dismiss** if the brand isn't present at your tracked centres
4. Once confirmed, it appears in the public Tide app

### Notes for Admins

- **Trust the detection**: If the scraper says a sale is active, it almost certainly is
- **Verify the centre**: Scraper detects national sales. Check your local centres' websites to confirm presence before confirming
- **Discount %**: The estimate may be off. Update it if you know the actual %
- **No cycle yet?**: If a brand wasn't on sale before, the scraper creates the first cycle. If it was, the candidate is skipped (avoid duplicates)

## Troubleshooting

### Scraper keeps failing
- Check the GitHub Actions log
- Look for `❌` errors — usually fetch timeouts or HTML parsing issues
- Retailer's sale page may have changed URL or structure

### Candidates not appearing
- Check admin console — they may already be there
- Look for an open cycle in the Brands section (scraper skips duplicates)
- Run locally: `npm run scrape --verbose` to debug

### Detection seems wrong
1. Visit the retailer's sale page manually
2. If the site is down, scraper will fail too (network timeout)
3. If the site is up but scraper doesn't detect it, the HTML changed — update the detector

## Adding a New Retailer

1. Find the brand's ID in `index.html` (e.g., `B099` for Urban Outfitters)
2. Find their sale URL
3. Add an entry to `DETECTORS` in `scraper.js`:

```javascript
'Urban Outfitters': {
  id: 'B099',
  async detect() {
    try {
      const res = await fetchWithTimeout('https://www.urbanoutfitters.com/sale');
      if (!res.ok) return { detected: false };
      const html = await res.text();
      
      const hasSale = html.includes('Sale') || html.includes('% off');
      return { 
        detected: hasSale, 
        discountPct: hasSale ? 30 : null 
      };
    } catch (e) {
      return { detected: false, error: e.message };
    }
  }
},
```

4. Test: `npm run scrape -- --dry-run --verbose`
5. Commit and the new scraper will run on next schedule

## Testing

The GitHub Actions workflow has a `workflow_dispatch` trigger — you can manually run it from GitHub's UI:

1. Go to Actions → Daily Retail Scraper
2. Click "Run workflow"
3. Watch the logs in real-time

## Future Improvements

- [ ] Use Puppeteer for JavaScript-heavy retailers (ASOS, Uniqlo, etc.)
- [ ] Parse real discount % from product pages (not just estimates)
- [ ] Add retailer API integrations where available
- [ ] Detect sale end dates automatically
- [ ] Per-centre detection (unlikely without retailer cooperation)

## Code Location

- **Scraper**: `scraper.js` (main detector logic)
- **Workflow**: `.github/workflows/scrape.yml` (scheduling + CI)
- **Dependencies**: `package.json` (node-fetch, cheerio, @supabase/supabase-js)

---

**Questions?** Check the logs, open an issue, or ask in the team Slack.
