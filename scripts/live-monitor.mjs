#!/usr/bin/env node
/**
 * MoRMeter Live Production HTTP + Browser + Data Integrity Monitor
 * Runs cleanly without Playwright for fast HTTP + integrity checks, or with `--browser`
 * inside GitHub Actions to run headless Chromium checks at Desktop (1280x800) & Mobile (390x844).
 */

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runDataIntegrityAudit } from './integrity-audit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_SITE_URL = 'https://mormeter.com';
const BAD_VALUE_RE = /(?:\$null|\$undefined|\bNaN\b|\bInfinity\b)/;

export function isAllowedWebhookUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'discord.com' || host === 'discordapp.com') {
      return parsed.pathname.startsWith('/api/webhooks/');
    }
    if (host === 'hooks.slack.com') {
      return parsed.pathname.startsWith('/services/');
    }
    return false;
  } catch {
    return false;
  }
}

export function evaluateHttpChecks(pages) {
  const failures = [];
  const list = Array.isArray(pages) ? pages : [];
  const byPath = new Map(list.map((p) => [p.path, p]));

  const home = byPath.get('/');
  if (!home || home.status !== 200) {
    failures.push(`홈(/) 응답 오류: HTTP ${home?.status ?? 'none'}`);
  } else {
    if (!home.body.includes('og-image.png')) {
      failures.push('홈(/) 메타 태그에 og-image.png가 빠졌습니다.');
    }
    const h1Idx = home.body.indexOf('<h1');
    const kpiIdx = home.body.indexOf('kpi-strip');
    if (h1Idx === -1) {
      failures.push('홈(/) 페이지에 <h1> 제목이 없습니다.');
    } else if (kpiIdx !== -1 && h1Idx > kpiIdx) {
      failures.push('홈(/) 첫 화면에서 <h1> 제목이 요약 수치 줄(.kpi-strip)보다 뒤에 있습니다.');
    }
    if (BAD_VALUE_RE.test(home.body)) {
      failures.push('홈(/) HTML에 NaN/$undefined/$null 문자열이 노출되었습니다.');
    }
  }

  const ogImg = byPath.get('/og-image.png');
  if (!ogImg || ogImg.status !== 200 || !(ogImg.contentType || '').includes('image/png') || (ogImg.byteLength || 0) <= 1000) {
    failures.push(`OG 이미지(/og-image.png) 확인 실패: HTTP ${ogImg?.status ?? 'none'}`);
  }

  const requiredPages = [
    '/mor-calculator/',
    '/lemon-squeezy-migration/',
    '/compare/paddle-vs-polar/',
    '/scenarios/indie-saas-10k-mrr-global-vat/',
    '/methodology/',
    '/privacy/',
    '/terms/'
  ];
  for (const route of requiredPages) {
    const page = byPath.get(route);
    if (!page || page.status !== 200) {
      failures.push(`${route} 응답 오류: HTTP ${page?.status ?? 'none'}`);
      continue;
    }
    if (!/<h1[\s>]/i.test(page.body)) {
      failures.push(`${route} 페이지에 <h1> 제목이 없습니다.`);
    }
    if (/(StripeManaged:|StripeDiy:)/i.test(page.body)) {
      failures.push(`${route} 페이지에 내부 키(StripeManaged: 등)가 그대로 노출되었습니다.`);
    }
    if (BAD_VALUE_RE.test(page.body)) {
      failures.push(`${route} HTML에 비정상 값(NaN/$undefined/$null)이 노출되었습니다.`);
    }
    if (route === '/compare/paddle-vs-polar/' && !page.body.includes('Head-to-Head')) {
      failures.push('/compare/paddle-vs-polar/ 페이지에 Head-to-Head 비교 배너가 보이지 않습니다.');
    }
  }

  const page404 = byPath.get('/nonexistent-monitor-404-check');
  if (!page404 || page404.status !== 404 || (!page404.body.includes('MoRMeter') && !page404.body.includes('404'))) {
    failures.push(`404 오류 페이지 응답 이상: HTTP ${page404?.status ?? 'none'}`);
  }

  return { ok: failures.length === 0, failures };
}

