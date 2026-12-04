import type { ExecutiveIntent } from './contracts';

export interface ParsedExecutiveSubcommand {
  intent: ExecutiveIntent;
  text: string;
  requiresConfirmation: boolean;
}

export interface ParsedExecutiveCommand {
  commands: ParsedExecutiveSubcommand[];
  zone: string;
  observedAt: number;
}

function classifySegment(segment: string): ParsedExecutiveSubcommand {
  const trimmed = segment.trim();
  if (/^(?:تمام|موافق|approve|ok|yes)$/i.test(trimmed)) {
    return { intent: 'approve', text: trimmed, requiresConfirmation: true };
  }
  if (/^(?:رفض|لا|reject)$/i.test(trimmed)) {
    return { intent: 'reject', text: trimmed, requiresConfirmation: false };
  }
  if (/وقف|pause|stop/i.test(trimmed)) {
    return { intent: 'pause', text: trimmed, requiresConfirmation: false };
  }
  if (/كمل|استئناف|resume/i.test(trimmed)) {
    return { intent: 'resume', text: trimmed, requiresConfirmation: true };
  }
  if (/الغي|cancel/i.test(trimmed)) {
    return { intent: 'cancel', text: trimmed, requiresConfirmation: true };
  }
  if (/انسى|forget|امسح/i.test(trimmed)) {
    return { intent: 'forget', text: trimmed, requiresConfirmation: true };
  }
  if (/فاكر إيه|what do you know|memory/i.test(trimmed)) {
    return { intent: 'memory_query', text: trimmed, requiresConfirmation: false };
  }
  if (/كل خميس|كل يوم|schedule|every/i.test(trimmed)) {
    return { intent: 'schedule', text: trimmed, requiresConfirmation: true };
  }
  if (/خلي بالك|تذكر|remember|لازم/i.test(trimmed)) {
    return { intent: 'teach', text: trimmed, requiresConfirmation: true };
  }
  if (/مش مسؤول|التصحيح|correct/i.test(trimmed)) {
    return { intent: 'correct', text: trimmed, requiresConfirmation: true };
  }
  if (/متبعتش|خلي السؤال|feedback/i.test(trimmed)) {
    return { intent: 'feedback', text: trimmed, requiresConfirmation: false };
  }
  if (/تابع مع|follow up|delegate|اسأل/i.test(trimmed)) {
    return { intent: 'delegate', text: trimmed, requiresConfirmation: true };
  }
  if (/مين متأخر|وصلنا لفين|إيه القرارات|status|who is late/i.test(trimmed)) {
    return { intent: 'query', text: trimmed, requiresConfirmation: false };
  }
  return { intent: 'clarify', text: trimmed, requiresConfirmation: false };
}

export function parseExecutiveCommand(input: {
  text: string;
  zone: string;
  observedAt: number;
}): ParsedExecutiveCommand {
  const parts = input.text
    .split(/\n|؛|;/)
    .map(part => part.trim())
    .filter(Boolean);
  const commands = (parts.length > 0 ? parts : [input.text]).map(classifySegment);
  return {
    commands,
    zone: input.zone,
    observedAt: input.observedAt,
  };
}
