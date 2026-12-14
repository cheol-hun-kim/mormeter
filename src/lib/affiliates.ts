import affiliatesConfig from '../config/affiliates.json' with { type: 'json' };

export type PartnerKey = keyof typeof affiliatesConfig.partners;

export interface ResolvedPartner {
  key: PartnerKey;
  name: string;
  badge: string;
  commissionModel: string;
  ctaLabel: string;
  url: string;
}

function isAllowedPartnerUrl(candidate: string, allowedHosts: string[]): boolean {
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return false;
    return allowedHosts.some(
      (host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`)
    );
  } catch {
    return false;
  }
}

export function resolvePartner(key: PartnerKey): ResolvedPartner {
  const entry = affiliatesConfig.partners[key];
  const envName = entry.envVar;
  const envVal =
    typeof process !== 'undefined' && process.env ? process.env[envName] : undefined;

  const finalUrl =
    envVal && isAllowedPartnerUrl(envVal, entry.allowedHosts) ? envVal : entry.url;

  return {
    key,
    name: entry.name,
    badge: entry.badge,
    commissionModel: entry.commissionModel,
    ctaLabel: entry.ctaLabel,
    url: finalUrl
  };
}

export function getDisclosureText(): string {
  return affiliatesConfig.disclosureShort;
}
