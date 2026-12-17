import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createToolsDevSuite } from '../tools-dev/runtime.ts';
import { runToolsDevJson } from '../tools-dev/cli.ts';

const exec = promisify(execFile);
const fixtureOrigin = 'http://localhost:8002';
type Device = { id: string; displayName: string; token: string; cookie: string; expiresAt: number };
type Seed = { author: Device; viewer: Device; workspaceId: string; otherWorkspaceId: string; legacyProjectId: string };

const seedProgram = `
  import { randomUUID } from 'node:crypto';
  import { resolveConfig } from './src/server/config.ts';
  import { openDatabase } from './src/server/db/client.ts';
  import { migrateDatabase } from './src/server/db/migrate.ts';
  import { createSession, getActorSession, sessionCookie } from './src/server/auth/session.ts';
  import { issueOpenDesignAppSession } from './src/server/opendesign-workspaces/app-session.ts';
  import { createWorkspaceStore } from './src/server/opendesign-workspaces/store.ts';
  import { createSharePublication } from './src/server/opendesign-share/publication.ts';
  const config = resolveConfig();
  const database = openDatabase(config.databasePath);
  try {
    migrateDatabase(database);
    const context = { config, database };
    function account(id, displayName) {
      database.sqlite.prepare('INSERT INTO users (id,display_name,role) VALUES (?,?,?)').run(id,displayName,'member');
      const cookie = sessionCookie(createSession(id, context), config).split(';')[0];
      const actor = getActorSession(new Request(config.platformOrigin, { headers: { cookie } }), context);
      const { token, expiresAt } = issueOpenDesignAppSession(database, actor.sessionId, config.platformOrigin.origin, actor.expiresAt, Date.now());
      return { id, displayName, token, cookie, expiresAt };
    }
    const author = account('snapshot-author', 'Test Author');
    const viewer = account('snapshot-reviewer', 'Test Reviewer');
    const workspaces = createWorkspaceStore(database);
    const workspaceId = workspaces.createWorkspace(author.id, 'Test Team').id;
    workspaces.addMember(author.id, workspaceId, viewer.id, 'member');
    const otherWorkspaceId = workspaces.createWorkspace(viewer.id, 'Other Team').id;
    const legacyProjectId = randomUUID();
    createSharePublication(database, config.dataDir, config.platformOrigin)
      .setVisibility({ workspaceId, publisherId: author.id }, legacyProjectId, () => author.id, 'team');
    console.log(JSON.stringify({ author, viewer, workspaceId, otherWorkspaceId, legacyProjectId }));
  } finally { database.sqlite.close(); }
`;

async function checkFixturePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(8002, '127.0.0.1', resolve);
  }).catch(() => { throw new Error('NDSC acceptance needs the local development port 8002; nothing was stopped.'); });
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

export async function startNdscSnapshotPlatform(root: string, webRoot: string) {
  await checkFixturePort();
  const staged = join(root, 'ndsc-web');
  await mkdir(staged, { recursive: true });
  for (const item of ['src', 'scripts', 'migrations', 'public', 'next.config.ts', 'postcss.config.mjs', 'tsconfig.json',
    'package.json', 'package-lock.json', 'node_modules']) {
    await cp(join(webRoot, item), join(staged, item), {
      recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE,
    });
  }
  const token = () => randomBytes(32).toString('base64url');
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'development',
    AUTH_MODE: 'mock', AUTH_MOCK_USER: 'member-a', SESSION_SECRET: token(), PREVIEW_SECRET: token(),
    TEMPLATE_DATA_DIR: join(root, 'ndsc-platform-data'), PLATFORM_ORIGIN: fixtureOrigin,
    PREVIEW_ORIGIN: 'http://127.0.0.1:8002', NEXT_TELEMETRY_DISABLED: '1', NDSC_TEAM_SNAPSHOTS_ENABLED: 'true' };
  const setup = await exec(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', seedProgram], {
    cwd: staged, env, timeout: 30_000,
  });
  const seed = JSON.parse(setup.stdout.trim().split('\n').at(-1) ?? '') as Seed;
  const child = spawn(process.execPath, ['--require', './scripts/dev-trace.cjs', './node_modules/next/dist/bin/next',
    'dev', '--hostname', '127.0.0.1', '--port', '8002'], {
    cwd: staged, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { logs = (logs + String(chunk)).slice(-12_000); });
  let exited = false;
  const finished = new Promise<void>((resolve) => {
    child.once('error', () => { exited = true; resolve(); });
    child.once('close', () => { exited = true; resolve(); });
  });
  function signal(value: NodeJS.Signals) {
    if (!child.pid) return;
    try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, value); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  }
  async function stop() {
    if (exited) return;
    signal('SIGTERM');
    await Promise.race([finished, wait(5_000, undefined, { ref: false })]);
    if (!exited) { signal('SIGKILL'); await finished; }
  }
  try {
    const deadline = Date.now() + 90_000;
    while (!exited && Date.now() < deadline) {
      try {
        const proof = await fetch(fixtureOrigin + '/api/app-authorization/open-design/workspaces/' + seed.workspaceId, {
          headers: { authorization: 'Bearer ' + seed.author.token }, signal: AbortSignal.timeout(15_000),
        });
        if (proof.ok && (await proof.json() as { id?: string }).id === seed.workspaceId) {
          return { origin: fixtureOrigin, seed, stop, logs: () => logs };
        }
      } catch {}
      await wait(250);
    }
    throw new Error('Isolated NDSC did not return its fixture workspace:\n' + logs);
  } catch (error) {
    await stop();
    await writeFile(join(root, 'ndsc-next.log'), logs);
    throw error;
  }
}

export async function startSnapshotDevice(root: string, label: string, origin: string, account: Device) {
  const deviceRoot = join(root, label);
  const dataDir = join(deviceRoot, 'data');
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(dataDir, 'netease-account.json'), JSON.stringify({ origin,
    profile: { id: account.id, displayName: account.displayName, avatarUrl: null, expiresAt: account.expiresAt },
    credential: { token: account.token, expiresAt: account.expiresAt },
  }), { mode: 0o600 });
  const runtime = createToolsDevSuite({ root: deviceRoot, dataDir, codexHomeDir: join(deviceRoot, 'codex-home'),
    namespace: `ndsc-snapshot-${process.pid}-${label}`, ownerPid: process.pid, toolsDevRoot: join(deviceRoot, 'tools-dev') }, {
    runJson: (workspaceRoot, suite, args, env, options) => runToolsDevJson(workspaceRoot, suite, [...args, '--no-env-file'], env, options),
  });
  try {
    await runtime.startWeb({ OD_NDSC_AUTH_ORIGIN: origin, AMR_HOME: join(deviceRoot, 'amr-home') });
    const result = await fetch(runtime.url.daemon('/api/account/status'), { signal: AbortSignal.timeout(5_000) });
    const profile = await result.json() as { state?: string; profile?: { id?: string } };
    if (!result.ok || profile.state !== 'signed-in' || profile.profile?.id !== account.id) {
      throw new Error('The isolated ' + label + ' daemon did not load its fixture OpenID account.');
    }
    return runtime;
  } catch (error) { await runtime.stopWeb().catch(() => {}); throw error; }
}
