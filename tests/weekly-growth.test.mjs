import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildKoreanCeoReport,
  isAllowedWebhookUrl,
  selectNextBacklogScenarios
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

test('buildKoreanCeoReport formats 6 clean lines without emojis', () => {
  const text = buildKoreanCeoReport({
    dateIso: '2026-12-14',
    liveChecksOk: 5,
    liveChecksTotal: 5,
    integrityOk: true,
    integrityChecksCount: 6,
    integrityWarnings: [],
    totalPages: 20,
    promotedCount: 2,
    remainingBacklogCount: 8,
    clicks14d: 12,
    subscribersCount: 3,
    siteUrl: 'https://mormeter.com'
  });
  assert.ok(text.includes('[MoRMeter 2호 주간 CEO 보고서]'));
  assert.ok(text.includes('제휴 클릭 12건 / 이메일 구독 3명'));
  assert.equal(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(text), false);
});
