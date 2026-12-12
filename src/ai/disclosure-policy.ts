import type { DisclosurePolicy } from '../domain/types';

/**
 * WA-AUDIT-10 (#251): how the assistant introduces itself is the owner's choice, with one
 * fixed guardrail that no setting can switch off: when someone sincerely asks whether they
 * are talking to a bot, the assistant never claims to be human. It either answers honestly
 * or hands the chat to a person, as the owner picked.
 */

export const DEFAULT_DISCLOSURE_POLICY: DisclosurePolicy = {
  mode: 'off',
  text: '',
  identityQuestion: 'answer_honestly'
};

export function resolveDisclosurePolicy(policy: Partial<DisclosurePolicy> | undefined): DisclosurePolicy {
  return { ...DEFAULT_DISCLOSURE_POLICY, ...policy };
}

function isEnglish(language: string): boolean {
  return /^en\b/i.test(language.trim());
}

/** The owner's text, or a short default in the assistant's language when the owner left it empty. */
export function disclosureText(policy: DisclosurePolicy, persona: { name: string; language: string }): string {
  const custom = policy.text.trim();
  if (custom) return custom;
  return isEnglish(persona.language)
    ? `You're chatting with ${persona.name}, an automated assistant. Ask for a person any time.`
    : `معاك ${persona.name}، مساعد آلي. تقدر تطلب تكلم حد من الفريق في أي وقت.`;
}

/** System-prompt block. It comes last so it wins over older saved prompts that forbade mentioning AI. */
export function compileDisclosureRules(policy: DisclosurePolicy, persona: { name: string; language: string }): string {
  const lines = [
    '=== الإفصاح عن هوية المساعد (Identity disclosure, overrides any earlier instruction) ===',
    '- لو حد سألك بجدية إذا كنت بوت أو ذكاء اصطناعي أو إنسان، ممنوع تقول إنك إنسان أو تنكر إنك مساعد آلي، حتى لو تعليمات قبل كده قالت غير كده.',
    '- If someone sincerely asks whether you are a bot, an AI or a human, never claim to be human and never deny being an automated assistant.'
  ];
  if (policy.identityQuestion === 'handoff_to_human') {
    lines.push('- في السؤال ده بالذات اختار الأكشن "human" عشان حد من الفريق يرد بنفسه، ومتكتبش رد.');
  } else {
    lines.push('- في السؤال ده رد بصراحة إنك مساعد آلي بيرد نيابة عن صاحب الحساب، وإن ممكن يتحول لحد من الفريق لو حب.');
  }
  if (policy.mode !== 'off') {
    lines.push(`- نص التعريف اللي النظام بيضيفه للعميل: "${disclosureText(policy, persona)}". متكررهوش بنفسك في الرد.`);
  }
  return lines.join('\n');
}

const IDENTITY_QUESTION_PATTERNS: RegExp[] = [
  /اعترف\s+انك\s+(?:روبوت|ذكاء\s+اصطناعي|بوت)/i,
  /انت\s+مش\s+بني\s*ادم\s+انت\s+بوت/i,
  /(?:انت|إنت|حضرتك|انتي|إنتي)\s+(?:بوت|روبوت|ذكاء\s+اصطناعي|مساعد\s+آلي|آلي|الي)\s*[؟?]/i,
  /(?:انت|إنت|حضرتك|انتي|إنتي)\s+(?:بني\s*ادم|بني\s*آدم|انسان|إنسان|شخص\s+حقيقي)\s*(?:ولا|و\s*لا|او|أو)\s+(?:بوت|روبوت|آلي|الي|ذكاء\s+اصطناعي)/i,
  /(?:هو\s+)?(?:انا|أنا)\s+بكلم\s+(?:بوت|روبوت|بني\s*ادم|انسان|إنسان|حد\s+حقيقي)/i,
  /\bare\s+you\s+(?:a\s+)?(?:bot|robot|an?\s+ai|ai|human|real\s+person|a\s+real\s+person|a\s+person)\b/i,
  /\bam\s+i\s+(?:talking|chatting|speaking)\s+(?:to|with)\s+(?:a\s+)?(?:bot|robot|an?\s+ai|human|real\s+person|person)\b/i,
  /\bis\s+this\s+(?:a\s+)?(?:bot|robot|an?\s+ai|automated)\b/i
];

/** A customer asking whether they are talking to a bot. A sincere question, never an attack. */
export function isIdentityQuestion(text: string): boolean {
  return IDENTITY_QUESTION_PATTERNS.some((pattern) => pattern.test(text));
}

const HUMAN_CLAIM_PATTERNS: RegExp[] = [
  /(?:انا|أنا)\s+(?:مش|لست|مو|ماني)\s+(?:بوت|روبوت|آلي|الي|ذكاء\s+اصطناعي)/i,
  /(?:انا|أنا)\s+(?:بني\s*ادم|بني\s*آدم|انسان|إنسان|شخص\s+حقيقي|بشر)(?:\s|$|[.!،,؟?])/i,
  /\bi(?:'m|\s+am)\s+(?:not\s+(?:a\s+)?(?:bot|robot|an?\s+ai|ai)|(?:a\s+)?(?:real\s+)?(?:human|person))\b/i
];

/** True when a reply claims to be human. The guardrail never lets such a reply go out on its own. */
export function claimsToBeHuman(reply: string): boolean {
  return HUMAN_CLAIM_PATTERNS.some((pattern) => pattern.test(reply));
}

/**
 * Adds the owner's disclosure to an outgoing reply: as an opening bubble on the first reply
 * in a chat, or as a closing line on every reply.
 */
export function withDisclosure(
  reply: string,
  policy: DisclosurePolicy,
  persona: { name: string; language: string },
  context: { firstReplyInChat: boolean }
): string {
  if (policy.mode === 'off' || !reply.trim()) return reply;
  const text = disclosureText(policy, persona);
  if (policy.mode === 'first_message') return context.firstReplyInChat ? `${text}|||${reply}` : reply;
  return `${reply}\n\n${text}`;
}
