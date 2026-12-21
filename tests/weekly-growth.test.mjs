import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildKoreanCeoReport,
  isAllowedWebhookUrl,
  selectNextBacklogScenarios,
  summarizeGscRows
} from '../scripts/weekly-growth-agent.mjs';

test('selectNextBacklogScenarios respects maxPromote cap and skips existing slugs', () => {
  const active = [{ slug: 'existing-one' }];
  const backlog = [
    { slug: 'existing-one' },
    { slug: 'new-one' },
    { slug: 'new-two' },
    { slug: 'new-three' }
  ];
  const { picked, remaining } = selectNextBacklogScenarios(active, backlog, 2);
  assert.deepEqual(picked.map((x) => x.slug), ['new-one', 'new-two']);
  assert.deepEqual(remaining.map((x) => x.slug), ['new-three']);
});

test('isAllowedWebhookUrl permits Discord and Slack HTTPS webhooks and blocks others', () => {
  assert.equal(isAllowedWebhookUrl('https://discord.com/api/webhooks/123/abc'), true);
  assert.equal(isAllowedWebhookUrl('https://hooks.slack.com/services/T/B/X'), true);
  assert.equal(isAllowedWebhookUrl('http://discord.com/api/webhooks/123/abc'), false);
  assert.equal(isAllowedWebhookUrl('https://evil.example.com/hook'), false);
});

test('summarizeGscRows totals impressions/clicks, calculates CTR, and selects top query', () => {
  const empty = summarizeGscRows([]);
  assert.deepEqual(empty, { impressions28d: 0, clicks28d: 0, ctrPct: 0, topQuery: null });

  const stats = summarizeGscRows([
    { keys: ['paddle vs polar'], impressions: 40, clicks: 2 },
    { keys: ['lemon squeezy alternative'], impressions: 160, clicks: 8 }
  ]);
  assert.equal(stats.impressions28d, 200);
  assert.equal(stats.clicks28d, 10);
  assert.equal(stats.ctrPct, 5);
  assert.deepEqual(stats.topQuery, { query: 'lemon squeezy alternative', impressions: 160, clicks: 8 });
});

test('buildKoreanCeoReport formats 7 clean lines with GSC states and zero emojis', () => {
  const base = {
    dateIso: '2026-12-21',
    liveChecksOk: 9,
    liveChecksTotal: 9,
    integrityOk: true,
    integrityChecksCount: 6,
    integrityWarnings: [],
    totalPages: 24,
    promotedCount: 2,
    remainingBacklogCount: 6,
    clicks14d: 12,
    subscribersCount: 3,
    siteUrl: 'https://mormeter.com'
  };

  const connected = buildKoreanCeoReport({
    ...base,
    gsc: {
      configured: true,
      impressions28d: 120,
      clicks28d: 6,
      ctrPct: 5,
      topQuery: { query: 'paddle vs polar', impressions: 45, clicks: 3 },
      warning: null
    }
  });
  assert.ok(connected.includes('[MoRMeter 2호 주간 CEO 보고서]'));
  assert.ok(connected.includes('4. 구글 검색 (최근 28일): 노출 120회 / 클릭 6회 (클릭률 5%) · 상위 검색어 "paddle vs polar"(45회)'));
  assert.ok(connected.includes('5. 수익 & 구독 (최근 14일): 제휴 클릭 12건 / 이메일 구독 3명'));
  assert.equal(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(connected), false);

  const unconfigured = buildKoreanCeoReport({ ...base, gsc: null });
  assert.ok(unconfigured.includes('4. 구글 검색 (최근 28일): 미연동'));
  assert.equal(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(unconfigured), false);

  const errored = buildKoreanCeoReport({
    ...base,
    gsc: { configured: true, impressions28d: 0, clicks28d: 0, ctrPct: 0, topQuery: null, warning: 'GSC OAuth HTTP 403' }
  });
  assert.ok(errored.includes('4. 구글 검색 (최근 28일): 조회 오류 (GSC OAuth HTTP 403)'));
  assert.equal(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(errored), false);
});
