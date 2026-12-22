import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAllowedWebhookUrl,
  evaluateHttpChecks,
  buildKoreanAlertMessage
} from '../scripts/live-monitor.mjs';

function makeHealthyPages() {
  return [
    { path: '/', status: 200, body: '<html><meta property="og:image" content="https://mormeter.com/og-image.png"><h1>MoR</h1><div class="kpi-strip">KPI</div></html>' },
    { path: '/og-image.png', status: 200, contentType: 'image/png', byteLength: 11551, body: '' },
    { path: '/mor-calculator/', status: 200, body: '<h1>MoR Calc</h1>' },
    { path: '/lemon-squeezy-migration/', status: 200, body: '<h1>Migration</h1>' },
    { path: '/compare/paddle-vs-polar/', status: 200, body: '<h1>Paddle vs Polar.sh</h1><div>Head-to-Head</div>' },
    { path: '/scenarios/indie-saas-10k-mrr-global-vat/', status: 200, body: '<h1>Scenario</h1>' },
    { path: '/methodology/', status: 200, body: '<h1>Methodology</h1><p>Stripe Managed Payments: +0.7%</p>' },
    { path: '/privacy/', status: 200, body: '<h1>Privacy Policy</h1>' },
    { path: '/terms/', status: 200, body: '<h1>Terms of Use</h1>' },
    { path: '/nonexistent-monitor-404-check', status: 404, body: '<h1>404 - MoRMeter</h1>' }
  ];
}

test('isAllowedWebhookUrl permits only Discord and Slack HTTPS webhooks', () => {
  assert.equal(isAllowedWebhookUrl('https://discord.com/api/webhooks/123456/abcdef'), true);
  assert.equal(isAllowedWebhookUrl('https://hooks.slack.com/services/T000/B000/XXXX'), true);
  assert.equal(isAllowedWebhookUrl('http://discord.com/api/webhooks/123/abc'), false);
  assert.equal(isAllowedWebhookUrl('https://evil.example.org/webhook'), false);
  assert.equal(isAllowedWebhookUrl('http://localhost:3000/hook'), false);
});

test('evaluateHttpChecks passes clean MoRMeter fixture and catches regressions', () => {
  const clean = evaluateHttpChecks(makeHealthyPages());
  assert.equal(clean.ok, true);
  assert.equal(clean.failures.length, 0);

  const compactHero = makeHealthyPages().map((p) => ({ ...p }));
  compactHero[0].body = '<html><meta property="og:image" content="https://mormeter.com/og-image.png"><h1>MoR</h1><section id="mor-calc"></section></html>';
  const compactRes = evaluateHttpChecks(compactHero);
  assert.equal(compactRes.ok, true);
  assert.equal(compactRes.failures.length, 0);

  const missingH1 = makeHealthyPages().map((p) => ({ ...p }));
  missingH1[0].body = '<html><meta property="og:image" content="https://mormeter.com/og-image.png"><p>No heading</p></html>';
  assert.equal(evaluateHttpChecks(missingH1).ok, false);

  const broken = makeHealthyPages().map((p) => ({ ...p }));
  broken[0].body = '<div class="kpi-strip">KPI</div><h1>Late</h1><p>NaN</p>';
  broken[6].body = '<h1>Methodology</h1><span>StripeManaged:</span>';
  broken[9].status = 200;

  const res = evaluateHttpChecks(broken);
  assert.equal(res.ok, false);
  assert.equal(res.failures.length >= 4, true);
});

test('buildKoreanAlertMessage formats concise Korean alert under Discord limit', () => {
  const text = buildKoreanAlertMessage({
    siteName: 'MoRMeter',
    siteUrl: 'https://mormeter.com',
    failures: ['모바일(390px) 메뉴 열림 시 <h1> 제목과 겹칩니다.'],
    warnings: ['수동 요금표 확인 46일 경과'],
    runUrl: 'https://github.com/cheol-hun-kim/mormeter/actions/runs/1'
  });
  assert.match(text, /MoRMeter 일일 점검 경보/);
  assert.match(text, /모바일\(390px\)/);
  assert.equal(text.length <= 1900, true);
  assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(text), false);
});
