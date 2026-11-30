import { CurrencyCode } from '../engine/types.ts';

const CURRENCY_CONFIG: Record<CurrencyCode, { symbol: string; locale: string; multiplier: number }> = {
  ZAR: { symbol: 'R', locale: 'en-ZA', multiplier: 1 },
  USD: { symbol: '$', locale: 'en-US', multiplier: 0.055 },
  EUR: { symbol: '€', locale: 'en-IE', multiplier: 0.051 },
  GBP: { symbol: '£', locale: 'en-GB', multiplier: 0.043 },
};

export function getCurrencySymbol(currency: CurrencyCode = 'ZAR'): string {
  return CURRENCY_CONFIG[currency]?.symbol ?? 'R';
}

export function formatMoney(
  amountZar: number,
  currency: CurrencyCode = 'ZAR',
  decimals = 0,
): string {
  const cfg = CURRENCY_CONFIG[currency] ?? CURRENCY_CONFIG.ZAR;
  const converted = amountZar * cfg.multiplier;
  const absFormatted = Math.abs(converted).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return converted < 0 ? `-${cfg.symbol}${absFormatted}` : `${cfg.symbol}${absFormatted}`;
}

export function formatPct(val: number, decimals = 1): string {
  return `${val.toFixed(decimals)}%`;
}

export function formatCompactDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}
