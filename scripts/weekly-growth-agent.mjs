#!/usr/bin/env node
/**
 * MoRMeter Weekly Autonomous Growth & Korean CEO Briefing Agent
 * Modes:
 *   --dry-run   : Print preview CEO report without modifying files or sending webhooks
 *   --expand    : Promote up to 2 verified scenarios from mor-backlog.json into mor-scenarios.json
 *   --report    : Audit live site + query shared Supabase (site=eq.mormeter) + write report & notify Discord
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runDataIntegrityAudit } from './integrity-audit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'src', 'data');

export function isAllowedWebhookUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const h = parsed.hostname.toLowerCase();
    return (
      ((h === 'discord.com' || h === 'discordapp.com') &&
        parsed.pathname.startsWith('/api/webhooks/')) ||
      (h === 'hooks.slack.com' && parsed.pathname.startsWith('/services/'))
    );
  } catch {
    return false;
  }
}

export function selectNextBacklogScenarios(activeScenarios, backlogScenarios, maxPromote = 2) {
  const existingSlugs = new Set((activeScenarios || []).map((s) => s.slug));
  const picked = [];
  const remaining = [];

  for (const sc of backlogScenarios || []) {
    if (!sc?.slug || existingSlugs.has(sc.slug)) continue;
    if (picked.length < maxPromote) {
      picked.push(sc);
      existingSlugs.add(sc.slug);
    } else {
      remaining.push(sc);
    }
  }
  return { picked, remaining };
}

function base64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

export function summarizeGscRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  let impressions28d = 0;
  let clicks28d = 0;
  let topQuery = null;

  for (const r of list) {
    const imp = Number.isFinite(r?.impressions) ? r.impressions : 0;
    const clk = Number.isFinite(r?.clicks) ? r.clicks : 0;
    impressions28d += imp;
    clicks28d += clk;
    const q = Array.isArray(r?.keys) ? String(r.keys[0] || '') : '';
    if (q && (!topQuery || imp > topQuery.impressions)) {
      topQuery = { query: q, impressions: imp, clicks: clk };
    }
  }

  const ctrPct = impressions28d > 0 ? Math.round((clicks28d / impressions28d) * 1000) / 10 : 0;
  return { impressions28d, clicks28d, ctrPct, topQuery };
}

async function fetchGscSummary(siteUrl, serviceAccountRaw) {
  if (!serviceAccountRaw || typeof serviceAccountRaw !== 'string' || !serviceAccountRaw.trim()) {
    return { configured: false, impressions28d: 0, clicks28d: 0, ctrPct: 0, topQuery: null, warning: null };
  }

  const resolvedSiteUrl = (siteUrl || 'sc-domain:mormeter.com').trim();
  try {
    const sa = JSON.parse(serviceAccountRaw);
    const now = Math.floor(Date.now() / 1000);
    const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claim = base64Url(
      JSON.stringify({
        iss: sa.client_email,
        scope: 'https://www.googleapis.com/auth/webmasters.readonly',
        aud: 'https://oauth2.googleapis.com/token',
        exp: now + 3600,
        iat: now
      })
    );
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${header}.${claim}`);
    const signature = base64Url(signer.sign(sa.private_key));
    const jwt = `${header}.${claim}.${signature}`;

    const cToken = new AbortController();
    const tToken = setTimeout(() => cToken.abort(), 15000);
    let token;
    try {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion: jwt
        }),
        signal: cToken.signal
      });
      if (!tokenRes.ok) {
        throw new Error(`GSC OAuth HTTP ${tokenRes.status}`);
      }
      ({ access_token: token } = await tokenRes.json());
    } finally {
      clearTimeout(tToken);
    }

    const endDate = new Date().toISOString().slice(0, 10);
    const startDate = new Date(Date.now() - 28 * 86400 * 1000).toISOString().slice(0, 10);
    const endpoint = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(resolvedSiteUrl)}/searchAnalytics/query`;

    const cGsc = new AbortController();
    const tGsc = setTimeout(() => cGsc.abort(), 15000);
    let data;
    try {
      const gscRes = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          startDate,
          endDate,
          dimensions: ['query'],
          rowLimit: 50
        }),
        signal: cGsc.signal
      });
      if (!gscRes.ok) {
        throw new Error(`GSC analytics HTTP ${gscRes.status}`);
      }
      data = await gscRes.json();
    } finally {
      clearTimeout(tGsc);
    }

    return { configured: true, ...summarizeGscRows(data?.rows || []), warning: null };
  } catch (err) {
    const brief = String(err?.message || 'GSC fetch error').replace(/[\r\n]+/g, ' ').slice(0, 80);
    console.warn(`GSC summary unavailable: ${brief}`);
    return { configured: true, impressions28d: 0, clicks28d: 0, ctrPct: 0, topQuery: null, warning: brief };
  }
}

export function buildKoreanCeoReport({
  dateIso,
  liveChecksOk,
  liveChecksTotal,
  integrityOk,
  integrityChecksCount,
  integrityWarnings,
  totalPages,
  promotedCount,
  remainingBacklogCount,
  clicks14d,
  subscribersCount,
  siteUrl,
  gsc = null
}) {
  const healthLabel = liveChecksOk === liveChecksTotal && integrityOk
    ? `정상 가동 (라이브 ${liveChecksOk}/${liveChecksTotal} + 자가검진 ${integrityChecksCount}종 PASS)`
    : `점검 필요 (라이브 ${liveChecksOk}/${liveChecksTotal}, 자가검진 ${integrityOk ? 'PASS' : 'FAIL'})`;

  let gscLine;
  if (gsc?.configured && !gsc?.warning) {
    const topPart = gsc.topQuery
      ? ` · 상위 검색어 "${gsc.topQuery.query}"(${gsc.topQuery.impressions}회)`
      : '';
    gscLine = `4. 구글 검색 (최근 28일): 노출 ${gsc.impressions28d}회 / 클릭 ${gsc.clicks28d}회 (클릭률 ${gsc.ctrPct}%)${topPart}`;
  } else if (gsc?.warning) {
    gscLine = `4. 구글 검색 (최근 28일): 조회 오류 (${gsc.warning})`;
  } else {
    gscLine = '4. 구글 검색 (최근 28일): 미연동 (GitHub Secrets에 GSC 키 등록 필요)';
  }

  const lines = [
    `**[MoRMeter 2호 주간 CEO 보고서] ${dateIso}**`,
    `1. 사이트 상태: ${healthLabel}`,
    `2. 페이지 & 자동 확장: 총 ${totalPages}개 (이번 주 시나리오 +${promotedCount}개)`,
    `3. 무료 주제 대기열: ${remainingBacklogCount}개 (${Math.ceil(remainingBacklogCount / 2)}주분 대기 중)`,
    gscLine,
    `5. 수익 & 구독 (최근 14일): 제휴 클릭 ${clicks14d}건 / 이메일 구독 ${subscribersCount}명`,
    `6. 운영 주소: ${siteUrl}`
  ];

  if (Array.isArray(integrityWarnings) && integrityWarnings.length > 0) {
    lines.push(`7. 요금표 갱신 알림: ${integrityWarnings[0]}`);
  } else {
    lines.push('7. 요금표 상태: 2026 공식 MoR 요율 45일 이내 최신 유지 중');
  }

  return lines.join('\n');
}

async function readJson(filePath, fallback) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

async function checkLiveRoutes(siteUrl) {
  const routes = [
    '/',
    '/mor-calculator/',
    '/lemon-squeezy-migration/',
    '/compare/paddle-vs-polar/',
    '/scenarios/bootstrapped-saas-5k-mrr-first-mor/',
    '/methodology/',
    '/privacy/',
    '/terms/',
    '/llms.txt'
  ];
  let okCount = 0;
  for (const r of routes) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(`${siteUrl.replace(/\/$/, '')}${r}`, {
        signal: controller.signal,
        headers: { 'User-Agent': 'MoRMeter-CEO-Audit/1.0' }
      });
      if (res.ok) okCount += 1;
    } catch {
      // counted as non-OK below
    } finally {
      clearTimeout(timer);
    }
  }
  return { okCount, total: routes.length };
}

async function querySupabaseMetrics(supabaseUrl, serviceRoleKey) {
  if (!supabaseUrl || !serviceRoleKey) {
    return { clicks14d: 0, subscribersCount: 0, warnings: [] };
  }
  const sinceIso = new Date(Date.now() - 14 * 86400 * 1000).toISOString();
  const headers = {
    apikey: serviceRoleKey,
    Prefer: 'count=exact',
    Range: '0-0'
  };
  if (!serviceRoleKey.startsWith('sb_')) {
    headers.Authorization = `Bearer ${serviceRoleKey}`;
  }

  let clicks14d = 0;
  let subscribersCount = 0;
  const warnings = [];

  const c1 = new AbortController();
  const t1 = setTimeout(() => c1.abort(), 10000);
  try {
    const res1 = await fetch(
      `${supabaseUrl.replace(/\/$/, '')}/rest/v1/affiliate_clicks?site=eq.mormeter&created_at=gte.${encodeURIComponent(sinceIso)}&select=id`,
      { headers, signal: c1.signal }
    );
    if (!res1.ok) {
      warnings.push(`Supabase clicks query HTTP ${res1.status}`);
    } else {
      const range1 = res1.headers.get('content-range') || '';
      const m1 = range1.match(/\/(\d+)$/);
      if (m1) clicks14d = Number(m1[1]);
    }
  } catch (err) {
    warnings.push(`Supabase clicks query failed: ${err?.message || 'network'}`);
  } finally {
    clearTimeout(t1);
  }

  const c2 = new AbortController();
  const t2 = setTimeout(() => c2.abort(), 10000);
  try {
    const res2 = await fetch(
      `${supabaseUrl.replace(/\/$/, '')}/rest/v1/email_subscribers?site=eq.mormeter&select=id`,
      { headers, signal: c2.signal }
    );
    if (!res2.ok) {
      warnings.push(`Supabase subscribers query HTTP ${res2.status}`);
    } else {
      const range2 = res2.headers.get('content-range') || '';
      const m2 = range2.match(/\/(\d+)$/);
      if (m2) subscribersCount = Number(m2[1]);
    }
  } catch (err) {
    warnings.push(`Supabase subscribers query failed: ${err?.message || 'network'}`);
  } finally {
    clearTimeout(t2);
  }

  return { clicks14d, subscribersCount, warnings };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const isDry = args.has('--dry-run');
  const isExpand = args.has('--expand');
  const isReport = args.has('--report') || (!isExpand && !isDry);

  const siteUrl = process.env.SITE_URL || 'https://mormeter.com';
  const scenariosPath = path.join(DATA_DIR, 'mor-scenarios.json');
  const backlogPath = path.join(DATA_DIR, 'mor-backlog.json');
  const comparisonsPath = path.join(DATA_DIR, 'mor-comparisons.json');

  const scenariosData = await readJson(scenariosPath, { scenarios: [] });
  const backlogData = await readJson(backlogPath, { scenarios: [] });
  const comparisonsData = await readJson(comparisonsPath, { pairs: [] });

  const promotedMarkerPath = path.join(ROOT_DIR, '.last-promoted-count');
  let promotedCount = 0;
  if (isExpand) {
    const { picked, remaining } = selectNextBacklogScenarios(
      scenariosData.scenarios,
      backlogData.scenarios,
      2
    );
    promotedCount = picked.length;
    await fs.writeFile(promotedMarkerPath, String(promotedCount), 'utf8').catch(() => {});
    if (picked.length > 0) {
      await fs.writeFile(
        scenariosPath,
        `${JSON.stringify({ scenarios: [...scenariosData.scenarios, ...picked] }, null, 2)}\n`,
        'utf8'
      );
      await fs.writeFile(
        backlogPath,
        `${JSON.stringify({ scenarios: remaining }, null, 2)}\n`,
        'utf8'
      );
      scenariosData.scenarios.push(...picked);
      backlogData.scenarios = remaining;
      console.log(`Promoted ${picked.length} MoRMeter scenario(s): ${picked.map((p) => p.slug).join(', ')}`);
    } else {
      console.log('No remaining MoRMeter backlog scenarios to promote.');
    }
    if (!args.has('--report')) return;
  } else {
    try {
      const markerRaw = await fs.readFile(promotedMarkerPath, 'utf8');
      const parsedMarker = Number(markerRaw.trim());
      if (Number.isFinite(parsedMarker) && parsedMarker > 0) {
        promotedCount = parsedMarker;
      }
      await fs.unlink(promotedMarkerPath).catch(() => {});
    } catch {}
  }

  const audit = await runDataIntegrityAudit({ rootDir: ROOT_DIR });
  const live = isDry ? { okCount: 9, total: 9 } : await checkLiveRoutes(siteUrl);
  const metrics = isDry
    ? { clicks14d: 0, subscribersCount: 0, warnings: [] }
    : await querySupabaseMetrics(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const gsc = isDry
    ? { configured: false, impressions28d: 0, clicks28d: 0, ctrPct: 0, topQuery: null, warning: null }
    : await fetchGscSummary(process.env.GSC_SITE_URL || 'sc-domain:mormeter.com', process.env.GSC_SERVICE_ACCOUNT_JSON);

  const combinedWarnings = [...(audit.warnings || []), ...(metrics.warnings || [])];

  const totalPages = 6 + (comparisonsData.pairs || []).length + (scenariosData.scenarios || []).length;
  const dateIso = new Date().toISOString().slice(0, 10);

  const reportText = buildKoreanCeoReport({
    dateIso,
    liveChecksOk: live.okCount,
    liveChecksTotal: live.total,
    integrityOk: audit.ok,
    integrityChecksCount: audit.checks.length,
    integrityWarnings: combinedWarnings,
    totalPages,
    promotedCount,
    remainingBacklogCount: (backlogData.scenarios || []).length,
    clicks14d: metrics.clicks14d,
    subscribersCount: metrics.subscribersCount,
    siteUrl,
    gsc
  });

  console.log('\n' + reportText + '\n');

  if (!isDry && isReport) {
    await fs.mkdir(path.join(ROOT_DIR, 'reports'), { recursive: true });
    await fs.writeFile(
      path.join(ROOT_DIR, 'reports', 'weekly-ceo-briefing.md'),
      `${reportText}\n`,
      'utf8'
    );

    const webhook = process.env.DISCORD_WEBHOOK_URL || '';
    if (isAllowedWebhookUrl(webhook)) {
      const payloadText = reportText.length > 1900 ? `${reportText.slice(0, 1897)}...` : reportText;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      try {
        const res = await fetch(webhook, {
          method: 'POST',
          redirect: 'error',
          signal: ctrl.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: payloadText })
        });
        if (!res.ok) {
          throw new Error(`Discord webhook failed with HTTP ${res.status}`);
        }
        console.log('Delivered MoRMeter CEO report to Discord.');
      } finally {
        clearTimeout(timer);
      }
    } else if (webhook) {
      throw new Error('Blocked DISCORD_WEBHOOK_URL outside Discord/Slack allowlist');
    }
  }
}

const isDirectCli =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectCli) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
