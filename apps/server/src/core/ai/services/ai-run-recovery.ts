import { sql } from 'kysely';

export type AiRunRecovery = {
  reason: 'queue_unavailable' | 'worker_lost';
  cutoff: Date;
};

// The scan is only a hint. Recheck eligibility in the terminal UPDATE, including
// the original cutoff so a worker can claim the job or renew its heartbeat.
export function aiRunStateGuard(recovery?: AiRunRecovery) {
  if (!recovery) return sql<boolean>`status = 'running'`;
  return recovery.reason === 'queue_unavailable'
    ? sql<boolean>`status = 'queued' and created_at <= ${recovery.cutoff}`
    : sql<boolean>`status = 'running' and heartbeat_at < ${recovery.cutoff}`;
}
