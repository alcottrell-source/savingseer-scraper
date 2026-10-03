#!/usr/bin/env node
/**
 * Tide Scraper — Detects active sales on major UK retailers
 *
 * Writes candidate sales to brand_sale_cycles with source='scraper' for admin approval.
 *
 * IMPORTANT:
 * - Detects NATIONAL sale activity (not per-centre)
 * - Discount % estimates; admins must verify per-centre presence
 * - Candidates require manual admin confirmation via admin.html
 * - Retailer site structures change frequently; selectors may break
 *
 * Usage: node scraper.js [--dry-run] [--verbose]
 */

import fetch from 'node-fetch';
import { createClient } from '@supabase/supabase-js';
import cheerio from 'cheerio';

const TODAY = new Date().toISOString().split('T')[0];
const verbose = process.argv.includes('--verbose');
const dryRun = process.argv.includes('--dry-run');

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.error('❌ Missing SUPABASE_URL or SUPABASE_SERVICE_KEY');
  process.exit(1);
}

const db = createClient(supabaseUrl, supabaseKey);

// Timeout wrapper for fetch
const fetchWithTimeout = (url, timeout = 8000) => {
  return Promise.race([
    fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    }),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('timeout')), timeout)
    )
  ]);
};

// Brand detectors: return {detected: boolean, discountPct: number|null}
const DETECTORS = {
  Next: {
    id: 'B001',
    async detect() {
      try {
        const res = await fetchWithTimeout('https://www.next.co.uk/shop/sale');
        if (!res.ok) return { detected: false };
        const html = await res.text();
        const $ = cheerio.load(html);

        // Check for sale indicators
        const hasSale =
          html.includes('Sale') && html.includes('off') ||
          $('[data-testid*="sale"]').length > 0 ||
          $('.sale-banner, [class*="sale"]').length > 0;

        return {
          detected: hasSale,
          discountPct: hasSale ? 25 : null
        };
      } catch (e) {
        return { detected: false, error: e.message };
      }
    }
  },

  'M&S': {
    id: 'B002',
    async detect() {
      try {
        const res = await fetchWithTimeout('https://www.marksandspencer.com/s/sale');
        if (!res.ok) return { detected: false };
        const html = await res.text();

        const hasSale = html.includes('sale') && (
          html.includes('Up to') ||
          html.includes('% off') ||
          html.includes('Save')
        );

        return {
          detected: hasSale,
          discountPct: hasSale ? 30 : null
        };
      } catch (e) {
        return { detected: false, error: e.message };
      }
    }
  },

  Zara: {
    id: 'B011',
    async detect() {
      try {
        const res = await fetchWithTimeout('https://www.zara.com/uk/en/sale-l7313.html');
        if (!res.ok) return { detected: false };
        const html = await res.text();
        const $ = cheerio.load(html);

        // Zara sale detection
        const hasSale = html.includes('sale') && $('a[href*="sale"]').length > 0;

        return {
          detected: hasSale,
          discountPct: hasSale ? 40 : null
        };
      } catch (e) {
        return { detected: false, error: e.message };
      }
    }
  },

  'H&M': {
    id: 'B012',
    async detect() {
      try {
        const res = await fetchWithTimeout('https://www2.hm.com/en_gb/sale.html');
        if (!res.ok) return { detected: false };
        const html = await res.text();

        const hasSale = html.includes('Sale') || html.includes('% off');

        return {
          detected: hasSale,
          discountPct: hasSale ? 35 : null
        };
      } catch (e) {
        return { detected: false, error: e.message };
      }
    }
  },

  'John Lewis': {
    id: 'B077',
    async detect() {
      try {
        const res = await fetchWithTimeout('https://www.johnlewis.com/sale');
        if (!res.ok) return { detected: false };
        const html = await res.text();

        const hasSale = html.includes('Sale') || html.includes('Save');

        return {
          detected: hasSale,
          discountPct: hasSale ? 30 : null
        };
      } catch (e) {
        return { detected: false, error: e.message };
      }
    }
  },

  Nike: {
    id: 'B051',
    async detect() {
      try {
        const res = await fetchWithTimeout('https://www.nike.com/gb/en/c/sale');
        if (!res.ok) return { detected: false };
        const html = await res.text();

        const hasSale = html.includes('Sale') || html.includes('saving');

        return {
          detected: hasSale,
          discountPct: hasSale ? 30 : null
        };
      } catch (e) {
        return { detected: false, error: e.message };
      }
    }
  },

  Adidas: {
    id: 'B052',
    async detect() {
      try {
        const res = await fetchWithTimeout('https://www.adidas.co.uk/en/sale');
        if (!res.ok) return { detected: false };
        const html = await res.text();

        const hasSale = html.includes('Sale') || html.includes('save');

        return {
          detected: hasSale,
          discountPct: hasSale ? 25 : null
        };
      } catch (e) {
        return { detected: false, error: e.message };
      }
    }
  },

  River Island: {
    id: 'B003',
    async detect() {
      try {
        const res = await fetchWithTimeout('https://www.riverisland.com/sale');
        if (!res.ok) return { detected: false };
        const html = await res.text();

        const hasSale = html.includes('Sale') || html.includes('% off');

        return {
          detected: hasSale,
          discountPct: hasSale ? 35 : null
        };
      } catch (e) {
        return { detected: false, error: e.message };
      }
    }
  },

  Primark: {
    id: 'B092',
    async detect() {
      try {
        const res = await fetchWithTimeout('https://www.primark.com/en/sale');
        if (!res.ok) return { detected: false };
        const html = await res.text();

        const hasSale = html.includes('Sale') || html.includes('Reduction');

        return {
          detected: hasSale,
          discountPct: hasSale ? 20 : null
        };
      } catch (e) {
        return { detected: false, error: e.message };
      }
    }
  },
};

