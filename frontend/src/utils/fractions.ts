const UNICODE_FRACTIONS: Record<string, number> = {
  '½': 1 / 2,
  '⅓': 1 / 3,
  '⅔': 2 / 3,
  '¼': 1 / 4,
  '¾': 3 / 4,
  '⅕': 1 / 5,
  '⅖': 2 / 5,
  '⅗': 3 / 5,
  '⅘': 4 / 5,
  '⅙': 1 / 6,
  '⅚': 5 / 6,
  '⅛': 1 / 8,
  '⅜': 3 / 8,
  '⅝': 5 / 8,
  '⅞': 7 / 8,
};

const UNICODE_FRACTION_CHARS = Object.keys(UNICODE_FRACTIONS).join('');
const UNICODE_MIXED_RE = new RegExp(`^(?:(\\d+)\\s*)?([${UNICODE_FRACTION_CHARS}])$`);
const MIXED_FRACTION_RE = /^(\d+)\s+(\d+)\s*\/\s*(\d+)$/;
const SIMPLE_FRACTION_RE = /^(\d+)\s*\/\s*(\d+)$/;
const DECIMAL_RE = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

function isValidPositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/**
 * Parse a positive quantity string supporting integers, decimals,
 * simple fractions ("1/2"), mixed numbers ("1 1/2"), and Unicode fractions ("½", "1½").
 * Returns null for zero, negative numbers, division by zero, or invalid input.
 */
export function parseFraction(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  // Reject any explicit sign characters up front.
  if (trimmed.startsWith('-') || trimmed.startsWith('+')) {
    return null;
  }

  // Unicode fraction or whole number + Unicode fraction (e.g. "½", "1½", "1 ½").
  const unicodeMatch = UNICODE_MIXED_RE.exec(trimmed);
  if (unicodeMatch) {
    const whole = unicodeMatch[1] ? Number(unicodeMatch[1]) : 0;
    const frac = UNICODE_FRACTIONS[unicodeMatch[2]];
    const total = whole + frac;
    return isValidPositive(total) ? total : null;
  }

  // Mixed ASCII fraction (e.g. "1 1/2", "2 3/4").
  const mixedMatch = MIXED_FRACTION_RE.exec(trimmed);
  if (mixedMatch) {
    const whole = Number(mixedMatch[1]);
    const numerator = Number(mixedMatch[2]);
    const denominator = Number(mixedMatch[3]);
    if (denominator === 0) {
      return null;
    }
    const total = whole + numerator / denominator;
    return isValidPositive(total) ? total : null;
  }

  // Simple ASCII fraction (e.g. "1/2", "3/4").
  const simpleMatch = SIMPLE_FRACTION_RE.exec(trimmed);
  if (simpleMatch) {
    const numerator = Number(simpleMatch[1]);
    const denominator = Number(simpleMatch[2]);
    if (denominator === 0) {
      return null;
    }
    const total = numerator / denominator;
    return isValidPositive(total) ? total : null;
  }

  // Integer or decimal (e.g. "2", "0.5", ".25").
  if (DECIMAL_RE.test(trimmed)) {
    const value = Number(trimmed);
    return isValidPositive(value) ? value : null;
  }

  return null;
}

/**
 * Format a numeric quantity concisely (e.g. 0.5, 1, 1.25, 1.33).
 */
export function formatQuantity(value: number): string {
  if (!Number.isFinite(value) || value === 0) {
    return '0';
  }
  const abs = Math.abs(value);
  const decimals = abs < 0.01 ? 3 : 2;
  const rounded = Number(value.toFixed(decimals));
  if (rounded === 0) {
    return '0';
  }
  return rounded.toString();
}

/**
 * Returns true if the string uses fraction syntax (slash or Unicode fraction).
 */
export function isFractionSyntax(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.includes('/')) return true;
  for (const ch of trimmed) {
    if (ch in UNICODE_FRACTIONS) {
      return true;
    }
  }
  return false;
}
