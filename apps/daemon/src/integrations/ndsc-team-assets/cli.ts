import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { isNdscAssetId, isNdscAssetKind, NDSC_WORKSPACE_HEADER, type RunContextSelection } from '@open-design/contracts';

const usage = 'Usage: od account workspace assets <list|publish|sync|unshare|use> --workspace <id> [--kind <skill|plugin|design_system>] [--local-id <id>] [--asset <id>] [--revision <n>] [--request-id <uuid>] [--project <id> --prompt-file <path|->] [--confirm] [--json]';
const options = {
  workspace: { type: 'string' }, kind: { type: 'string' }, 'local-id': { type: 'string' },
  asset: { type: 'string' }, revision: { type: 'string' }, project: { type: 'string' },
  'prompt-file': { type: 'string' }, 'request-id': { type: 'string' }, confirm: { type: 'boolean' },
  json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, 'daemon-url': { type: 'string' },
} as const;

export async function runNdscTeamAssetCli(args: string[], dependencies: {
  daemonBaseUrl(flags: { 'daemon-url'?: string }): Promise<string>;
  request?: typeof fetch;
  write?(text: string): unknown;
  prompt?(path: string): Promise<string>;
}) {
  const write = dependencies.write ?? ((value: string) => process.stdout.write(value));
  const print = (data: unknown, readable: string) => write((args.includes('--json') ? JSON.stringify(data) : readable) + '\n');
  const bad = () => { print({ error: { code: 'INVALID_COMMAND', message: usage } }, usage); return 2; };
  let flags: ReturnType<typeof parseArgs<{ args: string[]; allowPositionals: true; options: typeof options }>>;
  try { flags = parseArgs({ args, allowPositionals: true, options }); } catch { return bad(); }
  const [command] = flags.positionals;
  if (flags.values.help || command === 'help') { print({ usage }, usage); return 0; }
  const workspace = flags.values.workspace;
  const kind = flags.values.kind;
  const localId = flags.values['local-id'];
  const asset = flags.values.asset;
  const revision = Number(flags.values.revision);
  const requestId = flags.values['request-id'] ?? randomUUID();
  if (flags.positionals.length !== 1 || !isNdscAssetId(workspace) || (kind !== undefined && !isNdscAssetKind(kind))) return bad();
  const path = '/api/account/workspaces/' + workspace + '/team-assets';
  let url = path;
  const headers = new Headers({ [NDSC_WORKSPACE_HEADER]: workspace });
  let method = 'GET';
  let body: object | undefined;
  try {
    switch (command) {
      case 'list':
        if (kind) url += '?' + new URLSearchParams({ kind });
        break;
      case 'publish':
        if (!kind || !localId || !flags.values.confirm || !isNdscAssetId(requestId)) return bad();
        method = 'POST';
        body = { kind, localId, requestId, confirm: true };
        break;
      case 'sync':
      case 'unshare':
        if (!isNdscAssetId(asset) || !Number.isSafeInteger(revision) || revision < 1) return bad();
        url += '/' + asset;
        method = command === 'sync' ? 'PUT' : 'DELETE';
        if (command === 'sync') {
          if (!kind || !localId) return bad();
          body = { kind, localId, expectedRevision: revision };
        } else headers.set('If-Match', '"' + revision + '"');
        break;
      case 'use': {
        if (!kind || !isNdscAssetId(asset) || !flags.values.project || !flags.values['prompt-file']) return bad();
        const prompt = await (dependencies.prompt ?? readPrompt)(flags.values['prompt-file']);
        if (!prompt.trim()) return bad();
        url = '/api/runs';
        method = 'POST';
        const context: RunContextSelection = { ndscTeamAssets: [{ workspaceId: workspace, assetId: asset, kind }] };
        body = { projectId: flags.values.project, message: prompt, sessionMode: 'design', context };
        break;
      }
      default: return bad();
    }
    if (body) headers.set('Content-Type', 'application/json');
    const base = await dependencies.daemonBaseUrl(flags.values);
    const response = await (dependencies.request ?? fetch)(base + url, {
      method, headers, redirect: 'error', ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const result = response.status === 204 ? { ok: true } : await response.json().catch(() => null);
    if (!response.ok) {
      const message = 'NDSC team asset request failed (HTTP ' + response.status + ').';
      print({ error: { code: 'NDSC_TEAM_ASSET_REQUEST_FAILED', status: response.status, message } }, message);
      return 1;
    }
    print(result ?? { ok: true }, JSON.stringify(result ?? { ok: true }, null, 2));
    return 0;
  } catch {
    const message = 'Could not send the team asset request. Check the daemon connection and prompt file.';
    print({ error: { code: 'NDSC_TEAM_ASSET_REQUEST_FAILED', message } }, message);
    return 1;
  }
}

async function readPrompt(path: string) {
  if (path !== '-') return readFile(path, 'utf8');
  process.stdin.setEncoding('utf8');
  let result = '';
  for await (const chunk of process.stdin) result += String(chunk);
  return result;
}
