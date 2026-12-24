#!/usr/bin/env node
/**
 * MoRMeter 5-Gate Release QA Verifier
 * Gate 1: Unit test suite
 * Gate 2: Pricing & anti-hallucination self-audit (6 checks)
 * Gate 3: Security audit (zero secrets, zero innerHTML/alert, partner allowlist, CSP)
 * Gate 4: UI/UX & Zero-AI-Slop checks (no emojis, no <hr>, Day/Night tokens, overlay guard)
 * Gate 5: Built dist/ HTML verification, sitemap & internal links
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runDataIntegrityAudit } from './integrity-audit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

let failed = false;

function pass(gate, msg) {
  console.log(`[PASS] ${gate}: ${msg}`);
}

function fail(gate, msg) {
  failed = true;
  console.error(`[FAIL] ${gate}: ${msg}`);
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

async function runGate1() {
  const res = spawnSync(process.execPath, ['--test', 'tests/calc-mor.test.mjs', 'tests/integrity-audit.test.mjs', 'tests/weekly-growth.test.mjs', 'tests/live-monitor.test.mjs'], {
    cwd: ROOT_DIR,
    encoding: 'utf8'
  });
  if (res.status !== 0) {
    fail('Gate 1', `Unit tests failed:\n${res.stdout}\n${res.stderr}`);
  } else {
    pass('Gate 1', 'All unit test suites passed');
  }
}

async function runGate2() {
  const audit = await runDataIntegrityAudit({ rootDir: ROOT_DIR });
  if (!audit.ok) {
    fail('Gate 2', `Data integrity audit failed: ${audit.errors.join(' | ')}`);
  } else {
    pass('Gate 2', `Data integrity & anti-hallucination audit passed (${audit.checks.length}/${audit.checks.length} checks)`);
  }
}

async function runGate3() {
  let g3Errors = 0;
  const codeFiles = await walkFiles(SRC_DIR, ['.ts', '.js', '.mjs', '.astro', '.css']);
  const secretPattern = /(sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z\-_]{30,})/;
  const alertPattern = /\b(window\.)?(alert|confirm|prompt)\s*\(/;

  for (const file of codeFiles) {
    const content = await fs.readFile(file, 'utf8');
    const rel = path.relative(ROOT_DIR, file);
    if (secretPattern.test(content)) { fail('Gate 3', `Hardcoded secret pattern in ${rel}`); g3Errors++; }
    if (alertPattern.test(content)) { fail('Gate 3', `Native alert/confirm/prompt in ${rel}`); g3Errors++; }
    if (/\.innerHTML\s*=/.test(content)) { fail('Gate 3', `Direct innerHTML assignment in ${rel}`); g3Errors++; }
  }

  const affiliates = JSON.parse(
    await fs.readFile(path.join(ROOT_DIR, 'src', 'config', 'affiliates.json'), 'utf8')
  );
  for (const [key, partner] of Object.entries(affiliates.partners || {})) {
    try {
      const parsed = new URL(partner.url);
      if (parsed.protocol !== 'https:' || !(partner.allowedHosts || []).includes(parsed.hostname)) {
        fail('Gate 3', `Partner "${key}" URL is not HTTPS or host is not allowlisted: ${partner.url}`);
        g3Errors++;
      }
    } catch {
      fail('Gate 3', `Partner "${key}" has invalid URL: ${partner.url}`);
      g3Errors++;
    }
  }

  const headersFile = await fs.readFile(path.join(ROOT_DIR, 'public', '_headers'), 'utf8');
  for (const h of [
    'X-Frame-Options',
    'X-Content-Type-Options',
    'Referrer-Policy',
    'Strict-Transport-Security',
    'Content-Security-Policy',
    "object-src 'none'",
    "frame-ancestors 'none'"
  ]) {
    if (!headersFile.includes(h)) { fail('Gate 3', `Missing ${h} in public/_headers`); g3Errors++; }
  }

  if (g3Errors === 0) {
    pass('Gate 3', 'Zero secrets, zero innerHTML/alert, allowlisted partner URLs & security headers verified');
  }
}

async function runGate4() {
  const uiFiles = await walkFiles(SRC_DIR, ['.astro', '.css', '.ts']);
  const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

  for (const file of uiFiles) {
    const content = await fs.readFile(file, 'utf8');
    const rel = path.relative(ROOT_DIR, file);
    if (emojiRegex.test(content)) fail('Gate 4', `Prohibited UI emoji in ${rel}`);
    if (/bg-clip-text|animate-bounce|animate-pulse|<hr\b/i.test(content)) {
      fail('Gate 4', `Prohibited AI-slop class or <hr> in ${rel}`);
    }
  }

  const tokensCss = await fs.readFile(path.join(SRC_DIR, 'styles', 'tokens.css'), 'utf8');
  const globalCss = await fs.readFile(path.join(SRC_DIR, 'styles', 'global.css'), 'utf8');

  if (!tokensCss.includes("[data-theme='day']") || !tokensCss.includes("[data-theme='night']") || !tokensCss.includes('--text-on-accent: #FFFFFF')) {
    fail('Gate 4', 'Missing Day/Night tokens or --text-on-accent lock');
  } else if (!globalCss.includes('pointer-events: none')) {
    fail('Gate 4', 'Missing pointer-events: none protection on hidden overlays');
  } else if (
    /\b0\.75rem\b|\b0\.6875rem\b/.test(globalCss) ||
    /padding:\s*20px|padding:\s*10px\s+18px|min-height:\s*36px/.test(globalCss)
  ) {
    fail('Gate 4', 'Design rule regression in global.css (<13px typography or banned off-8pt spacing)');
  } else {
    pass('Gate 4', 'Zero-AI-Slop rules, Day/Night semantic pairing, >=13px type, 8pt scale & overlay protection verified');
  }
}

async function runGate5() {
  try {
    await fs.access(DIST_DIR);
  } catch {
    fail('Gate 5', 'dist/ directory missing; run npm run build first');
    return;
  }

  const htmlFiles = await walkFiles(DIST_DIR, ['.html']);
  if (htmlFiles.length < 15) {
    fail('Gate 5', `Expected >=15 built HTML pages, found ${htmlFiles.length}`);
    return;
  }

  const knownRoutes = new Set(['/', '/llms.txt']);
  for (const f of htmlFiles) {
    const rel = path.relative(DIST_DIR, f).replace(/\\/g, '/');
    knownRoutes.add(rel === 'index.html' ? '/' : `/${rel.replace(/\/index\.html$/, '/')}`);
  }

  let g5Errors = 0;
  for (const f of htmlFiles) {
    const html = await fs.readFile(f, 'utf8');
    const rel = path.relative(DIST_DIR, f);
    if (/\$null|\$undefined|NaN\/mo|\bInfinity\/mo/.test(html)) {
      fail('Gate 5', `Found unrendered value leak in ${rel}`);
      g5Errors++;
    }
    if (!/<h1[\s>]/i.test(html)) {
      fail('Gate 5', `Missing <h1> heading in ${rel}`);
      g5Errors++;
    }
    if (!/property="og:image"/.test(html)) {
      fail('Gate 5', `Missing og:image meta tag in ${rel}`);
      g5Errors++;
    }
    if (rel.replace(/\\/g, '/') === 'methodology/index.html' && /(StripeManaged:|StripeDiy:)/i.test(html)) {
      fail('Gate 5', 'Raw camelCase JSON key leaked in methodology/index.html');
      g5Errors++;
    }
    const hrefs = [...html.matchAll(/href="(\/[^"#?]+)"/g)].map((m) => m[1]);
    for (const href of hrefs) {
      if (href.startsWith('/_astro') || href.endsWith('.svg') || href.endsWith('.css') || href.endsWith('.png')) continue;
      const norm = href.endsWith('/') || href === '/llms.txt' ? href : `${href}/`;
      if (!knownRoutes.has(norm)) {
        fail('Gate 5', `Broken internal link "${href}" in ${rel}`);
        g5Errors++;
      }
    }
  }

  for (const required of ['sitemap-index.xml', '404.html', 'og-image.png']) {
    try {
      await fs.access(path.join(DIST_DIR, required));
    } catch {
      fail('Gate 5', `Missing dist/${required}`);
      g5Errors++;
    }
  }

  if (g5Errors === 0) {
    pass('Gate 5', `${htmlFiles.length} built HTML pages, H1s, 404.html, og:image, sitemap & internal links verified`);
  }
}

async function main() {
  await runGate1();
  await runGate2();
  await runGate3();
  await runGate4();
  await runGate5();
  if (failed) {
    console.error('\nMORMETER QA GATE FAILED.');
    process.exit(1);
  }
  console.log('\nALL 5 MORMETER QA GATES PASSED.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
