/**
 * Safe decimal arithmetic for money columns stored as decimal strings.
 * Uses integer-piaster math to avoid IEEE 754 rounding.
 */

/**
 * Convert a decimal string (or number) to integer subunits (piasters).
 * "1234.56" → 123456. Avoids floating point for addition/comparison.
 */
export function toSubunit(v: string | number | null | undefined, scale = 2): number {
  const s = String(v ?? "0");
  const negative = s.startsWith("-");
  const abs = negative ? s.slice(1) : s;
  const [whole = "0", frac = ""] = abs.split(".");
  const paddedFrac = frac.padEnd(scale, "0").slice(0, scale);
  const result = parseInt(whole, 10) * Math.pow(10, scale) + parseInt(paddedFrac || "0", 10);
  return negative ? -result : result;
}

/**
 * Convert integer subunits back to a decimal string.
 * 123456 → "1234.56"
 */
export function fromSubunit(subunits: number, scale = 2): string {
  const sign = subunits < 0 ? "-" : "";
  const abs = Math.abs(subunits);
  const factor = Math.pow(10, scale);
  const whole = Math.floor(abs / factor);
  const frac = String(abs % factor).padStart(scale, "0");
  return `${sign}${whole}.${frac}`;
}

/**
 * For display-only contexts where sub-piaster rounding is acceptable.
 * Dashboard totals, chart data, non-financial comparisons.
 */
export function decimalToNumber(v: string | number | null | undefined): number {
  return Number(String(v ?? "0")) || 0;
}
