import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDataIntegrityAudit } from '../scripts/integrity-audit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('Live MoRMeter repository passes full 6-check data integrity self-audit', async () => {
  const result = await runDataIntegrityAudit({ rootDir: ROOT_DIR });
  assert.equal(result.ok, true, `Unexpected audit errors: ${result.errors.join(' | ')}`);
  assert.equal(result.checks.length, 6);
  assert.ok(result.checks.every((c) => c.ok));
});

test('Self-audit catches missing Cloudflare Web Analytics CSP allowlist in _headers', async () => {
  const result = await runDataIntegrityAudit({
    rootDir: ROOT_DIR,
    scanSrcDir: false,
    headersText: "Content-Security-Policy: script-src 'self'; connect-src 'self'"
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('static.cloudflareinsights.com')));
});

test('Self-audit warns when manual MoR pricing schedule exceeds 45 days', async () => {
  const result = await runDataIntegrityAudit({
    rootDir: ROOT_DIR,
    scanSrcDir: false,
    nowMs: Date.parse('2027-03-01T00:00:00Z')
  });
  assert.equal(result.ok, true);
  assert.ok(result.warnings.length > 0);
});

test('Self-audit catches affiliate partner key missing from supabase/schema.sql RLS allowlist', async () => {
  const result = await runDataIntegrityAudit({
    rootDir: ROOT_DIR,
    scanSrcDir: false,
    schemaSql: "create policy p on public.affiliate_clicks with check (partner in ('paddle')); create table public.email_subscribers ();"
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('RLS allowlist')));
});
