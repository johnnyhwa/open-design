import { parseArgs } from 'node:util';
import { isNdscSnapshotId, type ApiErrorResponse } from '@open-design/contracts';

const usage = 'Usage: od account workspace team-project <list|move <source-id> --confirm|status <id> [--source]|sync <team-id>|sync-local <team-id> [--backup-local]|open <team-id>|download <team-id>|unshare <team-id>|delete <team-id>> --ndsc-workspace <id> [--json]';
const verbs = {
  list: 'GET', move: 'POST', status: 'GET', sync: 'POST', 'sync-local': 'POST', open: 'POST', download: 'POST', unshare: 'POST', delete: 'DELETE',
} as const;
const options = {
  help: { type: 'boolean', short: 'h' },
  json: { type: 'boolean' },
  'daemon-url': { type: 'string' },
  'ndsc-workspace': { type: 'string' },
  confirm: { type: 'boolean' },
  'backup-local': { type: 'boolean' },
  source: { type: 'boolean' },
} as const;

type Dependencies = {
  daemonBaseUrl(flags: { 'daemon-url'?: string }): Promise<string>;
  request?: typeof fetch;
  write?: (value: string) => unknown;
};

export async function runNdscTeamProjectCli(args: string[], dependencies: Dependencies) {
  const printable = args.includes('--json');
  const write = dependencies.write ?? ((value: string) => process.stdout.write(value));
  const print = (data: unknown, readable: string) => write((printable ? JSON.stringify(data) : readable) + '\n');
  const invalid = (code = 'INVALID_COMMAND', message = usage) => { print({ error: { code, message } }, message); return 2; };
  const parsed = (() => { try { return parseArgs({ args, options, allowPositionals: true, tokens: true }); } catch { return null; } })();
  if (!parsed) return invalid();
  const { values, positionals, tokens } = parsed;
  const [operation, target] = positionals;
  if (values.help || operation === 'help') { print({ usage }, usage); return 0; }
  const workspaceId = values['ndsc-workspace'];
  if (!operation || !Object.prototype.hasOwnProperty.call(verbs, operation) || !isNdscSnapshotId(workspaceId) ||
      tokens.filter((token) => token.kind === 'option' && token.name === 'ndsc-workspace').length !== 1 ||
      (operation === 'list' ? positionals.length !== 1 : positionals.length !== 2 || !isNdscSnapshotId(target)) ||
      (values.source && operation !== 'status') || (values.confirm && operation !== 'move') ||
      (values['backup-local'] && operation !== 'sync-local')) return invalid();
  if (operation === 'move' && !values.confirm) {
    return invalid('SNAPSHOT_CONFIRMATION_REQUIRED', 'Use --confirm to share the project files and conversation history.');
  }
  const method = verbs[operation as keyof typeof verbs];
  const endpoint = `/api/account/workspaces/${workspaceId}/team-projects`;
  const path = operation === 'list' || operation === 'move' ? endpoint
    : operation === 'status' && values.source ? `${endpoint}/source/${target}`
      : operation === 'status' || operation === 'delete' ? `${endpoint}/${target}`
        : `${endpoint}/${target}/${operation}`;
  let response: Response;
  try {
    const base = await dependencies.daemonBaseUrl(values);
    const body = operation === 'move' ? { sourceProjectId: target, confirm: true }
      : values['backup-local'] ? { backupLocal: true } : null;
    response = await (dependencies.request ?? fetch)(base.replace(/\/$/u, '') + path, { method, redirect: 'error',
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  } catch {
    const message = 'Could not reach the Open Design daemon.';
    print({ error: { code: 'DAEMON_UNAVAILABLE', message, retryable: true } }, message);
    return 1;
  }
  const payload = await response.json().catch(() => null) as ApiErrorResponse | Record<string, unknown> | null;
  if (!response.ok || !payload) {
    const reported = payload && 'error' in payload ? (payload as ApiErrorResponse).error : undefined;
    const message = reported?.message ?? 'The team snapshot request did not succeed.';
    print({ error: { code: reported?.code ?? 'SNAPSHOT_REQUEST_FAILED', message, status: response.status,
      ...(reported?.retryable === undefined ? {} : { retryable: reported.retryable }),
      ...(reported?.details === undefined ? {} : { details: reported.details }) } }, message);
    return 1;
  }
  print(payload, JSON.stringify(payload, null, 2));
  return 0;
}
