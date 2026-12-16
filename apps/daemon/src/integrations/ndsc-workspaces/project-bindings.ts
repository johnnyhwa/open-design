import type Database from 'better-sqlite3';

export interface NdscProjectBinding {
  origin: string;
  workspaceId: string;
  creatorId: string;
}

export function migrateNdscProjectBindings(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ndsc_project_bindings (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      origin TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      creator_id TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ndsc_project_bindings_owner
      ON ndsc_project_bindings (origin, workspace_id, creator_id);
    CREATE TRIGGER IF NOT EXISTS prohibit_ndsc_project_vela_binding
      BEFORE INSERT ON workspace_projects
      WHEN EXISTS (SELECT 1 FROM ndsc_project_bindings WHERE project_id = NEW.project_id)
      BEGIN SELECT RAISE(ABORT, 'project already has an NDSC workspace binding'); END;
    CREATE TRIGGER IF NOT EXISTS prohibit_ndsc_project_vela_rebinding
      BEFORE UPDATE OF project_id ON workspace_projects
      WHEN EXISTS (SELECT 1 FROM ndsc_project_bindings WHERE project_id = NEW.project_id)
      BEGIN SELECT RAISE(ABORT, 'project already has an NDSC workspace binding'); END;
    CREATE TRIGGER IF NOT EXISTS prohibit_vela_project_ndsc_binding
      BEFORE INSERT ON ndsc_project_bindings
      WHEN EXISTS (SELECT 1 FROM workspace_projects WHERE project_id = NEW.project_id)
      BEGIN SELECT RAISE(ABORT, 'project already has a Vela workspace binding'); END;
  `);
}

export function bindNdscProject(db: Database.Database, projectId: string, binding: NdscProjectBinding) {
  db.prepare(`INSERT INTO ndsc_project_bindings (project_id, origin, workspace_id, creator_id)
    VALUES (?, ?, ?, ?)`).run(projectId, binding.origin, binding.workspaceId, binding.creatorId);
}

export function getNdscProjectBinding(db: Database.Database, projectId: string): NdscProjectBinding | null {
  return db.prepare<[string], NdscProjectBinding>(`SELECT origin, workspace_id AS workspaceId, creator_id AS creatorId
    FROM ndsc_project_bindings WHERE project_id = ?`).get(projectId) ?? null;
}

export function listNdscProjectIds(db: Database.Database, binding: NdscProjectBinding): string[] {
  return db.prepare<[string, string, string], { id: string }>(`SELECT projects.id FROM ndsc_project_bindings AS binding
    JOIN projects ON projects.id = binding.project_id
    WHERE binding.origin = ? AND binding.workspace_id = ? AND binding.creator_id = ?
    ORDER BY projects.updated_at DESC, projects.id`).all(binding.origin, binding.workspaceId, binding.creatorId).map(({ id }) => id);
}
