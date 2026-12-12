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
  /** An amount with no currency backs the same number in any currency (a number the customer wrote). */
  amounts: Array<{ value: number; currency?: string }>;
  percents: number[];
}

const NUMBER = /(\d{1,3}(?:[,٬]\d{3})+|\d+)(?:[.٫](\d+))?/g;
const MULTIPLIER = /^\s*(k|K|ألف|الف|آلاف|الاف|ألاف|مليون|ملايين)(?![\p{L}\p{N}])/u;
const PERCENT_AFTER = /^\s*(?:%|٪|في\s*ال(?:مية|مئة|مائة|ميه)|بالمية|(?:percent|per\s*cent|pct)(?![\p{L}]))/iu;
/** Currency words and codes, longest first, with the ISO code each one means. */
const CURRENCIES: Array<[RegExp, string]> = [
  [/^(?:جنيه(?:ات|ا)?|جنية|ج\.م|جم|ج|EGP|L\.?E|pounds?)/iu, 'EGP'],
  [/^(?:ريال(?:ات)?\s*قطري|ر\.ق|QAR)/iu, 'QAR'],
  [/^(?:ريال(?:ات)?|ر\.س|SAR)/iu, 'SAR'],
  [/^(?:دراهم|درهم|AED)/iu, 'AED'],
  [/^(?:دولار(?:ات)?|USD|\$)/iu, 'USD'],
  [/^(?:يورو|euros?|EUR|€)/iu, 'EUR'],
  [/^(?:GBP|£|sterling)/iu, 'GBP'],
];
const CURRENCY_BEFORE = /(\$|€|£|EGP|SAR|AED|QAR|USD|EUR|GBP)\s*$/iu;
const PRICE_WORD_BEFORE = /(?:بكام|بسعر|سعر\S*|السعر|الإجمالي|الاجمالي|الصافي|التكلفة|تكلفت\S*|هيكلف\S*|هتدفع\S*|ميزاني\S*|(?:^|\s)بـ?|(?<![\p{L}])(?:price|total|cost|budget)s?(?:\s+(?:is|are|will\s+be|of|only))?)\s*[:：]?\s*$/iu;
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

type PlacedClaim = CommercialClaim & { start: number };

export function extractCommercialClaims(text: string): CommercialClaim[] {
  return placedClaims(text).map(({ start: _start, ...claim }) => claim);
}

/** The claims with where each one's number starts in the text. */
function placedClaims(text: string): PlacedClaim[] {
  const normalized = asciiDigits(text);
  const claims: PlacedClaim[] = [];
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
      claims.push({ kind: 'percent', value, start, text: text.slice(start, end + percent[0].length).trim() });
      continue;
    }
    const currency = currencyAfter(normalized.slice(end));
    if (currency) {
      claims.push({ kind: 'amount', value, start, currency: currency.code, text: text.slice(start, end + currency.length).trim() });
      continue;
    }
    const currencyBefore = CURRENCY_BEFORE.exec(before);
    if (currencyBefore?.[1]) {
      claims.push({
        kind: 'amount', value, start, currency: currencyCode(currencyBefore[1]),
        text: text.slice(start - currencyBefore[0].length, end).trim(),
      });
      continue;
    }
    if (DISCOUNT_WORD_BEFORE.test(before) && value <= 100) {
      claims.push({ kind: 'percent', value, start, text: text.slice(start, end).trim() });
      continue;
    }
    if (PRICE_WORD_BEFORE.test(before)) {
      claims.push({ kind: 'amount', value, start, text: text.slice(start, end).trim() });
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
      (!claim.currency || !amount.currency || claim.currency === amount.currency.toUpperCase())));
}

/** #320: a promise in a reply that costs the business something if it is not true. */
export type Commitment = 'free' | 'guarantee' | 'refund' | 'same_day';

