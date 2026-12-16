import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isNdscWorkspaceId, type NdscWorkspaceSelection } from '@open-design/contracts';
import { createNdscWorkspaceClient, NdscWorkspaceError, type NdscWorkspaceSession } from './credential-client.js';

const local = { kind: 'local' } as const;

export function createNdscWorkspaceSelection(options: {
  dataDir: string;
  session(): NdscWorkspaceSession | null;
  request?: typeof fetch;
}) {
  const target = join(options.dataDir, 'ndsc-workspace-selections.json');
  const client = createNdscWorkspaceClient(options.request);
  let generation = 0;

  function key(session: NdscWorkspaceSession) {
    return JSON.stringify([session.origin, session.actorId]);
  }

  function read(): Record<string, string> {
    try {
      const payload = JSON.parse(readFileSync(target, 'utf8'));
      if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) {
        return Object.fromEntries(Object.entries(payload).filter((entry): entry is [string, string] => isNdscWorkspaceId(entry[1])));
      }
    } catch {
      return {};
    }
    return {};
  }

  function save(session: NdscWorkspaceSession, workspaceId?: string) {
    const choices = read();
    if (workspaceId) choices[key(session)] = workspaceId;
    else if (!(key(session) in choices)) return;
    else delete choices[key(session)];
    const temporary = target + '.' + randomUUID();
    try {
      writeFileSync(temporary, JSON.stringify(choices), { mode: 0o600, flag: 'wx' });
      renameSync(temporary, target);
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  function requireSession() {
    const session = options.session();
    if (!session) throw new NdscWorkspaceError(401, 'Authorize OpenDesign again.');
    return session;
  }

  function assertCurrent(session: NdscWorkspaceSession) {
    const active = options.session();
    if (!active || active.token !== session.token || key(active) !== key(session)) {
      throw new NdscWorkspaceError(401, 'The OpenDesign account changed.');
    }
  }

  async function verify(workspaceId: string) {
    const session = requireSession();
    const workspace = await client.get(session, workspaceId);
    assertCurrent(session);
    return { workspace, session };
  }

  function sign(session: NdscWorkspaceSession, workspaceId: string) {
    return createHmac('sha256', session.token).update(JSON.stringify(['ndsc-workspace-browser', key(session), workspaceId]))
      .digest('base64url');
  }

  return {
    verify,
    assertCurrent,
    session: options.session,
    browserProof(selection: NdscWorkspaceSelection) {
      const session = options.session();
      return session && selection.kind === 'ndsc' && read()[key(session)] === selection.workspaceId
        ? selection.workspaceId + '.' + sign(session, selection.workspaceId) : null;
    },
    browserScope(proof: string | undefined) {
      const session = options.session();
      const [workspaceId, signature, extra] = proof?.split('.') ?? [];
      if (!session || extra !== undefined || !isNdscWorkspaceId(workspaceId) ||
          !signature || !/^[A-Za-z0-9_-]{43}$/.test(signature) || read()[key(session)] !== workspaceId) return null;
      return timingSafeEqual(Buffer.from(sign(session, workspaceId)), Buffer.from(signature)) ? workspaceId : null;
    },
    async list() {
      const session = requireSession();
      const items = await client.list(session);
      assertCurrent(session);
      return { items, managementUrl: new URL('/opendesign', session.origin).href };
    },
    async current(): Promise<NdscWorkspaceSelection> {
      const session = options.session();
      const workspaceId = session && read()[key(session)];
      if (!session || !workspaceId) return local;
      const issued = generation;
      try {
        await client.get(session, workspaceId);
        assertCurrent(session);
        if (issued !== generation) throw new NdscWorkspaceError(409, 'The workspace selection changed.');
        return { kind: 'ndsc', workspaceId };
      } catch (failure) {
        assertCurrent(session);
        if (issued === generation && failure instanceof NdscWorkspaceError && failure.status === 403) {
          save(session);
          generation++;
        }
        throw failure;
      }
    },
    async select(selection: NdscWorkspaceSelection): Promise<NdscWorkspaceSelection> {
      const issued = ++generation;
      if (selection.kind === 'local') {
        const session = options.session();
        if (session) save(session);
        return local;
      }
      const { session } = await verify(selection.workspaceId);
      if (issued !== generation) throw new NdscWorkspaceError(409, 'The workspace selection changed.');
      save(session, selection.workspaceId);
      return selection;
    },
  };
}

export type NdscWorkspaceService = ReturnType<typeof createNdscWorkspaceSelection>;