export function buildKoreanAlertMessage({
  siteName = 'MoRMeter',
  siteUrl = DEFAULT_SITE_URL,
  failures = [],
  warnings = [],
  runUrl = '',
  workflowName = ''
}) {
  const lines = [];
  if (workflowName && failures.length === 0) {
    lines.push(`[${siteName} 긴급 알림] ${workflowName} 실행이 중단되었습니다.`);
  } else if (failures.length > 0) {
    lines.push(`[${siteName} 일일 점검 경보] 실서버 이상 ${failures.length}건이 잡혔습니다.`);
  } else if (warnings.length > 0) {
    lines.push(`[${siteName} 점검 안내] 주의 항목 ${warnings.length}건을 확인해 주세요.`);
  } else {
    lines.push(`[${siteName} 일일 점검] 정상 통과했습니다.`);
  }

  lines.push(`대상 주소: ${siteUrl}`);

  if (failures.length > 0) {
    lines.push('');
    lines.push('잡힌 오류:');
    for (const item of failures.slice(0, 8)) {
      lines.push(`- ${item}`);
    }
    if (failures.length > 8) {
      lines.push(`- 외 ${failures.length - 8}건 더 있음`);
    }
  }

  if (warnings.length > 0) {
    lines.push('');
    lines.push('주의 사항:');
    for (const warn of warnings.slice(0, 5)) {
      lines.push(`- ${warn}`);
    }
  }

  if (runUrl) {
    lines.push('');
    lines.push(`실행 기록: ${runUrl}`);
  }

  const joined = lines.join('\n');
  return joined.length > 1900 ? `${joined.slice(0, 1897)}...` : joined;
}

async function fetchPageRecord(baseUrl, route, isBinary = false) {
  const maxAttempts = 3;
  let lastResult = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(`${baseUrl}${route}`, {
        redirect: 'follow',
        signal: controller.signal,
        headers: { 'user-agent': 'MoRMeter-LiveMonitor/1.0' }
      });
      const contentType = res.headers.get('content-type') || '';
      if (isBinary) {
        const buf = new Uint8Array(await res.arrayBuffer());
        lastResult = { path: route, status: res.status, contentType, byteLength: buf.byteLength, body: '' };
      } else {
        const body = await res.text();
        lastResult = { path: route, status: res.status, contentType, byteLength: body.length, body };
      }
      if (res.status < 500) {
        return lastResult;
      }
    } catch (err) {
      lastResult = { path: route, status: 0, contentType: '', byteLength: 0, body: '', error: err?.message || String(err) };
    } finally {
      clearTimeout(timer);
    }
    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  return lastResult;
}

async function runHttpSuite(baseUrl) {
  const textRoutes = [
    '/',
    '/mor-calculator/',
    '/lemon-squeezy-migration/',
    '/compare/paddle-vs-polar/',
    '/scenarios/indie-saas-10k-mrr-global-vat/',
    '/methodology/',
    '/privacy/',
    '/terms/',
    '/nonexistent-monitor-404-check'
  ];
  const results = await Promise.all([
    ...textRoutes.map((r) => fetchPageRecord(baseUrl, r, false)),
    fetchPageRecord(baseUrl, '/og-image.png', true)
  ]);
  const evaluated = evaluateHttpChecks(results);
  for (const r of results) {
    if (r.error) {
      evaluated.failures.push(`${r.path} 연결 실패: ${r.error}`);
    }
  }
  return {
    ok: evaluated.failures.length === 0,
    failures: [...new Set(evaluated.failures)]
  };
}

