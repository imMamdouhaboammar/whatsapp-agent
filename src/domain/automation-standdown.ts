/**
 * #415: a deterministic automation that already answered this inbound takes the turn away from the
 * model. Before this, `runInboundAutomations` could send a reply and the coordinator still processed
 * the same message and sent its own, so one customer message got two answers.
 *
 * Only a reply stands the model down. An automation that merely tags the chat or moves its stage
 * leaves the turn alone: the customer has not been answered, so the model still should.
 */

/** Recorded on the decision and in the log so the cockpit can show why no autopilot reply went out. */
export const AUTOMATION_STANDDOWN_REASON = 'deterministic_automation_replied';

export interface StandDownInput {
  /** A deterministic automation sent a reply for this inbound message. */
  automationReplied: boolean;
  /** The turn was otherwise ready to send now. */
  shouldSendImmediately: boolean;
  /** The turn actually produced something to send. */
  hasReply: boolean;
}

export function shouldStandDownForAutomation(input: StandDownInput): boolean {
  return input.automationReplied && input.shouldSendImmediately && input.hasReply;
}
