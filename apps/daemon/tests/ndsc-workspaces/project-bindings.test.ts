import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { closeDatabase, deleteProject, getProject, insertProject, listProjects, listUnboundProjects, openDatabase } from '../../src/db.js';
import { bindNdscProject, getNdscProjectBinding, listNdscProjectIds } from '../../src/integrations/ndsc-workspaces/project-bindings.js';

const binding = { origin: 'https://ndsc.example.test', workspaceId: '36cad3e9-440f-47af-bc57-14c866ee73a4', creatorId: 'member-a' };
let directory: string;
let db: ReturnType<typeof openDatabase>;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'od-ndsc-projects-'));
  db = openDatabase(directory, { dataDir: directory });
});
afterEach(() => {
  closeDatabase();
  rmSync(directory, { force: true, recursive: true });
});

function add(projectId: string) {
  return insertProject(db, { id: projectId, name: projectId, createdAt: 10, updatedAt: 10 });
}

it('filters bound projects out of local and Vela inventories and cascades actual deletion', () => {
  add('local');
  db.transaction(() => { add('internal'); bindNdscProject(db, 'internal', binding); })();
  expect(listProjects(db).map(({ id }) => id)).toEqual(['local']);
  expect(listUnboundProjects(db).map(({ id }) => id)).toEqual(['local']);
  expect(listNdscProjectIds(db, binding)).toEqual(['internal']);
  expect(listNdscProjectIds(db, { ...binding, creatorId: 'member-b' })).toEqual([]);
  expect(listNdscProjectIds(db, { ...binding, workspaceId: 'different' })).toEqual([]);
  expect(getNdscProjectBinding(db, 'internal')).toEqual(binding);
  deleteProject(db, 'internal');
  expect(getNdscProjectBinding(db, 'internal')).toBeNull();
});

it('rejects dual workspace membership and rolls back project creation on bind failure', () => {
  expect(() => db.transaction(() => {
    add('internal');
    bindNdscProject(db, 'internal', binding);
    bindNdscProject(db, 'internal', binding);
  })()).toThrow();
  expect(getProject(db, 'internal')).toBeNull();
  add('internal');
  bindNdscProject(db, 'internal', binding);
  expect(() => db.prepare(`INSERT INTO workspace_projects
    (project_id, workspace_id, visibility, resource_state, created_at, updated_at)
    VALUES ('internal', 'vela', 'personal', 'active', 1, 1)`).run()).toThrow(/workspace binding/);
});
