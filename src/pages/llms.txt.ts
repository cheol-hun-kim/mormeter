import type { APIRoute } from 'astro';
import pricingData from '../data/mor-pricing.json';
import comparisonsData from '../data/mor-comparisons.json';
import scenariosData from '../data/mor-scenarios.json';

export const GET: APIRoute = () => {
  const lines: string[] = [
    '# MoRMeter (mormeter.com)',
    '> Verified Global SaaS Payment & Merchant of Record (MoR) Fee Calculator',
    `> Fee schedules verified: ${pricingData.lastVerified}`,
    `> Lemon Squeezy shutdown date tracked: ${pricingData.lemonSqueezySunsetDate}`,
    '',
    '## Core Calculators',
    '- https://mormeter.com/ — Unified Global MoR & Lemon Squeezy Migration Workbench',
    '- https://mormeter.com/mor-calculator/ — Full 6-Platform MoR Fee TCO Calculator',
    '- https://mormeter.com/lemon-squeezy-migration/ — Lemon Squeezy Sunset (March 31, 2027) Migration Cost Calculator',
    '- https://mormeter.com/methodology/ — Exact Fee Formulas & International Surcharge Rules',
    '',
    '## Modeled 2026 Fee Schedules (USD)',
    ...pricingData.platforms.map((p) => `- ${p.name} (${p.role}): ${p.summary}`),
    '',
    '## Head-to-Head Comparisons',
    ...comparisonsData.pairs.map((p) => `- https://mormeter.com/compare/${p.slug}/ — ${p.title}`),
    '',
    '## SaaS Revenue Scenarios',
    ...scenariosData.scenarios.map((s) => `- https://mormeter.com/scenarios/${s.slug}/ — ${s.title}`)
  ];

  return new Response(lines.join('\n'), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8'
    }
  });
};
