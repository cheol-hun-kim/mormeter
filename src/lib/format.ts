export function formatUsd(amount: number, decimals?: number): string {
  if (!Number.isFinite(amount)) return '$0';
  const abs = Math.abs(amount);
  const digits = decimals !== undefined ? decimals : abs >= 100 ? 0 : 2;
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  }).format(abs);
  return amount < 0 ? `-$${formatted}` : `$${formatted}`;
}

export function formatSignedUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount === 0) return '$0';
  return amount > 0 ? `+${formatUsd(amount)}` : formatUsd(amount);
}

export function formatPct(pct: number, decimals = 2): string {
  if (!Number.isFinite(pct)) return '0.00%';
  return `${pct.toFixed(decimals)}%`;
}

export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return new Intl.NumberFormat('en-US').format(Math.round(n));
}
