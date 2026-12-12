import type { AutonomyAction, ContactStage } from '../domain/types';
import { isPoisonedMemoryCandidate } from '../domain/prompt-injection-guard';
import { isRecord } from './response-validation';

/**
 * #316 (WA-AUDIT): the one decision contract the moderator accepts from a model, on every
 * generation branch. Model text reaches a customer only as `replyText` of a parsed decision.
 */
export interface ModeratorOutput {
  action: AutonomyAction;
  intent: string;
  replyText?: string;
  sendAsVoiceNote: boolean;
  reasoning: string;
  /** 0 when the model gave none or gave something outside [0, 1]. */
  confidence: number;
  suggestedReaction?: string;
  extractedFacts?: string[];
  extractedCommitments?: string[];
  contactStage?: ContactStage;
}

export type ParsedModeratorOutput = { ok: true; value: ModeratorOutput } | { ok: false; error: string };

/** Intent recorded when model output does not parse; the turn is held for the owner. */
export const UNPARSEABLE_INTENT = 'unparseable_model_output';

const ACTIONS: readonly AutonomyAction[] = ['reply', 'draft', 'ignore', 'human', 'act'];
const STAGES: readonly ContactStage[] = ['lead', 'qualified', 'negotiation', 'customer', 'vip', 'archived'];
const ONE_FENCE = /^\s*```[\w-]*\s*([\s\S]*?)\s*```\s*$/;

const isAction = (value: unknown): value is AutonomyAction => ACTIONS.some((action) => action === value);
const isStage = (value: unknown): value is ContactStage => STAGES.some((stage) => stage === value);

/** Strings only, without prompt-injection or memory-poisoning candidates. */
function memoryCandidates(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item: unknown): item is string => typeof item === 'string' && !isPoisonedMemoryCandidate(item));
}

function confidenceOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : 0;
}

/** Strips one surrounding code fence and validates the result against the decision contract. */
export function parseModeratorDecision(raw: string): ParsedModeratorOutput {
  const body = ONE_FENCE.exec(raw)?.[1] ?? raw;
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return { ok: false, error: 'not_json' };
  }
  if (!isRecord(value)) return { ok: false, error: 'not_an_object' };
  if (!isAction(value.action)) return { ok: false, error: 'invalid_action' };
  if (value.replyText !== undefined && value.replyText !== null && typeof value.replyText !== 'string') {
    return { ok: false, error: 'invalid_reply_text' };
  }
  const replyText = typeof value.replyText === 'string' ? value.replyText : undefined;
  return {
    ok: true,
    value: {
      action: value.action,
      intent: typeof value.intent === 'string' && value.intent.trim() ? value.intent.trim() : 'unspecified',
      replyText,
      sendAsVoiceNote: value.sendAsVoiceNote === true,
      reasoning: typeof value.reasoning === 'string' ? value.reasoning : '',
      confidence: confidenceOf(value.confidence),
      suggestedReaction: typeof value.suggestedReaction === 'string' && value.suggestedReaction.trim()
        ? value.suggestedReaction.trim()
        : undefined,
      extractedFacts: memoryCandidates(value.extractedFacts),
      extractedCommitments: memoryCandidates(value.extractedCommitments),
      contactStage: isStage(value.contactStage) ? value.contactStage : undefined,
    },
  };
}

/** True when the text is a valid decision; used to decide whether a JSON-mode synthesis call is needed. */
export function isModeratorDecision(raw: string): boolean {
  return parseModeratorDecision(raw).ok;
}
