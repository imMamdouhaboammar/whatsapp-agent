export function amendProcedureRun(input: {
  runRevision: number;
  expectedRevision: number;
  amendmentKind: 'stop' | 'update_inputs' | 'skip_step';
}): { applied: boolean; nextRevision: number; reasonCode: string } {
  if (input.runRevision !== input.expectedRevision) {
    return {
      applied: false,
      nextRevision: input.runRevision,
      reasonCode: 'stale_run_revision',
    };
  }
  return {
    applied: true,
    nextRevision: input.runRevision + 1,
    reasonCode: `amended_${input.amendmentKind}`,
  };
}