async function runBrowserSuite(baseUrl) {
  const failures = [];
  let playwright;
  try {
    playwright = await import('playwright');
  } catch (err) {
    return { ok: false, failures: [`Playwright 모듈을 불러오지 못했습니다: ${err?.message || String(err)}`] };
  }

  const browser = await playwright.chromium.launch({ headless: true });
  try {
    const routes = ['/', '/compare/paddle-vs-polar/', '/methodology/'];
    const viewports = [
      { label: 'PC(1280px)', width: 1280, height: 800, isMobile: false },
      { label: '모바일(390px)', width: 390, height: 844, isMobile: true }
    ];

    for (const vp of viewports) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await context.newPage();

      for (const route of routes) {
        const runtimeErrors = [];
        const onPageError = (err) => runtimeErrors.push(`pageerror: ${err.message}`);
        const onConsole = (msg) => {
          if (msg.type() === 'error') {
            runtimeErrors.push(`console.error: ${msg.text()}`);
          }
        };
        page.on('pageerror', onPageError);
        page.on('console', onConsole);

        try {
          const resp = await page.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle', timeout: 25000 });
          if (!resp || resp.status() >= 400) {
            failures.push(`[${vp.label}] ${route} 브라우저 열기 실패: HTTP ${resp?.status() ?? 'none'}`);
          } else {
            const metrics = await page.evaluate(() => {
              const docEl = document.documentElement;
              const overflowPx = Math.max(0, docEl.scrollWidth - docEl.clientWidth);
              const bodyText = document.body?.innerText || '';
              const badTextMatch = bodyText.match(/(?:\$null|\$undefined|\bNaN\b|\bInfinity\b)/);

              const smallFontHits = [];
              for (const sel of ['.badge', '.kpi-label', '.field-hint', '.footer-meta']) {
                const els = document.querySelectorAll(sel);
                for (const el of els) {
                  const style = window.getComputedStyle(el);
                  if (style.display === 'none' || style.visibility === 'hidden') continue;
                  const rect = el.getBoundingClientRect();
                  if (rect.width === 0 || rect.height === 0) continue;
                  const fs = parseFloat(style.fontSize || '16');
                  if (fs < 12.5) {
                    smallFontHits.push(`${sel}(${fs.toFixed(1)}px)`);
                    break;
                  }
                }
              }

              const h1 = document.querySelector('h1');
              const kpi = document.querySelector('.kpi-strip');
              const h1Rect = h1 ? h1.getBoundingClientRect() : null;
              const kpiRect = kpi ? kpi.getBoundingClientRect() : null;
              const drawers = Array.from(document.querySelectorAll('details.advanced-drawer'));
              const closedDrawers = drawers.filter((d) => !d.hasAttribute('open')).length;
              const svgChart = document.querySelector('svg[aria-label]');

              return {
                overflowPx,
                badText: badTextMatch ? badTextMatch[0] : null,
                smallFontHits,
                hasH1: Boolean(h1Rect && h1Rect.height > 0),
                h1AboveKpi: h1Rect && kpiRect ? h1Rect.bottom <= kpiRect.top + 1 : true,
                closedDrawers,
                hasSvgChart: Boolean(svgChart),
                hasHeadToHead: /head-to-head/i.test(bodyText)
              };
            });

            if (metrics.overflowPx > 1) {
              failures.push(`[${vp.label}] ${route} 가로 넘침 ${metrics.overflowPx}px 발생`);
            }
            if (metrics.badText) {
              failures.push(`[${vp.label}] ${route} 화면에 "${metrics.badText}" 문구가 보입니다.`);
            }
            if (metrics.smallFontHits.length > 0) {
              failures.push(`[${vp.label}] ${route} 13px 미만 글씨 발견: ${metrics.smallFontHits.join(', ')}`);
            }
            if (!metrics.hasH1) {
              failures.push(`[${vp.label}] ${route} 화면에 <h1> 제목이 보이지 않습니다.`);
            }
            if (route === '/') {
              if (!metrics.h1AboveKpi) {
                failures.push(`[${vp.label}] / 첫 화면에서 <h1>이 요약 수치 줄 아래로 밀렸습니다.`);
              }
              if (!metrics.hasSvgChart) {
                failures.push(`[${vp.label}] / 비교 그래프(SVG)가 렌더링되지 않았습니다.`);
              }
            }
            if (route === '/compare/paddle-vs-polar/') {
              if (!metrics.hasHeadToHead) {
                failures.push(`[${vp.label}] ${route} 1:1 비교 배너가 표시되지 않았습니다.`);
              }
              if (metrics.closedDrawers < 1) {
                failures.push(`[${vp.label}] ${route} 상세 비교표 접기(<details>)가 닫혀 있지 않습니다.`);
              }
            }
            if (vp.isMobile && route === '/methodology/') {
              await page.click('#mobile-menu-toggle');
              const menuMetrics = await page.evaluate(() => {
                const btn = document.getElementById('mobile-menu-toggle');
                const header = document.querySelector('header.site-header');
                const h1 = document.querySelector('h1');
                if (!btn || !header || !h1) return { ok: false, reason: 'missing element' };
                const hRect = header.getBoundingClientRect();
                const tRect = h1.getBoundingClientRect();
                return {
                  expanded: btn.getAttribute('aria-expanded') === 'true',
                  noOverlap: hRect.bottom <= tRect.top + 1
                };
              });
              if (!menuMetrics.expanded || !menuMetrics.noOverlap) {
                failures.push(`[${vp.label}] /methodology/ 모바일 메뉴 열림 시 <h1> 제목과 겹칩니다.`);
              }
            }
          }
        } catch (err) {
          failures.push(`[${vp.label}] ${route} 점검 예외: ${err?.message || String(err)}`);
        } finally {
          page.off('pageerror', onPageError);
          page.off('console', onConsole);
        }

        if (runtimeErrors.length > 0) {
          failures.push(`[${vp.label}] ${route} 콘솔 오류: ${runtimeErrors[0]}`);
        }
      }

      await context.close();
    }
  } finally {
    await browser.close();
  }

  return { ok: failures.length === 0, failures };
}

