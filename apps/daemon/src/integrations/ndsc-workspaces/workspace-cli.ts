import { parseArgs } from 'node:util';
import { isNdscWorkspaceId, type NdscWorkspaceDirectory, type NdscWorkspaceSelection } from '@open-design/contracts';
import { runNdscTeamProjectCli } from '../ndsc-team-projects/cli.js';

const usage = 'Usage: od account workspace <list|current|use <workspace-id>|team-project> [--daemon-url <url>] [--json]';
const options = {
  help: { type: 'boolean', short: 'h' },
  json: { type: 'boolean' },
  'daemon-url': { type: 'string' },
} as const;

export async function runNdscWorkspaceCli(args: string[], dependencies: {
  daemonBaseUrl(flags: { 'daemon-url'?: string }): Promise<string>;
  request?: typeof fetch;
  write?: (value: string) => unknown;
}) {
  if (args[0] === 'team-project') return runNdscTeamProjectCli(args.slice(1), dependencies);
  const json = args.includes('--json');
  const write = dependencies.write ?? ((value: string) => process.stdout.write(value));
  const print = (data: object, readable: string) => write((json ? JSON.stringify(data) : readable) + '\n');
  const parsed = (() => {
    try { return parseArgs({ args, allowPositionals: true, options }); } catch { return null; }
  })();
  const invalid = () => {
    print({ error: { code: 'INVALID_COMMAND', message: usage } }, usage);
    return 2;
  };
  if (!parsed) return invalid();
  const { values, positionals } = parsed;
  const [command, id] = positionals;
  if (values.help || command === 'help') {
    print({ usage }, usage);
    return 0;
  }
  const selection: NdscWorkspaceSelection | null = command === 'use' && positionals.length === 2 && isNdscWorkspaceId(id)
    ? { kind: 'ndsc', workspaceId: id } : null;
  if (!selection && !((command === 'list' || command === 'current') && positionals.length === 1)) return invalid();
  try {
    const base = await dependencies.daemonBaseUrl(values);
    const response = await (dependencies.request ?? fetch)(base + '/api/account/workspaces' + (command === 'list' ? '' : '/current'), {
      redirect: 'error',
      ...selection && { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(selection) },
    });
    if (!response.ok) {
      const message = response.status === 401 ? 'Authorize OpenDesign again.'
        : response.status === 403 ? 'Workspace access is unavailable.'
          : 'Could not access the internal workspace. Try again.';
      void response.body?.cancel().catch(() => {});
      print({ error: { code: 'NDSC_WORKSPACE_REQUEST_FAILED', status: response.status, message } }, message);
      return 1;
    }
    if (command === 'list') {
      const data = await response.json() as NdscWorkspaceDirectory;
      print(data, data.items.map(({ id: workspaceId, name, role }) => workspaceId + '\t' + name + '\t' + role).join('\n') || 'No internal workspaces.');
    } else {
      const data = await response.json() as NdscWorkspaceSelection;
      print(data, data.kind === 'local' ? 'No internal workspace selected.' : data.workspaceId);
    }
    return 0;
  } catch {
    const message = 'Could not reach the Open Design daemon. Check the daemon connection.';
    print({ error: { code: 'NDSC_WORKSPACE_REQUEST_FAILED', message } }, message);
    return 1;
  }
}
