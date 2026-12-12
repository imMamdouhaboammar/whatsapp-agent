import { FollowUpOptedOutError, type FollowUpStore } from '../agent/follow-ups';

type ContactUnavailable = 'proactive_delivery_off' | 'unknown_contact';

type SalesFollowUpContact = { contactId: string } | { unavailable: ContactUnavailable };

/** Maps a sales chat to the directory contact the running transport can deliver a follow-up to. */
export type SalesFollowUpContactResolver = (brandId: string, chatId: string) => SalesFollowUpContact;

export const proactiveDeliveryOff: SalesFollowUpContactResolver = () => ({ unavailable: 'proactive_delivery_off' });

type SalesFollowUpSkipReason = ContactUnavailable | 'no_followup_template' | 'opted_out';

type SalesFollowUpResult =
  | { scheduled: true; triggerId: string }
  | { scheduled: false; reason: SalesFollowUpSkipReason };

/**
 * Records a sales follow-up only when it can actually be sent: a directory contact, an approved
 * template and a consent reference to the conversation that asked for it. Live opt-in and template
 * approval are still checked by the trusted eligibility source at send time.
 */
export function scheduleSalesFollowUp(
  deps: { followups: Pick<FollowUpStore, 'schedule' | 'isOptedOut'>; resolveContact: SalesFollowUpContactResolver; followUpTemplate: string },
  request: { brandId: string; chatId: string; reason: string; dueAt: number; sourceWorkflowId: string }
): SalesFollowUpResult {
  if (!deps.followUpTemplate) return { scheduled: false, reason: 'no_followup_template' };
  const contact = deps.resolveContact(request.brandId, request.chatId);
  if ('unavailable' in contact) return { scheduled: false, reason: contact.unavailable };
  // Opt-outs recorded before contacts moved to directory ids are keyed by chat JID.
  if (deps.followups.isOptedOut(request.brandId, request.chatId)) return { scheduled: false, reason: 'opted_out' };
  try {
    const triggerId = deps.followups.schedule({
      brandId: request.brandId,
      contactId: contact.contactId,
      reason: request.reason,
      dueAt: request.dueAt,
      sourceWorkflowId: request.sourceWorkflowId,
      consentRef: `conversation:${request.sourceWorkflowId}`,
      templateRef: deps.followUpTemplate
    });
    return { scheduled: true, triggerId };
  } catch (error) {
    if (error instanceof FollowUpOptedOutError) return { scheduled: false, reason: 'opted_out' };
    throw error;
  }
}