async function sendAlertWebhook(webhookUrl, text) {
  if (!isAllowedWebhookUrl(webhookUrl)) {
    console.warn('[WARN] Webhook URL is missing or not an allowlisted Discord/Slack HTTPS endpoint.');
    return false;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(webhookUrl.trim(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({ content: text, text })
    });
    if (!res.ok) {
      console.error(`[ERROR] Webhook delivery failed with HTTP ${res.status}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error(`[ERROR] Webhook delivery error: ${err?.message || String(err)}`);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function parseCliArgs(argv) {
  const args = new Set();
  const values = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--workflow' || token === '--run-url' || token === '--site-url') {
      values[token.slice(2)] = argv[i + 1] || '';
      i++;
    } else if (token.startsWith('--')) {
      args.add(token);
    }
  }
  return { args, values };
}

const isDirectCli =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectCli) {
  (async () => {
    const { args, values } = parseCliArgs(process.argv.slice(2));
    const siteUrl = (values['site-url'] || process.env.SITE_URL || DEFAULT_SITE_URL).replace(/\/$/, '');
    const runUrl = values['run-url'] || process.env.RUN_URL || '';
    const webhookUrl =
      process.env.ALERT_WEBHOOK_URL ||
      process.env.DISCORD_WEBHOOK_URL ||
      process.env.CEO_NOTIFY_WEBHOOK_URL ||
      '';

    if (args.has('--workflow-failure')) {
      const msg = buildKoreanAlertMessage({
        siteName: 'MoRMeter',
        siteUrl,
        failures: [],
        warnings: [],
        runUrl,
        workflowName: values.workflow || 'MoRMeter 일일 점검'
      });
      await sendAlertWebhook(webhookUrl, msg);
      process.exit(1);
    }

    const failures = [];
    const warnings = [];

    const audit = await runDataIntegrityAudit({ rootDir: ROOT_DIR });
    for (const err of audit.errors) failures.push(`[무결성] ${err}`);
    for (const warn of audit.warnings) warnings.push(`[갱신 주기] ${warn}`);

    const httpResult = await runHttpSuite(siteUrl);
    for (const err of httpResult.failures) failures.push(`[HTTP] ${err}`);

    if (args.has('--browser')) {
      const browserResult = await runBrowserSuite(siteUrl);
      for (const err of browserResult.failures) failures.push(`[브라우저] ${err}`);
    }

    if (failures.length === 0 && warnings.length === 0) {
      console.log(`[PASS] MoRMeter live monitor clean (${siteUrl}${args.has('--browser') ? ' + Chromium' : ''}).`);
      process.exit(0);
    }

    for (const w of warnings) console.warn(`[WARN] ${w}`);
    for (const f of failures) console.error(`[FAIL] ${f}`);

    if (args.has('--alert-on-fail') && (failures.length > 0 || warnings.length > 0)) {
      const msg = buildKoreanAlertMessage({
        siteName: 'MoRMeter',
        siteUrl,
        failures,
        warnings,
        runUrl
      });
      await sendAlertWebhook(webhookUrl, msg);
    }

    process.exit(failures.length > 0 ? 1 : 0);
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
