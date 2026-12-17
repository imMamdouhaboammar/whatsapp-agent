import { describe, expect, test } from 'bun:test';
import { parseWhatsAppLabels, planLabelSync, type CrmTagLike } from '../src/crm/label-sync';

const tags = (names: string[]): CrmTagLike[] =>
  names.map((name, index) => ({ id: `tag-${index}`, name, color: '#10b981' }));

describe('#502 label to tag reconciliation', () => {
  test('creates a tag for a label the CRM does not have, and links rather than duplicates on a name collision', () => {
    const plan = planLabelSync({
      labels: [{ id: 'L1', name: 'VIP' }, { id: 'L2', name: 'wholesale', color: '#ff0000' }],
      memberships: [],
      tags: tags(['vip']),
      tagsByChat: new Map(),
    });
    expect(plan.createTags).toEqual([{ labelId: 'L2', name: 'wholesale', color: '#ff0000' }]);
    expect(plan.conflicts).toEqual([]);
  });

  test('association is a union: it adds what is missing and never proposes a removal', () => {
    const plan = planLabelSync({
      labels: [{ id: 'L1', name: 'VIP' }, { id: 'L2', name: 'Wholesale' }],
      memberships: [
        { labelId: 'L1', chatId: '201000000001@s.whatsapp.net' },
        { labelId: 'L1', chatId: '201000000002@s.whatsapp.net' },
        { labelId: 'L2', chatId: '201000000001@s.whatsapp.net' },
      ],
      tags: tags(['VIP', 'Wholesale']),
      tagsByChat: new Map([
        ['201000000001@s.whatsapp.net', ['VIP']],
        ['201000000002@s.whatsapp.net', []],
      ]),
    });
    expect(plan.associate.map((entry) => `${entry.chatId}:${entry.tagName}`)).toEqual([
      '201000000002@s.whatsapp.net:VIP',
      '201000000001@s.whatsapp.net:Wholesale',
    ]);
    expect(plan.alreadyAssociated).toBe(1);
    // No operation in the plan removes anything.
    expect(JSON.stringify(plan)).not.toContain('remove');
  });

  test('reports a duplicate label name instead of letting two labels own one tag', () => {
    const plan = planLabelSync({
      labels: [{ id: 'L1', name: 'VIP' }, { id: 'L2', name: 'vip' }],
      memberships: [{ labelId: 'L2', chatId: '201000000001@s.whatsapp.net' }],
      tags: tags(['VIP']),
      tagsByChat: new Map(),
    });
    expect(plan.conflicts.map(entry => entry.code)).toEqual(['duplicate_label_name', 'duplicate_label_name']);
    expect(plan.associate).toEqual([]);
  });

  test('reports an unusable label and a membership for a label it never saw', () => {
    const plan = planLabelSync({
      labels: [{ id: '', name: 'Broken' }, { id: 'L1', name: 'VIP' }],
      memberships: [{ labelId: 'L9', chatId: '201000000001@s.whatsapp.net' }],
      tags: [],
      tagsByChat: new Map(),
    });
    expect(plan.conflicts).toEqual([
      { code: 'invalid_label', detail: 'Invalid label' },
      { code: 'unknown_label_membership', detail: 'Unknown label' },
    ]);
  });

  test('reads the transport label payload without trusting its shape', () => {
    expect(parseWhatsAppLabels([
      { id: 'L1', name: ' VIP ', color: '#fff' },
      { id: 'L2' },
      'nonsense',
      null,
      { name: 'no id' },
    ])).toEqual([{ id: 'L1', name: 'VIP', color: '#fff' }]);
    expect(parseWhatsAppLabels(null)).toEqual([]);
  });
});

test('label preview skips ambiguous label IDs or names and never assumes an unknown chat is a contact', () => {
  const verified = '201000000001@s.whatsapp.net';
  const outside = '201000000002@s.whatsapp.net';
  const plan = planLabelSync({
    labels: [
      { id: 'L1', name: 'VIP' }, { id: 'L2', name: ' vip ' },
      { id: 'L3', name: 'Wholesale' }, { id: 'L3', name: 'Retail' },
      { id: 'L4', name: 'New' },
    ],
    memberships: [
      { labelId: 'L1', chatId: verified }, { labelId: 'L2', chatId: verified },
      { labelId: 'L3', chatId: verified }, { labelId: 'L4', chatId: outside },
      { labelId: 'L4', chatId: verified }, { labelId: 'L4', chatId: verified },
    ],
    tags: [],
    tagsByChat: new Map([[verified, []]]),
  });
  expect(plan.createTags).toEqual([{ labelId: 'L4', name: 'New' }]);
  expect(plan.associate).toEqual([{ labelId: 'L4', tagName: 'New', chatId: verified }]);
  expect(JSON.stringify(plan)).not.toContain(outside);
});

test('rejects oversized snapshots and refuses no-op claims from ambiguous CRM names', () => {
  const oversized = planLabelSync({
    labels: Array.from({ length: 257 }, (_, i) => ({ id: String(i), name: 'VIP' })),
    memberships: [], tags: [], tagsByChat: new Map(),
  });
  expect(oversized.conflicts[0]?.code).toBe('snapshot_too_large');
  expect(oversized.createTags).toEqual([]);
  expect(() => parseWhatsAppLabels(Array.from({ length: 257 }, () => null))).toThrow(RangeError);
  const ambiguous = planLabelSync({
    labels: [{ id: 'L1', name: 'VIP' }],
    memberships: [{ labelId: 'L1', chatId: '201000000001@s.whatsapp.net' }],
    tags: tags(['VIP', ' vip ']),
    tagsByChat: new Map([['201000000001@s.whatsapp.net', []]]),
  });
  expect(ambiguous.conflicts[0]?.code).toBe('ambiguous_crm_tag');
  expect(ambiguous.associate).toEqual([]);
  expect(ambiguous.alreadyAssociated).toBe(0);
});
