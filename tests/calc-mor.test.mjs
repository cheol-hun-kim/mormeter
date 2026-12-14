import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateMorCosts, sanitizeMorInput } from '../src/lib/calc-mor.ts';

test('Polar.sh automatically selects optimal tier as MRR scales from $1K to $100K', () => {
  const tierFor = (gross) => {
    const res = calculateMorCosts({
      monthlyGrossUsd: gross,
      averageOrderValueUsd: 50,
      internationalSharePct: 20,
      fxConversionSharePct: 0,
      isRecurring: true,
      chargebackRatePct: 0,
      includeDiyTaxOverhead: true
    });
    return res.results.find((r) => r.id === 'polar')?.recommendedTier;
  };

  assert.equal(tierFor(1000), 'Starter');
  assert.equal(tierFor(5000), 'Pro ($20/mo)');
  assert.equal(tierFor(30000), 'Growth ($100/mo)');
  assert.equal(tierFor(120000), 'Scale ($400/mo)');
});

test('Micro-ticket $9 AOV lifts Paddle effective rate above 10.5% due to $0.50 fixed fee', () => {
  const summary = calculateMorCosts({
    monthlyGrossUsd: 1800,
    averageOrderValueUsd: 9,
    internationalSharePct: 40,
    fxConversionSharePct: 20,
    isRecurring: true,
    chargebackRatePct: 0,
    includeDiyTaxOverhead: true
  });

  const paddle = summary.results.find((r) => r.id === 'paddle');
  const creem = summary.results.find((r) => r.id === 'creem');
  assert.ok(paddle);
  assert.ok(creem);
  assert.ok(paddle.effectiveRatePct > 10.5);
  assert.ok(creem.totalFeesMonthlyUsd < paddle.totalFeesMonthlyUsd);
});

test('75% international card share makes Creem beat Polar by avoiding +1.5% cross-border markup', () => {
  const highIntl = calculateMorCosts({
    monthlyGrossUsd: 20000,
    averageOrderValueUsd: 49,
    internationalSharePct: 75,
    fxConversionSharePct: 50,
    isRecurring: true,
    chargebackRatePct: 0.2,
    includeDiyTaxOverhead: true,
    payoutMode: 'local'
  });

  const creem = highIntl.results.find((r) => r.id === 'creem');
  const polar = highIntl.results.find((r) => r.id === 'polar');
  assert.ok(creem && polar);
  assert.ok(creem.totalFeesMonthlyUsd < polar.totalFeesMonthlyUsd);
  assert.equal(creem.intlAndFxFeeUsd, 0);
  assert.ok(polar.intlAndFxFeeUsd > 200);
});

test('Stripe DIY tax overhead toggle accurately separates software processor fees from CPA compliance overhead', () => {
  const withCpa = calculateMorCosts({
    monthlyGrossUsd: 10000,
    averageOrderValueUsd: 49,
    internationalSharePct: 40,
    fxConversionSharePct: 25,
    isRecurring: true,
    chargebackRatePct: 0.2,
    includeDiyTaxOverhead: true,
    diyTaxOverheadMonthlyUsd: 300
  });
  const withoutCpa = calculateMorCosts({
    monthlyGrossUsd: 10000,
    averageOrderValueUsd: 49,
    internationalSharePct: 40,
    fxConversionSharePct: 25,
    isRecurring: true,
    chargebackRatePct: 0.2,
    includeDiyTaxOverhead: false,
    diyTaxOverheadMonthlyUsd: 300
  });

  const diyWith = withCpa.results.find((r) => r.id === 'stripeDiy');
  const diyWithout = withoutCpa.results.find((r) => r.id === 'stripeDiy');
  assert.ok(diyWith && diyWithout);
  assert.equal(Math.round((diyWith.totalFeesMonthlyUsd - diyWithout.totalFeesMonthlyUsd) * 100) / 100, 300);
});

test('Lemon Squeezy baseline calculates positive savings when migrating to Creem and sanitizes invalid inputs', () => {
  const summary = calculateMorCosts({
    monthlyGrossUsd: 15000,
    averageOrderValueUsd: 39,
    internationalSharePct: 50,
    isRecurring: true,
    chargebackRatePct: 0.2
  });
  const creem = summary.results.find((r) => r.id === 'creem');
  assert.ok(creem);
  assert.ok(creem.savingsVsLemonSqueezyMonthlyUsd > 200);
  assert.ok(summary.lemonSqueezyBaseline.effectiveRatePct > creem.effectiveRatePct);

  const sanitized = sanitizeMorInput({
    monthlyGrossUsd: Number.NaN,
    averageOrderValueUsd: -10,
    internationalSharePct: 400,
    payoutMode: 'local'
  });
  assert.equal(sanitized.monthlyGrossUsd, 15000);
  assert.equal(sanitized.averageOrderValueUsd, 1);
  assert.equal(sanitized.internationalSharePct, 100);
});

test('Clamps FX share to international card share and blocks payout fees on zero withdrawable balance', () => {
  const sanitized = sanitizeMorInput({
    internationalSharePct: 10,
    fxConversionSharePct: 90
  });
  assert.equal(sanitized.fxConversionSharePct, 10);

  const extreme = calculateMorCosts({
    monthlyGrossUsd: 100,
    averageOrderValueUsd: 1,
    chargebackRatePct: 5,
    payoutMode: 'international'
  });
  const creem = extreme.results.find((r) => r.id === 'creem');
  assert.ok(creem);
  assert.equal(creem.netTakeHomeMonthlyUsd, 0);
  assert.ok(creem.fixedAndPayoutFeeUsd < 10);
});

test('Models Dodo $25 SWIFT flat wire and Stripe Managed 1.5% LS migration promo accurately', () => {
  const dodoSwift = calculateMorCosts({
    monthlyGrossUsd: 15000,
    averageOrderValueUsd: 49,
    internationalSharePct: 50,
    fxConversionSharePct: 25,
    payoutMode: 'international'
  }).results.find((r) => r.id === 'dodo');
  assert.ok(dodoSwift);
  assert.equal(dodoSwift.fixedAndPayoutFeeUsd, 25);

  const stripeRegular = calculateMorCosts({
    monthlyGrossUsd: 20000,
    useLemonSqueezyPromo: false
  }).results.find((r) => r.id === 'stripeManaged');
  const stripePromo = calculateMorCosts({
    monthlyGrossUsd: 20000,
    useLemonSqueezyPromo: true
  }).results.find((r) => r.id === 'stripeManaged');
  assert.ok(stripeRegular && stripePromo);
  assert.equal(Math.round((stripeRegular.totalFeesMonthlyUsd - stripePromo.totalFeesMonthlyUsd) * 100) / 100, 400);
});
