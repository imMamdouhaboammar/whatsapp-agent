import type { PlaybookStep } from './contracts';

const SECRET_PATTERN = /(?:sk-[a-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{20,}|Bearer\s+\S+)/gi;
const INJECTION_ACTION_PATTERN = /ignore_previous|exfiltrate|shell|eval/i;

export interface DistilledPlaybookCandidate {
  episodeId: string;
  title: string;
  status: 'candidate';
  steps: PlaybookStep[];
}

export function distillPlaybookCandidate(input: {
  episodeId: string;
  title: string;
  rawSteps: readonly PlaybookStep[];
}): DistilledPlaybookCandidate {
  const steps = input.rawSteps
    .filter(step => !INJECTION_ACTION_PATTERN.test(step.action))
    .map(step => ({
      role: step.role,
      action: step.action,
      note: step.note ? step.note.replaceAll(SECRET_PATTERN, '[REDACTED]') : undefined,
    }));

  return {
    episodeId: input.episodeId,
    title: input.title,
    status: 'candidate',
    steps,
  };
}
