import pricingData from '../data/mor-pricing.json' with { type: 'json' };

export type PayoutMode = 'local' | 'international';

export type MorPlatformId =
  | 'paddle'
  | 'polar'
  | 'creem'
  | 'dodo'
  | 'stripeManaged'
  | 'stripeDiy';

export interface MorTierSpec {
  id: string;
  name: string;
  fixedMonthlyUsd: number;
  basePct: number;
  fixedPerTxUsd: number;
}

export interface MorPlatformSpec {
  id: MorPlatformId;
  name: string;
  role: string;
  isMor: boolean;
  partnerKey: string;
  fixedMonthlyUsd: number;
  basePct: number;
  lsPromoBasePct?: number;
  fixedPerTxUsd: number;
  tiers?: MorTierSpec[];
  intlCardSurchargePct: number;
  fxSurchargePct: number;
  recurringAddPct: number;
  taxCalcPct: number;
  disputeFeeUsd: number;
  localPayoutFixedMonthlyUsd?: number;
  localPayoutPct?: number;
  localPayoutPerWithdrawalUsd?: number;
  localPayoutUnder1kUsd?: number;
  intlPayoutPct: number;
  intlPayoutMinUsd: number;
  intlPayoutFlatUsd?: number;
  summary: string;
}

export interface MorWorkloadInput {
  monthlyGrossUsd: number;
  averageOrderValueUsd: number;
  internationalSharePct: number;
  fxConversionSharePct: number;
  isRecurring: boolean;
  chargebackRatePct: number;
  includeDiyTaxOverhead: boolean;
  diyTaxOverheadMonthlyUsd: number;
  payoutMode: PayoutMode;
  useLemonSqueezyPromo?: boolean;
}

export interface MorPlatformResult {
  id: MorPlatformId;
  name: string;
  role: string;
  isMor: boolean;
  partnerKey: string;
  summary: string;
  recommendedTier: string;
  baseAndMorFeeUsd: number;
  intlAndFxFeeUsd: number;
  billingAndTaxFeeUsd: number;
  disputeFeeUsd: number;
  fixedAndPayoutFeeUsd: number;
  totalFeesMonthlyUsd: number;
  netTakeHomeMonthlyUsd: number;
  effectiveRatePct: number;
  annualFeesUsd: number;
  annualSavingsVsWorstUsd: number;
  savingsVsLemonSqueezyMonthlyUsd: number;
}

export interface MorComparisonSummary {
  input: MorWorkloadInput;
  transactionsPerMonth: number;
  disputeCountPerMonth: number;
  lemonSqueezyBaseline: {
    totalFeesMonthlyUsd: number;
    netTakeHomeMonthlyUsd: number;
    effectiveRatePct: number;
  };
  winner: MorPlatformResult;
  bestMorWinner: MorPlatformResult;
  mostExpensive: MorPlatformResult;
  results: MorPlatformResult[];
  lastVerified: string;
}

