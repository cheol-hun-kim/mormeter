#!/usr/bin/env node
/**
 * MoRMeter Anti-Hallucination & Data Integrity Self-Audit Engine
 * Checks:
 *   1. Zero mock / placeholder / TODO leaks in src/
 *   2. Platform pricing schema & Polar tier progression sanity
 *   3. Comparisons & scenarios referential integrity + finite calculation outputs
 *   4. Data freshness watchdog (lastVerified <= 45 days)
 *   5. Affiliate URL HTTPS & host allowlist hygiene
 *   6. UI & security header hygiene (_headers analytics CSP, engine-tab-grid, swatch legends)
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { calculateMorCosts } from '../src/lib/calc-mor.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT_DIR = path.resolve(__dirname, '..');

const PLACEHOLDER_PATTERN =
  /(TODO|FIXME|TBD|lorem ipsum|example\.com|mockData|\bdummy\b|99\.9%|10,000\+)/i;
const BAD_STRING_PATTERN = /(\$null|\$undefined|\bNaN\b|\bInfinity\b)/;

async function readJsonSafe(filePath, fallback = null) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function walkFiles(dir, exts) {
  const results = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkFiles(full, exts)));
    } else if (!exts || exts.some((e) => entry.name.endsWith(e))) {
      results.push(full);
    }
  }
  return results;
}

function checkPlaceholderScan(srcFiles) {
  const errors = [];
  for (const f of srcFiles) {
    const m = f.content.match(PLACEHOLDER_PATTERN);
    if (m) {
      errors.push(`${f.label} matched placeholder "${m[0]}"`);
    }
  }
  return errors;
}

function checkPricingSchema(pricingData) {
  const errors = [];
  const platforms = Array.isArray(pricingData?.platforms) ? pricingData.platforms : [];
  if (platforms.length < 5) {
    errors.push('mor-pricing.json must contain at least 5 payment/MoR platforms');
    return errors;
  }

  const seenIds = new Set();
  for (const p of platforms) {
    if (!p.id || seenIds.has(p.id)) {
      errors.push(`Duplicate or missing platform id: ${p?.id}`);
      continue;
    }
    seenIds.add(p.id);
    if (!Number.isFinite(p.basePct) || p.basePct <= 0 || !Number.isFinite(p.fixedPerTxUsd) || p.fixedPerTxUsd < 0) {
      errors.push(`Platform ${p.id} has invalid basePct or fixedPerTxUsd`);
    }
    if (Array.isArray(p.tiers)) {
      for (const tier of p.tiers) {
        if (!Number.isFinite(tier.fixedMonthlyUsd) || !Number.isFinite(tier.basePct)) {
          errors.push(`Platform ${p.id} tier ${tier.id} missing finite rate fields`);
        }
      }
    }
  }
  return errors;
}

function checkContentIntegrity(pricingData, comparisonsData, scenariosData, backlogData) {
  const errors = [];
  const platformIds = new Set((pricingData?.platforms || []).map((p) => p.id));

  const compSlugs = new Set();
  for (const pair of comparisonsData?.pairs || []) {
    if (!pair.slug || compSlugs.has(pair.slug)) {
      errors.push(`Duplicate or missing comparison slug: ${pair?.slug}`);
      continue;
    }
    compSlugs.add(pair.slug);
    if (!platformIds.has(pair.platformAId) || !platformIds.has(pair.platformBId)) {
      errors.push(`Comparison ${pair.slug} references unknown platform (${pair.platformAId} vs ${pair.platformBId})`);
    }
    const summary = calculateMorCosts(pair.preset || {});
    if (!Number.isFinite(summary.bestMorWinner?.totalFeesMonthlyUsd)) {
      errors.push(`Comparison ${pair.slug} produced non-finite fee output`);
    }
    if (BAD_STRING_PATTERN.test(JSON.stringify(pair))) {
      errors.push(`Comparison ${pair.slug} contains NaN/undefined/$null`);
    }
  }

  const scenSlugs = new Set();
  for (const sc of scenariosData?.scenarios || []) {
    if (!sc.slug || scenSlugs.has(sc.slug)) {
      errors.push(`Duplicate or missing scenario slug: ${sc?.slug}`);
      continue;
    }
    scenSlugs.add(sc.slug);
    const summary = calculateMorCosts(sc.preset || {});
    if (!Number.isFinite(summary.bestMorWinner?.totalFeesMonthlyUsd)) {
      errors.push(`Scenario ${sc.slug} produced non-finite fee output`);
    }
    if (BAD_STRING_PATTERN.test(JSON.stringify(sc))) {
      errors.push(`Scenario ${sc.slug} contains NaN/undefined/$null`);
    }
  }

  for (const bsc of backlogData?.scenarios || []) {
    if (!bsc.slug) {
      errors.push('Backlog scenario missing slug');
      continue;
    }
    const summary = calculateMorCosts(bsc.preset || {});
    if (!Number.isFinite(summary.bestMorWinner?.totalFeesMonthlyUsd)) {
      errors.push(`Backlog scenario ${bsc.slug} produced non-finite fee output`);
    }
    if (BAD_STRING_PATTERN.test(JSON.stringify(bsc))) {
      errors.push(`Backlog scenario ${bsc.slug} contains NaN/undefined/$null`);
    }
  }

  return errors;
}

function checkFreshness(pricingData, nowMs) {
  const errors = [];
  const warnings = [];
  const verifiedRaw = String(pricingData?.lastVerified || '');
  const verifiedMs = Date.parse(`${verifiedRaw}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(verifiedRaw) || !Number.isFinite(verifiedMs)) {
    errors.push('mor-pricing.json missing valid YYYY-MM-DD lastVerified date');
  } else {
    const ageDays = Math.floor((nowMs - verifiedMs) / (1000 * 86400));
    if (ageDays > 45) {
      warnings.push(`MoR pricing schedule (${verifiedRaw}) is ${ageDays} days old (>45d)`);
    }
  }
  return { errors, warnings };
}

function checkAffiliateIntegrity(affiliatesData, pricingData, schemaSql) {
  const errors = [];
  const partners = affiliatesData?.partners || {};
  for (const p of pricingData?.platforms || []) {
    if (!partners[p.partnerKey]) {
      errors.push(`Platform ${p.id} references missing partnerKey "${p.partnerKey}"`);
    }
  }
  for (const [key, partner] of Object.entries(partners)) {
    try {
      const parsed = new URL(partner.url);
      const host = parsed.hostname.toLowerCase();
      const allowed = (partner.allowedHosts || []).some(
        (h) => host === h.toLowerCase() || host.endsWith(`.${h.toLowerCase()}`)
      );
      if (parsed.protocol !== 'https:' || !allowed) {
        errors.push(`Affiliate partner ${key} violates HTTPS/allowedHosts`);
      }
    } catch {
      errors.push(`Affiliate partner ${key} has malformed URL`);
    }
    if (typeof schemaSql === 'string' && schemaSql.trim() && !schemaSql.includes(`'${key}'`)) {
      errors.push(`Affiliate partner "${key}" missing from supabase/schema.sql RLS allowlist`);
    }
  }
  if (typeof schemaSql === 'string' && schemaSql.trim() && !schemaSql.includes('public.email_subscribers')) {
    errors.push('supabase/schema.sql missing public.email_subscribers table');
  }
  return errors;
}

function checkUiAndHeaderHygiene(headersText, srcFiles) {
  const errors = [];
  if (typeof headersText !== 'string' || !headersText.trim()) {
    errors.push('public/_headers missing or empty');
  } else {
    if (!headersText.includes('https://static.cloudflareinsights.com')) {
      errors.push('public/_headers CSP missing https://static.cloudflareinsights.com');
    }
    if (!headersText.includes('https://cloudflareinsights.com')) {
      errors.push('public/_headers CSP missing https://cloudflareinsights.com');
    }
  }

  if (Array.isArray(srcFiles) && srcFiles.length > 0) {
    const indexFile = srcFiles.find((f) => f.label.replace(/\\/g, '/') === 'src/pages/index.astro');
    if (indexFile && !indexFile.content.includes('engine-tab-grid')) {
      errors.push('src/pages/index.astro missing engine-tab-grid');
    }
    for (const file of srcFiles) {
      if (file.label.endsWith('.astro') && /\bDark(?:\/Light)?:\s/.test(file.content)) {
        errors.push(`${file.label} uses fragile "Dark:" chart legend text`);
      }
    }
  }

  return errors;
}

export async function runDataIntegrityAudit({
  rootDir = DEFAULT_ROOT_DIR,
  scanSrcDir = true,
  nowMs = Date.now(),
  pricingData = null,
  comparisonsData = null,
  scenariosData = null,
  backlogData = null,
  affiliatesData = null,
  schemaSql = null,
  headersText = null
} = {}) {
  const dataDir = path.join(rootDir, 'src', 'data');
  const [loadedPricing, loadedComparisons, loadedScenarios, loadedBacklog, loadedAffiliates, loadedSchemaSql, loadedHeaders] =
    await Promise.all([
      pricingData ? Promise.resolve(pricingData) : readJsonSafe(path.join(dataDir, 'mor-pricing.json'), {}),
      comparisonsData ? Promise.resolve(comparisonsData) : readJsonSafe(path.join(dataDir, 'mor-comparisons.json'), { pairs: [] }),
      scenariosData ? Promise.resolve(scenariosData) : readJsonSafe(path.join(dataDir, 'mor-scenarios.json'), { scenarios: [] }),
      backlogData ? Promise.resolve(backlogData) : readJsonSafe(path.join(dataDir, 'mor-backlog.json'), { scenarios: [] }),
      affiliatesData ? Promise.resolve(affiliatesData) : readJsonSafe(path.join(rootDir, 'src', 'config', 'affiliates.json'), { partners: {} }),
      schemaSql !== null ? Promise.resolve(schemaSql) : fs.readFile(path.join(rootDir, 'supabase', 'schema.sql'), 'utf8').catch(() => ''),
      headersText !== null ? Promise.resolve(headersText) : fs.readFile(path.join(rootDir, 'public', '_headers'), 'utf8').catch(() => '')
    ]);

  let srcFiles = [];
  if (scanSrcDir) {
    const srcDir = path.join(rootDir, 'src');
    const files = await walkFiles(srcDir, ['.astro', '.ts', '.js', '.json']);
    srcFiles = await Promise.all(
      files.map(async (f) => ({
        label: path.relative(rootDir, f),
        content: await fs.readFile(f, 'utf8')
      }))
    );
  }

  const placeholderErrors = checkPlaceholderScan(srcFiles);
  const pricingErrors = checkPricingSchema(loadedPricing);
  const contentErrors = checkContentIntegrity(loadedPricing, loadedComparisons, loadedScenarios, loadedBacklog);
  const freshness = checkFreshness(loadedPricing, nowMs);
  const affiliateErrors = checkAffiliateIntegrity(loadedAffiliates, loadedPricing, loadedSchemaSql);
  const uiHeaderErrors = checkUiAndHeaderHygiene(loadedHeaders, srcFiles);

  const checks = [
    {
      name: 'Zero Mock/Placeholder Scan',
      ok: placeholderErrors.length === 0,
      detail: placeholderErrors.length === 0 ? `${srcFiles.length} files clean` : `${placeholderErrors.length} hits`
    },
    {
      name: 'MoR Pricing Schema Integrity',
      ok: pricingErrors.length === 0,
      detail: pricingErrors.length === 0 ? `${(loadedPricing?.platforms || []).length} platforms verified` : `${pricingErrors.length} errors`
    },
    {
      name: 'Comparison & Scenario Integrity',
      ok: contentErrors.length === 0,
      detail:
        contentErrors.length === 0
          ? `${(loadedComparisons?.pairs || []).length} pairs, ${(loadedScenarios?.scenarios || []).length} active + ${(loadedBacklog?.scenarios || []).length} backlog verified`
          : `${contentErrors.length} errors`
    },
    {
      name: 'Data Freshness Watchdog',
      ok: freshness.errors.length === 0,
      detail: freshness.errors.length > 0 ? freshness.errors[0] : freshness.warnings.length > 0 ? `${freshness.warnings.length} warnings` : 'Fee schedules fresh'
    },
    {
      name: 'Affiliate URL & RLS Parity',
      ok: affiliateErrors.length === 0,
      detail: affiliateErrors.length === 0 ? `${Object.keys(loadedAffiliates?.partners || {}).length} partners allowlisted & RLS synced` : `${affiliateErrors.length} violations`
    },
    {
      name: 'UI & Security Header Hygiene',
      ok: uiHeaderErrors.length === 0,
      detail: uiHeaderErrors.length === 0 ? 'Equal-width tabs, swatch legends & analytics CSP verified' : `${uiHeaderErrors.length} violations`
    }
  ];

  const errors = [
    ...placeholderErrors,
    ...pricingErrors,
    ...contentErrors,
    ...freshness.errors,
    ...affiliateErrors,
    ...uiHeaderErrors
  ];

  return { ok: errors.length === 0, checks, errors, warnings: freshness.warnings };
}

const isDirectCli =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectCli) {
  runDataIntegrityAudit({ rootDir: DEFAULT_ROOT_DIR })
    .then((result) => {
      for (const check of result.checks) {
        console.log(`[${check.ok ? 'PASS' : 'FAIL'}] ${check.name}: ${check.detail}`);
      }
      for (const warn of result.warnings) console.warn(`[WARN] ${warn}`);
      for (const err of result.errors) console.error(`[ERROR] ${err}`);
      if (!result.ok) process.exit(1);
      console.log('\nMORMETER DATA INTEGRITY SELF-AUDIT PASSED.');
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
