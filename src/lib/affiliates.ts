import affiliatesConfig from '../config/affiliates.json' with { type: 'json' };

export type PartnerKey = keyof typeof affiliatesConfig.partners;

export interface ResolvedPartner {
  key: PartnerKey;
  name: string;
  badge: string;
  commissionModel: string;
  ctaLabel: string;
  url: string;
  isMonetized: boolean;
}

const VERIFIED_TRACKER_HOSTS = [
  'partnerstack.com',
  'grsm.io',
  'dub.sh',
  'tolt.io',
  'getrewardful.com'
];

function isAllowedPartnerUrl(candidate: string, allowedHosts: string[]): boolean {
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return false;
    const pool = [...allowedHosts, ...VERIFIED_TRACKER_HOSTS];
    return pool.some(
      (host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`)
    );
  } catch {
    return false;
  }
}

export function resolvePartner(key: PartnerKey): ResolvedPartner {
  const entry = affiliatesConfig.partners[key];
  const envName = entry.envVar;
  const metaEnv =
    typeof import.meta !== 'undefined' && (import.meta as { env?: Record<string, string> }).env
      ? (import.meta as { env?: Record<string, string> }).env?.[envName]
      : undefined;
  const procEnv =
    typeof process !== 'undefined' && process.env ? process.env[envName] : undefined;
  const envVal = metaEnv || procEnv;

  const hasValidEnvOverride = Boolean(envVal && isAllowedPartnerUrl(envVal, entry.allowedHosts));
  const finalUrl = hasValidEnvOverride ? (envVal as string) : entry.url;
  const parsedFinal = new URL(finalUrl);
  const isMonetized = hasValidEnvOverride || parsedFinal.search.length > 1;

  return {
    key,
    name: entry.name,
    badge: entry.badge,
    commissionModel: entry.commissionModel,
    ctaLabel: entry.ctaLabel,
    url: finalUrl,
    isMonetized
  };
}

export function getDisclosureText(): string {
  return affiliatesConfig.disclosureShort;
}
