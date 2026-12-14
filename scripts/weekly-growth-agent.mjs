#!/usr/bin/env node
/**
 * MoRMeter Weekly Autonomous Growth & Korean CEO Briefing Agent
 * Modes:
 *   --dry-run   : Print preview CEO report without modifying files or sending webhooks
 *   --expand    : Promote up to 2 verified scenarios from mor-backlog.json into mor-scenarios.json
 *   --report    : Audit live site + query shared Supabase (site=eq.mormeter) + write report & notify Discord
 */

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
      h === 'discord.com' ||
      h === 'discordapp.com' ||
      h === 'hooks.slack.com' ||
      h.endsWith('.discord.com')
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
  siteUrl
}) {
  const healthLabel = liveChecksOk === liveChecksTotal && integrityOk
    ? `정상 가동 (라이브 ${liveChecksOk}/${liveChecksTotal} + 자가검진 ${integrityChecksCount}종 PASS)`
    : `점검 필요 (라이브 ${liveChecksOk}/${liveChecksTotal}, 자가검진 ${integrityOk ? 'PASS' : 'FAIL'})`;

  const lines = [
    `**[MoRMeter 2호 주간 CEO 보고서] ${dateIso}**`,
    `1. 사이트 상태: ${healthLabel}`,
    `2. 페이지 & 자동 확장: 총 ${totalPages}개 (이번 주 시나리오 +${promotedCount}개)`,
    `3. 무료 주제 대기열: ${remainingBacklogCount}개 (${Math.ceil(remainingBacklogCount / 2)}주분 대기 중)`,
    `4. 수익 & 구독 (최근 14일): 제휴 클릭 ${clicks14d}건 / 이메일 구독 ${subscribersCount}명`,
    `5. 운영 주소: ${siteUrl}`
  ];

  if (Array.isArray(integrityWarnings) && integrityWarnings.length > 0) {
    lines.push(`6. 요금표 갱신 알림: ${integrityWarnings[0]}`);
  } else {
    lines.push('6. 요금표 상태: 2026 공식 MoR 요율 45일 이내 최신 유지 중');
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
    Authorization: `Bearer ${serviceRoleKey}`,
    Prefer: 'count=exact'
  };

  let clicks14d = 0;
  let subscribersCount = 0;
  const warnings = [];

  try {
    const res1 = await fetch(
      `${supabaseUrl.replace(/\/$/, '')}/rest/v1/affiliate_clicks?site=eq.mormeter&created_at=gte.${encodeURIComponent(sinceIso)}&select=id`,
      { headers }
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
  }

  try {
    const res2 = await fetch(
      `${supabaseUrl.replace(/\/$/, '')}/rest/v1/email_subscribers?site=eq.mormeter&select=id`,
      { headers }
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
  const live = isDry ? { okCount: 7, total: 7 } : await checkLiveRoutes(siteUrl);
  const metrics = isDry
    ? { clicks14d: 0, subscribersCount: 0, warnings: [] }
    : await querySupabaseMetrics(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

  const combinedWarnings = [...(audit.warnings || []), ...(metrics.warnings || [])];

  const totalPages = 4 + (comparisonsData.pairs || []).length + (scenariosData.scenarios || []).length;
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
    siteUrl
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
      const res = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: reportText })
      });
      if (!res.ok) {
        throw new Error(`Discord webhook failed with HTTP ${res.status}`);
      }
      console.log('Delivered MoRMeter CEO report to Discord.');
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
