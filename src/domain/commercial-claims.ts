/**
 * #318 / #320: prices and discounts stated in a reply, checked against the turn's evidence
 * before an automatic send. The extractor errs towards finding a claim: a false positive
 * holds a reply for the owner, a false negative sends a wrong price.
 */
export interface CommercialClaim {
  kind: 'amount' | 'percent';
  /** Amounts in major units (5000 for 5,000 EGP); percents as 0 to 100. */
  value: number;
  /** ISO code when the reply names a currency next to the amount. */
  currency?: string;
  /** The words in the reply that state the claim, for the owner to see. */
  text: string;
}

export interface ClaimEvidence {
  amounts: Array<{ value: number; currency: string }>;
  percents: number[];
}

const NUMBER = /(\d{1,3}(?:[,٬]\d{3})+|\d+)(?:[.٫](\d+))?/g;
const MULTIPLIER = /^\s*(k|K|ألف|الف|آلاف|الاف|ألاف|مليون|ملايين)(?![\p{L}\p{N}])/u;
const PERCENT_AFTER = /^\s*(?:%|٪|في\s*ال(?:مية|مئة|مائة|ميه)|بالمية)/u;
/** Currency words and codes, longest first, with the ISO code each one means. */
const CURRENCIES: Array<[RegExp, string]> = [
  [/^(?:جنيه(?:ات|ا)?|جنية|ج\.م|جم|ج|EGP|L\.?E)/iu, 'EGP'],
  [/^(?:ريال(?:ات)?\s*قطري|ر\.ق|QAR)/iu, 'QAR'],
  [/^(?:ريال(?:ات)?|ر\.س|SAR)/iu, 'SAR'],
  [/^(?:دراهم|درهم|AED)/iu, 'AED'],
  [/^(?:دولار(?:ات)?|USD|\$)/iu, 'USD'],
];
const CURRENCY_BEFORE = /(\$|EGP|SAR|AED|QAR|USD)\s*$/iu;
const PRICE_WORD_BEFORE = /(?:بكام|بسعر|سعر\S*|السعر|الإجمالي|الاجمالي|الصافي|التكلفة|(?:^|\s)بـ?|price|total|cost)\s*[:：]?\s*$/iu;
const DISCOUNT_WORD_BEFORE = /(?:خصم|تخفيض|discount)(?:\s+(?:بنسبة|قدره|قيمته|حوالي|of))?\s*$/iu;
const WORD_END = /^(?![\p{L}\p{N}])/u;

/** The currency named right after an amount, as an ISO code and the matched length. */
function currencyAfter(rest: string): { code: string; length: number } | undefined {
  const lead = /^\s*/.exec(rest)?.[0].length ?? 0;
  for (const [pattern, code] of CURRENCIES) {
    const match = pattern.exec(rest.slice(lead));
    if (match && WORD_END.test(rest.slice(lead + match[0].length))) return { code, length: lead + match[0].length };
  }
  return undefined;
}

function currencyCode(token: string): string {
  return CURRENCIES.find(([pattern]) => pattern.test(token))?.[1] ?? token.toUpperCase();
}
const BEFORE_WINDOW = 16;

const MULTIPLIER_VALUE: Record<string, number> = {
  k: 1_000, K: 1_000, ألف: 1_000, الف: 1_000, آلاف: 1_000, الاف: 1_000, ألاف: 1_000, مليون: 1_000_000, ملايين: 1_000_000,
};

/** Arabic-Indic and Persian digits become ASCII; each is one character, so positions stay the same. */
function asciiDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (digit) => String((digit.codePointAt(0) ?? 0) & 0xf));
}

function numberValue(whole: string, fraction: string | undefined): number {
  return Number(`${whole.replace(/[,٬]/g, '')}${fraction ? `.${fraction}` : ''}`);
}

export function extractCommercialClaims(text: string): CommercialClaim[] {
  const normalized = asciiDigits(text);
  const claims: CommercialClaim[] = [];
  for (const match of normalized.matchAll(NUMBER)) {
    const start = match.index;
    let end = start + match[0].length;
    const before = normalized.slice(Math.max(0, start - BEFORE_WINDOW), start);
    let value = numberValue(match[1] ?? '0', match[2]);

    const multiplier = MULTIPLIER.exec(normalized.slice(end));
    if (multiplier?.[1]) {
      value *= MULTIPLIER_VALUE[multiplier[1]] ?? 1;
      end += multiplier[0].length;
    }

    const percent = PERCENT_AFTER.exec(normalized.slice(end));
    if (percent) {
      claims.push({ kind: 'percent', value, text: text.slice(start, end + percent[0].length).trim() });
      continue;
    }
    const currency = currencyAfter(normalized.slice(end));
    if (currency) {
      claims.push({ kind: 'amount', value, currency: currency.code, text: text.slice(start, end + currency.length).trim() });
      continue;
    }
    const currencyBefore = CURRENCY_BEFORE.exec(before);
    if (currencyBefore?.[1]) {
      claims.push({
        kind: 'amount', value, currency: currencyCode(currencyBefore[1]),
        text: text.slice(start - currencyBefore[0].length, end).trim(),
      });
      continue;
    }
    if (DISCOUNT_WORD_BEFORE.test(before) && value <= 100) {
      claims.push({ kind: 'percent', value, text: text.slice(start, end).trim() });
      continue;
    }
    if (PRICE_WORD_BEFORE.test(before)) {
      claims.push({ kind: 'amount', value, text: text.slice(start, end).trim() });
    }
  }
  return claims;
}

const sameAmount = (a: number, b: number) => Math.abs(a - b) < 0.005;

/**
 * The claims the evidence does not hold. Matching is exact (to the cent for amounts), and an
 * amount that names a currency must name the evidence's currency.
 */
export function verifyCommercialClaims(claims: CommercialClaim[], evidence: ClaimEvidence): CommercialClaim[] {
  return claims.filter((claim) => claim.kind === 'percent'
    ? !evidence.percents.includes(claim.value)
    : !evidence.amounts.some((amount) => sameAmount(amount.value, claim.value) &&
      (!claim.currency || claim.currency === amount.currency.toUpperCase())));
}
