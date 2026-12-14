import type { GeminiClient } from '../../../ai/gemini-client';
import { isRecord } from '../../../domain/sqlite-values';
import type { EmployeeReplyIntent } from './reply-classifier';

/** Who the assistant is to the team: its own name and the person it works for. */
export interface AssistantIdentity {
  assistantName: string;
  ceoName: string | null;
}

export interface EmployeeFollowUpInput {
  identity: AssistantIdentity;
  employeeName: string | null;
  taskSummary: string;
  employeeMessage: string;
  intent: EmployeeReplyIntent;
  /** The time the employee committed to, already in words, when they gave one. */
  agreedTime: string | null;
  /** The last messages of this chat, oldest first, so the reply follows the conversation. */
  recentLines: string[];
  language: string;
}

const MAX_REPLY_CHARS = 600;

/**
 * The assistant's answer to a team member who replied to a follow-up: it acknowledges what
 * they said, confirms an agreed time, answers what they asked (for example who is writing to
 * them), and keeps the work moving. Returns null when there is nothing worth sending, or when
 * the model's answer cannot be read: a reply to a colleague is never guessed.
 */
export async function composeEmployeeFollowUp(
  geminiClient: Pick<GeminiClient, 'generateContent'>,
  input: EmployeeFollowUpInput,
): Promise<string | null> {
  const ceo = input.identity.ceoName?.trim() || 'the CEO';
  const prompt = [
    `You are ${input.identity.assistantName}, a senior account manager who follows up with the team on behalf of ${ceo}.`,
    `A team member${input.employeeName ? ` (${input.employeeName})` : ''} just replied on WhatsApp to your follow-up about: "${input.taskSummary}".`,
    'Write your next WhatsApp message to them, or nothing if no message is needed.',
    'Rules:',
    `- Write in ${input.language}, warm and professional, short like a real WhatsApp message (1-3 sentences). Natural English business terms are fine.`,
    `- If they ask who you are or say they do not know you, introduce yourself first: your name (${input.identity.assistantName}) and that you work with ${ceo} and follow up with the team for them.`,
    '- Acknowledge what they said. If they gave a time, confirm it back in your own words and say you will check in then.',
    '- If they are blocked or need something, ask what exactly they need or say you will raise it with the CEO. Never promise a decision, budget, deadline change or approval on the CEO\'s behalf.',
    '- Never invent facts about the task or pressure them. Do not repeat the original request word for word.',
    '- If their message only closes the conversation (thanks, ok) and asks nothing, reply with an empty string.',
    'Return ONLY JSON: {"reply": "<message or empty string>"}',
    '',
    `Their reply was classified as: ${input.intent}${input.agreedTime ? `; agreed time: ${input.agreedTime}` : ''}`,
    'Recent conversation (oldest first):',
    input.recentLines.join('\n') || '(none)',
    '',
    `Their latest message: "${input.employeeMessage}"`,
  ].join('\n');

  const res = await geminiClient.generateContent([{ role: 'user', parts: [{ text: prompt }] }], { temperature: 0.4 });
  const raw = res.text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.reply !== 'string') return null;
  const reply = parsed.reply.trim();
  return reply ? reply.slice(0, MAX_REPLY_CHARS) : null;
}
