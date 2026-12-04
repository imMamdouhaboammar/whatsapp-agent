import { ApiError } from '../../api/client';
import { teamCoordinatorReadApi, type TeamCoordinatorDigest } from '../../api/team-coordinator';

type Snapshot = TeamCoordinatorDigest;
type Ready = { phase: 'ready'; snapshot: Snapshot };
type Unavailable = { phase: 'denied' | 'missing' | 'unavailable' };
export type OverviewState = Ready | Unavailable | { phase: 'loading' } | { phase: 'refreshing' | 'stale'; snapshot: Snapshot };

export async function requestCoordinatorOverview(
  projectId: string, signal: AbortSignal, client: Pick<typeof teamCoordinatorReadApi, 'digest'> = teamCoordinatorReadApi,
): Promise<Ready | Unavailable | undefined> {
  if (signal.aborted) return undefined;
  try {
    const snapshot = await client.digest(projectId, { signal });
    if (signal.aborted) return undefined;
    return snapshot.projectId === projectId ? { phase: 'ready', snapshot } : { phase: 'unavailable' };
  } catch (error: unknown) {
    if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) return undefined;
    if (error instanceof ApiError) {
      if (error.status === 401 || error.status === 403) return { phase: 'denied' };
      if (error.status === 404) return { phase: 'missing' };
    }
    return { phase: 'unavailable' };
  }
}

export function resolveCoordinatorOverview(previous: OverviewState, result: Ready | Unavailable): OverviewState {
  if ('snapshot' in previous) {
    if (result.phase === 'unavailable'
      || (result.phase === 'ready' && result.snapshot.cutoffAt < previous.snapshot.cutoffAt)) {
      return { phase: 'stale', snapshot: previous.snapshot };
    }
  }
  return result; // Auth/scope failures discard previously visible snapshots.
}
