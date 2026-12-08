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
}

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
    const intent = VALID_INTENTS.find((value) => value === parsed.intent) ?? 'general_update';
    const eta = typeof parsed.etaMinutesFromNow === 'number' && Number.isFinite(parsed.etaMinutesFromNow) && parsed.etaMinutesFromNow > 0
      ? Math.round(parsed.etaMinutesFromNow)
      : null;
    const blockerReason = typeof parsed.blockerReason === 'string' && parsed.blockerReason.trim()
      ? parsed.blockerReason.trim()
      : null;
    const peerNameOrRole = typeof parsed.peerNameOrRole === 'string' && parsed.peerNameOrRole.trim()
      ? parsed.peerNameOrRole.trim()
      : null;
    return { intent, etaMinutesFromNow: eta, blockerReason, peerNameOrRole };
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
  }
): Promise<ClassifiedEmployeeReply> {
  const prompt = [
    'Classify an employee WhatsApp reply to a follow-up task.',
    'Return ONLY valid JSON with:',
    '- intent: one of "done" | "eta_committed" | "blocked" | "sick_leave" | "waiting_on_peer" | "general_update"',
    '- etaMinutesFromNow: positive integer if employee promised a time/deadline (e.g. "بعد ساعتين"=120, "بكرة"=1440), else null',
    '- blockerReason: short reason in Arabic/English if blocked/sick/waiting, else null',
    '- peerNameOrRole: name or role of teammate they are waiting on if intent="waiting_on_peer", else null',
    '',
    `Known team roster: ${input.rosterNames.join(', ') || 'none'}`,
    `Employee: ${input.employeeLabel}`,
    `Task: ${input.taskSummary}`,
    `Reply: ${input.messageText}`,
  ].join('\n');

  try {
    const res = await geminiClient.generateContent([{ role: 'user', parts: [{ text: prompt }] }], { temperature: 0.1 });
    return parseReplyJson(res.text) ?? {
      intent: 'general_update',
      etaMinutesFromNow: null,
      blockerReason: null,
      peerNameOrRole: null,
    };
  } catch {
    return {
      intent: 'general_update',
      etaMinutesFromNow: null,
      blockerReason: null,
      peerNameOrRole: null,
    };
  }
}