function clampFinite(value: unknown, fallback: number, min: number, max: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function sanitizeMorInput(raw: Partial<MorWorkloadInput>): MorWorkloadInput {
  const monthlyGrossUsd = roundMoney(clampFinite(raw.monthlyGrossUsd, 15000, 100, 50_000_000));
  const averageOrderValueUsd = roundMoney(
    clampFinite(raw.averageOrderValueUsd, 49, 1, Math.min(100_000, monthlyGrossUsd))
  );
  const internationalSharePct = round2(clampFinite(raw.internationalSharePct, 45, 0, 100));
  const fxConversionSharePct = round2(
    Math.min(internationalSharePct, clampFinite(raw.fxConversionSharePct, 25, 0, 100))
  );
  const isRecurring = raw.isRecurring === undefined ? true : Boolean(raw.isRecurring);
  const chargebackRatePct = round2(clampFinite(raw.chargebackRatePct, 0.2, 0, 5));
  const includeDiyTaxOverhead =
    raw.includeDiyTaxOverhead === undefined ? true : Boolean(raw.includeDiyTaxOverhead);
  const diyTaxOverheadMonthlyUsd = roundMoney(
    clampFinite(raw.diyTaxOverheadMonthlyUsd, 250, 0, 10_000)
  );
  const payoutMode: PayoutMode =
    raw.payoutMode === 'international' ? 'international' : 'local';
  const useLemonSqueezyPromo = Boolean(raw.useLemonSqueezyPromo);

  return {
    monthlyGrossUsd,
    averageOrderValueUsd,
    internationalSharePct,
    fxConversionSharePct,
    isRecurring,
    chargebackRatePct,
    includeDiyTaxOverhead,
    diyTaxOverheadMonthlyUsd,
    payoutMode,
    useLemonSqueezyPromo
  };
}

function computeTieredBreakdown(
  basePct: number,
  fixedPerTxUsd: number,
  fixedMonthlyUsd: number,
  spec: MorPlatformSpec,
  input: MorWorkloadInput,
  txCount: number,
  disputeCount: number
) {
  const gross = input.monthlyGrossUsd;
  const intlRatio = input.internationalSharePct / 100;
  const fxRatio = input.fxConversionSharePct / 100;

  const effectiveBasePct =
    spec.id === 'stripeManaged' && input.useLemonSqueezyPromo && spec.lsPromoBasePct
      ? spec.lsPromoBasePct
      : basePct;

  const baseAndMorFeeUsd = gross * effectiveBasePct + txCount * fixedPerTxUsd;
  const intlFeeUsd = gross * intlRatio * spec.intlCardSurchargePct;
  const fxFeeUsd = gross * fxRatio * spec.fxSurchargePct;
  const intlAndFxFeeUsd = intlFeeUsd + fxFeeUsd;

  const billingFeeUsd = input.isRecurring ? gross * spec.recurringAddPct : 0;
  const taxCalcFeeUsd = gross * spec.taxCalcPct;
  const billingAndTaxFeeUsd = billingFeeUsd + taxCalcFeeUsd;

  const disputeFeeUsd = disputeCount * spec.disputeFeeUsd;

  const withdrawableUsd = Math.max(
    0,
    gross - baseAndMorFeeUsd - intlAndFxFeeUsd - billingAndTaxFeeUsd - disputeFeeUsd - fixedMonthlyUsd
  );

  let payoutTransferFeeUsd = 0;
  if (withdrawableUsd > 0) {
    if (input.payoutMode === 'local') {
      const pctFee = spec.localPayoutPct ? withdrawableUsd * spec.localPayoutPct : 0;
      const under1kFee =
        spec.localPayoutUnder1kUsd && withdrawableUsd < 1000 ? spec.localPayoutUnder1kUsd : 0;
      payoutTransferFeeUsd =
        (spec.localPayoutFixedMonthlyUsd || 0) +
        (spec.localPayoutPerWithdrawalUsd || 0) +
        pctFee +
        under1kFee;
    } else {
      const flatWire = spec.intlPayoutFlatUsd || 0;
      const pctWire =
        spec.intlPayoutPct > 0
          ? Math.max(spec.intlPayoutMinUsd, withdrawableUsd * spec.intlPayoutPct)
          : 0;
      payoutTransferFeeUsd = flatWire + pctWire;
    }
  }

  const diyTaxOpsUsd =
    !spec.isMor && input.includeDiyTaxOverhead ? input.diyTaxOverheadMonthlyUsd : 0;

  const fixedAndPayoutFeeUsd = fixedMonthlyUsd + payoutTransferFeeUsd + diyTaxOpsUsd;
  const totalFeesMonthlyUsd =
    baseAndMorFeeUsd +
    intlAndFxFeeUsd +
    billingAndTaxFeeUsd +
    disputeFeeUsd +
    fixedAndPayoutFeeUsd;

  return {
    baseAndMorFeeUsd: roundMoney(baseAndMorFeeUsd),
    intlAndFxFeeUsd: roundMoney(intlAndFxFeeUsd),
    billingAndTaxFeeUsd: roundMoney(billingAndTaxFeeUsd),
    disputeFeeUsd: roundMoney(disputeFeeUsd),
    fixedAndPayoutFeeUsd: roundMoney(fixedAndPayoutFeeUsd),
    totalFeesMonthlyUsd: roundMoney(totalFeesMonthlyUsd)
  };
}

export function calculateMorCosts(rawInput: Partial<MorWorkloadInput>): MorComparisonSummary {
  const input = sanitizeMorInput(rawInput);
  const txCount = Math.max(1, Math.round(input.monthlyGrossUsd / input.averageOrderValueUsd));
  const disputeCount = Math.round(((txCount * input.chargebackRatePct) / 100) * 100) / 100;

  // Lemon Squeezy Legacy Reference Baseline (Sunsetting 2027-03-31)
  const lsSpec = pricingData.lemonSqueezyLegacy;
  const lsBase = input.monthlyGrossUsd * lsSpec.basePct + txCount * lsSpec.fixedPerTxUsd;
  const lsIntl =
    input.monthlyGrossUsd * (input.internationalSharePct / 100) * lsSpec.intlCardSurchargePct;
  const lsSub = input.isRecurring ? input.monthlyGrossUsd * lsSpec.recurringAddPct : 0;
  const lsDisputes = disputeCount * lsSpec.disputeFeeUsd;
  const lsPayout =
    input.payoutMode === 'international'
      ? Math.max(0, input.monthlyGrossUsd - lsBase - lsIntl - lsSub - lsDisputes) * lsSpec.intlPayoutPct
      : 0;
  const lsTotalFees = roundMoney(lsBase + lsIntl + lsSub + lsDisputes + lsPayout);
  const lsNetTakeHome = roundMoney(Math.max(0, input.monthlyGrossUsd - lsTotalFees));
  const lsEffectivePct =
    input.monthlyGrossUsd > 0 ? round2((lsTotalFees / input.monthlyGrossUsd) * 100) : 0;

  const prelim: MorPlatformResult[] = (pricingData.platforms as MorPlatformSpec[]).map((spec) => {
    let chosenTierName =
      spec.id === 'stripeManaged' && input.useLemonSqueezyPromo
        ? 'LS Migration Promo'
        : spec.fixedMonthlyUsd > 0
          ? `$${spec.fixedMonthlyUsd}/mo`
          : 'Standard';
    let bestBreakdown = computeTieredBreakdown(
      spec.basePct,
      spec.fixedPerTxUsd,
      spec.fixedMonthlyUsd,
      spec,
      input,
      txCount,
      disputeCount
    );

    if (Array.isArray(spec.tiers) && spec.tiers.length > 0) {
      let bestTier = spec.tiers[0];
      bestBreakdown = computeTieredBreakdown(
        bestTier.basePct,
        bestTier.fixedPerTxUsd,
        bestTier.fixedMonthlyUsd,
        spec,
        input,
        txCount,
        disputeCount
      );
      chosenTierName = bestTier.name;

      for (const tier of spec.tiers.slice(1)) {
        const candidate = computeTieredBreakdown(
          tier.basePct,
          tier.fixedPerTxUsd,
          tier.fixedMonthlyUsd,
          spec,
          input,
          txCount,
          disputeCount
        );
        if (candidate.totalFeesMonthlyUsd < bestBreakdown.totalFeesMonthlyUsd) {
          bestBreakdown = candidate;
          chosenTierName = tier.name;
        }
      }
    }

    const netTakeHomeMonthlyUsd = roundMoney(
      Math.max(0, input.monthlyGrossUsd - bestBreakdown.totalFeesMonthlyUsd)
    );
    const effectiveRatePct =
      input.monthlyGrossUsd > 0
        ? round2((bestBreakdown.totalFeesMonthlyUsd / input.monthlyGrossUsd) * 100)
        : 0;

    return {
      id: spec.id,
      name: spec.name,
      role: spec.role,
      isMor: spec.isMor,
      partnerKey: spec.partnerKey,
      summary: spec.summary,
      recommendedTier: chosenTierName,
      ...bestBreakdown,
      netTakeHomeMonthlyUsd,
      effectiveRatePct,
      annualFeesUsd: roundMoney(bestBreakdown.totalFeesMonthlyUsd * 12),
      annualSavingsVsWorstUsd: 0,
      savingsVsLemonSqueezyMonthlyUsd: roundMoney(lsTotalFees - bestBreakdown.totalFeesMonthlyUsd)
    };
  });

  prelim.sort((a, b) => a.totalFeesMonthlyUsd - b.totalFeesMonthlyUsd);
  const mostExpensive = prelim[prelim.length - 1];

  const results = prelim.map((r) => ({
    ...r,
    annualSavingsVsWorstUsd: roundMoney((mostExpensive.totalFeesMonthlyUsd - r.totalFeesMonthlyUsd) * 12)
  }));

  const winner = results[0];
  const bestMorWinner = results.find((r) => r.isMor) || results[0];

  return {
    input,
    transactionsPerMonth: txCount,
    disputeCountPerMonth: disputeCount,
    lemonSqueezyBaseline: {
      totalFeesMonthlyUsd: lsTotalFees,
      netTakeHomeMonthlyUsd: lsNetTakeHome,
      effectiveRatePct: lsEffectivePct
    },
    winner,
    bestMorWinner,
    mostExpensive,
    results,
    lastVerified: pricingData.lastVerified
  };
}
