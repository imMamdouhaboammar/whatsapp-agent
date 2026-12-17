import { isRecord } from '../mcp/records';

/** One label as the transport reports it. */
export interface WhatsAppLabel {
  id: string;
  name: string;
  color?: string;
}

/** One label membership: this chat carries this label. */
export interface LabelMembership {
  labelId: string;
  chatId: string;
}

export interface CrmTagLike {
  id: string;
  name: string;
  color: string;
}

export type LabelSyncConflictCode = 'duplicate_label_name' | 'invalid_label' | 'unknown_label_membership'
  | 'ambiguous_label_id' | 'ambiguous_crm_tag' | 'unverified_contact' | 'snapshot_too_large';

export interface LabelSyncConflict {
  code: LabelSyncConflictCode;
  detail: string;
}

export interface LabelSyncPlan {
  /** Labels whose name has no CRM tag yet. */
  createTags: { labelId: string; name: string; color?: string }[];
  /** Chat and tag pairs the CRM does not have yet. */
  associate: { tagName: string; chatId: string; labelId: string }[];
  conflicts: LabelSyncConflict[];
  /** How many memberships were already in the CRM, for an honest "nothing to do" answer. */
  alreadyAssociated: number;
}

export interface LabelSyncInput {
  labels: readonly WhatsAppLabel[];
  memberships: readonly LabelMembership[];
  tags: readonly CrmTagLike[];
  /** Current tags for independently verified contacts in one account and brand. Absent is not tagless. */
  tagsByChat: ReadonlyMap<string, readonly string[]>;
}

const nameKey = (name: string): string => name.trim().toLowerCase();
const MAX_LABELS = 256;
const MAX_TAGS = 1024;
const MAX_MEMBERSHIPS = 4096;
const validId = (id: string): boolean => /^[A-Za-z0-9_-]{1,80}$/.test(id);
const validName = (name: string): boolean => name.length > 0 && name.length <= 100
  && !/[\p{Cc}\p{Cf}]/u.test(name);
const validColor = (color: string): boolean => /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color);

/** Read-only reconciliation. This does not own credentials or apply the returned suggestions. */
export function planLabelSync(input: LabelSyncInput): LabelSyncPlan {
  const plan: LabelSyncPlan = { createTags: [], associate: [], conflicts: [], alreadyAssociated: 0 };
  const conflict = (code: LabelSyncConflictCode, detail: string) => plan.conflicts.push({ code, detail });
  if (input.labels.length > MAX_LABELS || input.tags.length > MAX_TAGS
      || input.memberships.length > MAX_MEMBERSHIPS || input.tagsByChat.size > MAX_MEMBERSHIPS) {
    conflict('snapshot_too_large', 'Use a bounded verified snapshot');
    return plan;
  }
  let snapshotTags = 0;
  for (const tags of input.tagsByChat.values()) {
    snapshotTags += tags.length;
    if (tags.length > MAX_TAGS || snapshotTags > 16_384) {
      conflict('snapshot_too_large', 'Use a bounded verified snapshot');
      return plan;
    }
  }
  const tagsByName = new Map<string, CrmTagLike>();
  const ambiguousTags = new Set<string>();
  for (const tag of input.tags) {
    const key = nameKey(tag.name);
    const previous = tagsByName.get(key);
    if (previous && previous.id !== tag.id) ambiguousTags.add(key);
    else tagsByName.set(key, tag);
  }
  const labelById = new Map<string, WhatsAppLabel>();
  const ambiguousIds = new Set<string>();
  const firstIdByName = new Map<string, string>();
  const ambiguousNames = new Set<string>();
  for (const label of input.labels) {
    const name = label.name.trim();
    if (!validId(label.id) || !validName(name)) {
      if (validId(label.id)) ambiguousIds.add(label.id);
      conflict('invalid_label', 'Invalid label');
      continue;
    }
    const color = label.color && validColor(label.color) ? label.color.toLowerCase() : undefined;
    const key = nameKey(name);
    const previous = labelById.get(label.id);
    if (previous && (previous.name !== name || previous.color !== color)) ambiguousIds.add(label.id);
    if (!previous) labelById.set(label.id, { id: label.id, name, ...(color ? { color } : {}) });
    const first = firstIdByName.get(key);
    if (first && first !== label.id) ambiguousNames.add(key);
    if (!first) firstIdByName.set(key, label.id);
  }
  const resolved = new Map<string, string>();
  for (const label of labelById.values()) {
    const key = nameKey(label.name);
    if (ambiguousIds.has(label.id)) conflict('ambiguous_label_id', label.id);
    else if (ambiguousNames.has(key)) conflict('duplicate_label_name', key);
    else if (ambiguousTags.has(key)) conflict('ambiguous_crm_tag', key);
    else {
      const tag = tagsByName.get(key);
      if (!tag) plan.createTags.push({ labelId: label.id, name: label.name, ...(label.color ? { color: label.color } : {}) });
      resolved.set(label.id, tag?.name ?? label.name);
    }
  }
  const seenByChat = new Map<string, Set<string>>();
  const currentByChat = new Map<string, Set<string>>();
  for (const membership of input.memberships) {
    const tagName = resolved.get(membership.labelId);
    if (!tagName) {
      if (!labelById.has(membership.labelId)) conflict('unknown_label_membership', 'Unknown label');
      continue;
    }
    const current = input.tagsByChat.get(membership.chatId);
    if (!current || !/^[1-9][0-9]{6,14}@s\.whatsapp\.net$/.test(membership.chatId)) {
      conflict('unverified_contact', 'Membership outside the verified contact snapshot');
      continue;
    }
    const key = nameKey(tagName);
    const seen = seenByChat.get(membership.chatId) ?? new Set<string>();
    if (seen.has(key)) continue;
    seen.add(key);
    seenByChat.set(membership.chatId, seen);
    let currentNames = currentByChat.get(membership.chatId);
    if (!currentNames) {
      currentNames = new Set(current.map(nameKey).filter(validName));
      currentByChat.set(membership.chatId, currentNames);
    }
    if (currentNames.has(key)) plan.alreadyAssociated += 1;
    else plan.associate.push({ tagName, chatId: membership.chatId, labelId: membership.labelId });
  }
  return plan;
}

export function parseWhatsAppLabels(payload: unknown): WhatsAppLabel[] {
  if (!Array.isArray(payload)) return [];
  if (payload.length > MAX_LABELS) throw new RangeError('WhatsApp label snapshot exceeds the preview limit');
  const labels: WhatsAppLabel[] = [];
  for (const entry of payload) {
    if (!isRecord(entry)) continue;
    const id = typeof entry.id === 'string' ? entry.id : '';
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!validId(id) || !validName(name)) continue;
    const color = typeof entry.color === 'string' && validColor(entry.color) ? entry.color.toLowerCase() : undefined;
    labels.push({ id, name, ...(color ? { color } : {}) });
  }
  return labels;
}