const COMMITMENTS: Array<[Commitment, RegExp]> = [
  // English "free" counts next to what is given away or as "X is free", so "feel free", "free to choose"
  // and "sugar-free" do not.
  ['free', /مجان(?:ي|ا|اً|ًا|ية|يه)?(?![\p{L}])|ببلاش|(?:بدون|من\s+غير)\s+(?:مقابل|فلوس)|(?:مفيش|مافيش)\s+(?:أي\s+|اي\s+)?(?:مصاريف|رسوم|تكلف[ةه])|مش\s+هتدفع(?:ي|وا)?\s+(?:أي\s+|اي\s+)?(?:حاج[ةه]|مليم|فلوس)|(?:won't|will\s+not|doesn't|does\s+not)\s+cost\s+(?:you\s+)?(?:anything|a\s+(?:thing|penny|cent))|nothing\s+extra|(?:^|[.!?،,]\s*)free\s*(?:[!.]|$)|(?:بدون|من\s+غير)\s+(?:أي\s+|اي\s+)?(?:مصاريف|تكلف[ةه]|رسوم)\s+(?:[إا]ضافي[ةه]|زياد[ةه])|(?<![\p{L}-])free\s+(?:shipping|delivery|trial|gift|installation|consultation|session|returns?|exchanges?|of\s+charge|for\s+you)|for\s+free|(?<![\p{L}])(?:is|are|it's|it\s+is)\s+(?:totally\s+|completely\s+)?free(?![\p{L}-])(?!\s+to\s)|(?<![\p{L}])complimentary(?![\p{L}])|(?:at\s+)?no\s+(?:extra\s+|additional\s+)?(?:cost|charge)s?(?![\p{L}])/giu],
  // "ضمانك" (your assurance) is not a warranty, so the word must end at "ضمان" or "ضمانة"; up to two prefix
  // letters ("للضمان", "وبالضمان"). A bare "ضمن" means "within" or "includes", so the verb needs a prefix.
  ['guarantee', /(?<![\p{L}])[وفبل]{0,2}(?:ال)?ضمان(?:[ةه]|ات)?(?![\p{L}])|(?<![\p{L}])مضمون(?:ة|ه)?(?![\p{L}])|(?<![\p{L}])ضامن(?:ين|ة|ه)?(?![\p{L}])|(?<![\p{L}])[يت]ضمن(?:لك|لكم|لكو)(?![\p{L}])|(?<![\p{L}])(?:ب[اأن]|ه[اأن]?|[اأن])ضمن(?:لك|لكم|لكو|ك)?(?![\p{L}])|(?<![\p{L}])(?:guarantee[ds]?|warrant(?:y|ies))(?![\p{L}])/giu],
  ['refund', /استرجاع|استرداد|(?<![\p{L}])(?:refund(?:s|ed)?|reimburse(?:s|d|ment)?)(?![\p{L}])|money[- ]back|فلوسك\s+(?:هت|ه)?ت?رجع|(?:هن|ن|هت|ت)رجع(?:لك|لكم|ك)\s+(?:ال)?(?:فلوس|مبلغ)/giu],
  // "النهاردة" and "اليوم" alone are too common; each counts with a delivery word next to it.
  ['same_day', /(?<![\p{L}])same[- ]day(?![\p{L}])|في\s+نفس\s+اليوم|(?:هت|هي|هن|ت|ي|ن)وصل\S*\s+(?:\S+\s+)?(?:ا?لنهارد[هةا]|انهارد[هةا]|اليوم(?![\p{L}]))|توصيل\s+(?:ا?لنهارد[هةا]|انهارد[هةا]|اليوم(?![\p{L}]))|(?<![\p{L}])(?:deliver(?:ed|s|y)?|ship(?:ped|s)?|arrives?|get)\s+(?:it\s+|them\s+|your\s+order\s+)?today(?![\p{L}])/giu],
];
/**
 * A promise right after one of these words is denied ("التوصيل مش مجاني", "there are no refunds"). "لا",
 * "no" and "not" deny only inside a sentence: opening a reply they answer the customer ("لا مجاني" and
 * "No it's free" both mean "no, it's free"), so there they hold the reply for the owner.
 */
const NEGATION_BEFORE = /(?:(?:^|[\s،,.])(?:مش|مفيش|مافيش|ما\s*في|بدون|ليس|مو|non|without|isn't|aren't|can't|cannot|won't|don't|doesn't)|[\p{L}\p{N}]\s+(?:لا|no|not))\s+$/iu;
const NEGATION_WINDOW = 12;

/**
 * The promises a reply makes, once per kind, with the words that make each one. A kind counts when any
 * of its mentions is not denied: "الشحن مش مجاني بس التركيب مجاني" still promises something free.
 */
export function extractCommitments(text: string): Array<{ commitment: Commitment; text: string }> {
  // "مجانى" is the same word as "مجاني"; the swap keeps every position the same.
  const normalized = text.replace(/ى/g, 'ي');
  return COMMITMENTS.flatMap(([commitment, pattern]) => {
    for (const match of normalized.matchAll(pattern)) {
      if (!NEGATION_BEFORE.test(normalized.slice(Math.max(0, match.index - NEGATION_WINDOW), match.index))) {
        return [{ commitment, text: text.slice(match.index, match.index + match[0].length) }];
      }
    }
    return [];
  });
}

/** Words that may sit between a budget word and its number ("ميزانيتي حوالي 5000", "budget is around 300"). */
const BUDGET_FILLER = String.raw`(?:\s*(?:[:：]|is|of|around|about|roughly|حوالي|تقريب(?:ا|اً|ًا)|في\s+حدود|يعني))*\s*(?:\$|€|£|EGP|SAR|AED|QAR|USD|EUR|GBP)?\s*$`;
const BUDGET_WORD = String.raw`(?:ميزاني(?:ت(?:ي|ى|ك|كم|نا)|ة|ه)|(?<![\p{L}])budget)(?![\p{L}])`;
/** A customer's budget or what they have, with the number right after it. */
const CUSTOMER_BUDGET_BEFORE = new RegExp(`(?:${BUDGET_WORD}|(?<![\\p{L}])(?:معاي(?:ا)?|معانا)(?![\\p{L}])|(?<![\\p{L}])i(?:\\s+have|'ve\\s+got)(?![\\p{L}]))${BUDGET_FILLER}`, 'iu');
/** A reply that names the number as the customer's budget ("ميزانيتك 5000 جنيه تكفي"). */
const REPLY_BUDGET_BEFORE = new RegExp(`${BUDGET_WORD}${BUDGET_FILLER}`, 'iu');
const BUDGET_WINDOW = 24;
/** Words that agree to sell at a number ("نعملها", "done deal"), not just to talk about it. */
const AGREES_TO_DEAL = /نعمل(?:ها|هالك|هولك|هالكم|هولكم)|نخليها|اتفقنا|(?<![\p{L}])(?:deal|agreed|done|we\s+can\s+do)(?![\p{L}])/iu;

/**
 * Amounts the customer stated as facts about themselves, such as a budget, with the multiplier and any
 * currency they named. Any other number the customer wrote is an ask ("ممكن تعملهولي 2000؟", "بـ 2000",
 * "خصم 30%", a date or a count), and agreeing to it is a promise the owner has to make.
 */
function customerAmounts(customerText: string): ClaimEvidence['amounts'] {
  const normalized = asciiDigits(customerText);
  const amounts: ClaimEvidence['amounts'] = [];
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
    // Only the number right after a budget word counts; a price or discount the customer names is an ask.
    if (PERCENT_AFTER.test(normalized.slice(end)) || DISCOUNT_WORD_BEFORE.test(before)) continue;
    if (!CUSTOMER_BUDGET_BEFORE.test(normalized.slice(Math.max(0, start - BUDGET_WINDOW), start))) continue;
    const currency = currencyAfter(normalized.slice(end))?.code ?? CURRENCY_BEFORE.exec(before)?.[1];
    amounts.push(currency ? { value, currency: currencyCode(currency) } : { value });
  }
  return amounts;
}

/**
 * #320: what a reply states commercially that nothing in the turn backs up. Today the only evidence
 * on the moderator path is a budget the customer stated, and it backs only a reply that names the
 * number as their budget: a price equal to the budget is still a price the owner never set. Every
 * percentage and every promise (free, guarantee, refund, same-day) needs the owner until
 * owner-approved values exist.
 */
export function unbackedCommercialClaims(replyText: string, customerText: string): string[] {
  // A reply that agrees to a deal at the budget sets a price, so the budget no longer backs it.
  const budgets: ClaimEvidence = { amounts: AGREES_TO_DEAL.test(replyText) ? [] : customerAmounts(customerText), percents: [] };
  const none: ClaimEvidence = { amounts: [], percents: [] };
  const reply = asciiDigits(replyText);
  const unbacked = placedClaims(replyText).filter((claim) => {
    const namesBudget = REPLY_BUDGET_BEFORE.test(reply.slice(Math.max(0, claim.start - BUDGET_WINDOW), claim.start));
    return verifyCommercialClaims([claim], namesBudget ? budgets : none).length > 0;
  });
  return [
    ...unbacked.map((claim) => claim.text),
    ...extractCommitments(replyText).map((promise) => promise.text),
  ];
}
