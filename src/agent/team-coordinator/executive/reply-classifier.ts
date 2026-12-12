import type { GeminiClient } from '../../../ai/gemini-client';
import { isRecord } from '../../../domain/sqlite-values';

export type EmployeeReplyIntent =
  | 'done'
  | 'eta_committed'
  | 'blocked'
  | 'sick_leave'
  | 'waiting_on_peer'
  | 'general_update';

export interface ClassifiedEmployeeReply {
  intent: EmployeeReplyIntent;
  etaMinutesFromNow: number | null;
  blockerReason: string | null;
  peerNameOrRole: string | null;
  /** #306: one line for the CEO about the reply's effect on the task, in the CEO's language. */
  ceoSummary: string | null;
  /** #306: true when the model failed or answered outside the contract; the intent is then a placeholder. */
  unreadable?: true;
}

const MAX_SUMMARY_LENGTH = 280;
const FALLBACK: ClassifiedEmployeeReply = {
  intent: 'general_update',
  etaMinutesFromNow: null,
  blockerReason: null,
  peerNameOrRole: null,
  ceoSummary: null,
  unreadable: true,
};

const VALID_INTENTS: readonly EmployeeReplyIntent[] = [
  'done',
  'eta_committed',
  'blocked',
  'sick_leave',
  'waiting_on_peer',
  'general_update',
];

function parseReplyJson(raw: string): ClassifiedEmployeeReply | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    const parsed: unknown = JSON.parse(candidate);
    if (!isRecord(parsed) || typeof parsed.intent !== 'string') return null;
    // #306: an intent outside the list is output outside the contract, so the reply counts as unreadable.
    const intent = VALID_INTENTS.find((value) => value === parsed.intent);
    if (!intent) return null;
    const eta = typeof parsed.etaMinutesFromNow === 'number' && Number.isFinite(parsed.etaMinutesFromNow) && parsed.etaMinutesFromNow > 0
      ? Math.round(parsed.etaMinutesFromNow)
      : null;
    const blockerReason = typeof parsed.blockerReason === 'string' && parsed.blockerReason.trim()
      ? parsed.blockerReason.trim()
      : null;
    const peerNameOrRole = typeof parsed.peerNameOrRole === 'string' && parsed.peerNameOrRole.trim()
      ? parsed.peerNameOrRole.trim()
      : null;
    const ceoSummary = typeof parsed.ceoSummary === 'string' && parsed.ceoSummary.trim()
      ? parsed.ceoSummary.trim().slice(0, MAX_SUMMARY_LENGTH)
      : null;
    return { intent, etaMinutesFromNow: eta, blockerReason, peerNameOrRole, ceoSummary };
  } catch {
    return null;
  }
}

export async function classifyEmployeeReply(
  geminiClient: Pick<GeminiClient, 'generateContent'>,
  input: {
    employeeLabel: string;
    taskSummary: string;
    messageText: string;
    rosterNames: string[];
    /** The language the CEO reads, for ceoSummary. */
    ceoLanguage: string;
  }
): Promise<ClassifiedEmployeeReply> {
  const prompt = [
    'Classify an employee WhatsApp reply to a follow-up task.',
    'Return ONLY valid JSON with:',
    '- intent: one of "done" | "eta_committed" | "blocked" | "sick_leave" | "waiting_on_peer" | "general_update"',
    '- etaMinutesFromNow: positive integer if employee promised a time/deadline (e.g. "بعد ساعتين"=120, "بكرة"=1440), else null',
    '- blockerReason: short operational reason if blocked/sick/waiting, else null. For a health, family or other personal reason write only "personal reason".',
    '- peerNameOrRole: name or role of teammate they are waiting on if intent="waiting_on_peer", else null',
    `- ceoSummary: one short line in ${input.ceoLanguage} telling the manager what the reply means for the task (status, new time, what is blocked and what decision is needed). Never quote the employee. Never mention health, family or other personal details; say only the effect, such as "unavailable today".`,
    '',
    `Known team roster: ${input.rosterNames.join(', ') || 'none'}`,
    `Employee: ${input.employeeLabel}`,
    `Task: ${input.taskSummary}`,
    `Reply: ${input.messageText}`,
  ].join('\n');

  try {
    const res = await geminiClient.generateContent([{ role: 'user', parts: [{ text: prompt }] }], { temperature: 0.1 });
    return parseReplyJson(res.text) ?? { ...FALLBACK };
  } catch {
    return { ...FALLBACK };
  }
}