async function runAllDetectors() {
  const results = [];
  const timestamp = new Date().toLocaleString('en-GB', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });

  console.log(`\n📊 Tide Scraper started at ${timestamp}`);
  console.log(`Checking ${Object.keys(DETECTORS).length} retailers for active sales...\n`);

  for (const [name, detector] of Object.entries(DETECTORS)) {
    if (verbose) console.log(`  Checking ${name}...`);

    try {
      const result = await detector.detect();

      if (result.detected) {
        results.push({
          brand_name: name,
          brand_id: detector.id,
          discount_pct: result.discountPct,
        });
        console.log(`✅ ${name.padEnd(18)} – Sale detected (est. ${result.discountPct}% off)`);
      } else if (result.error) {
        console.log(`⚠️  ${name.padEnd(18)} – Fetch error: ${result.error}`);
      } else {
        console.log(`⊘  ${name.padEnd(18)} – No sale detected`);
      }
    } catch (err) {
      console.error(`❌ ${name.padEnd(18)} – ${err.message}`);
    }

    // Polite delay between requests
    await new Promise(r => setTimeout(r, 400));
  }

  return results;
}

async function writeCandidates(candidates) {
  if (candidates.length === 0) {
    console.log('\nℹ️  No sales detected. Skipping database writes.\n');
    return 0;
  }

  console.log(`\n📝 Processing ${candidates.length} candidate(s)...\n`);

  let written = 0;
  for (const cand of candidates) {
    try {
      // Check if there's already an open cycle for this brand
      const { data: existingCycles, error: lookupErr } = await db
        .from('brand_sale_cycles')
        .select('id')
        .eq('brand_id', cand.brand_id)
        .is('end_date', null)
        .limit(1);

      if (lookupErr) throw lookupErr;

      if (existingCycles && existingCycles.length > 0) {
        console.log(`  ⊘  ${cand.brand_name}: open cycle already exists`);
        continue;
      }

      // No open cycle — insert a new candidate
      const { data, error } = await db.from('brand_sale_cycles').insert({
        brand_id: cand.brand_id,
        start_date: TODAY,
        max_discount_pct: cand.discount_pct,
        sale_type: 'percent_off',
        source: 'scraper',
        description: 'Scraped candidate — admin verification required',
        pct_changed_date: TODAY,
      }, { returning: 'minimal' });

      if (error) {
        console.error(`  ❌ ${cand.brand_name}: ${error.message}`);
      } else {
        console.log(`  ✓  ${cand.brand_name}: candidate written to DB`);
        written++;
      }
    } catch (err) {
      console.error(`  ❌ ${cand.brand_name}: ${err.message}`);
    }
  }

  console.log('');
  return written;
}

async function main() {
  try {
    const candidates = await runAllDetectors();

    if (dryRun) {
      console.log('🔍 DRY RUN — No database writes.');
      console.log(`Would have written ${candidates.length} candidate(s):\n`);
      candidates.forEach(c => {
        console.log(`  • ${c.brand_name} (${c.discount_pct}% off)`);
      });
      console.log('');
    } else {
      const written = await writeCandidates(candidates);
      console.log(`✨ Scraper complete — ${written} candidate(s) written.\n`);
    }
  } catch (err) {
    console.error('❌ Fatal error:', err.message);
    process.exit(1);
  }
}

main();
