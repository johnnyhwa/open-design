import type Database from 'better-sqlite3';
import type { NdscSnapshotIntent, NdscSnapshotReceipt, NdscSnapshotUnshared } from '@open-design/contracts';
import type { NdscProjectBinding } from '../ndsc-workspaces/project-bindings.js';

export type SnapshotPublishState = 'waiting' | 'uploading' | 'synced' | 'retrying' | 'needs-review' | 'authorization-required' | 'failed' | 'unshared';
export type SnapshotOutboxRow = {
  projectId: string;
  scope: NdscProjectBinding;
  pending: NdscSnapshotIntent | null;
  head: NdscSnapshotReceipt | null;
  detached?: NdscSnapshotUnshared | null;
  lastDigest: string | null;
  change: number;
  dirty: boolean;
  blocked: boolean;
  running: string[];
  reviewPeers: string[];
  attempts: number;
  retryAt: number | null;
  state: SnapshotPublishState;
  errorCode: string | null;
};

export function createSnapshotOutbox(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS ndsc_team_snapshot_outbox (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    payload TEXT NOT NULL
  )`);
  const select = db.prepare<[string], { payload: string }>('SELECT payload FROM ndsc_team_snapshot_outbox WHERE project_id = ?');
  const list = db.prepare<[], { payload: string }>('SELECT payload FROM ndsc_team_snapshot_outbox');
  const save = db.prepare(`INSERT INTO ndsc_team_snapshot_outbox(project_id,payload) VALUES (?,?)
    ON CONFLICT(project_id) DO UPDATE SET payload=excluded.payload`);
  const remove = db.prepare('DELETE FROM ndsc_team_snapshot_outbox WHERE project_id = ?');
  function get(projectId: string) {
    const row = select.get(projectId);
    return row ? JSON.parse(row.payload) as SnapshotOutboxRow : null;
  }
  return {
    get,
    list: () => list.all().map(({ payload }) => JSON.parse(payload) as SnapshotOutboxRow),
    put(row: SnapshotOutboxRow) { save.run(row.projectId, JSON.stringify(row)); return row; },
    remove: (projectId: string) => { remove.run(projectId); },
  };
}
