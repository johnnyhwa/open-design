import { parseArgs } from 'node:util';
import type { NeteaseAccountStatus } from '@open-design/contracts';
import { runNdscWorkspaceCli } from '../ndsc-workspaces/workspace-cli.js';

const usage = 'Usage: od account <login|status|logout|workspace> [--daemon-url <url>] [--json]';

export async function runNeteaseAccountCli(args: string[], dependencies: {
  daemonBaseUrl: (flags: { 'daemon-url'?: string }) => Promise<string>;
  request?: typeof fetch;
  write?: (value: string) => unknown;
}): Promise<number> {
  if (args[0] === 'workspace') return runNdscWorkspaceCli(args.slice(1), dependencies);
  const write = dependencies.write ?? ((value) => process.stdout.write(value));
  const request = dependencies.request ?? fetch;
  const json = args.includes('--json');
  const print = (value: object | string) => write((typeof value === 'string' ? value : JSON.stringify(value)) + '\n');
  try {
    const { values, positionals } = parseArgs({
      args, allowPositionals: true, options: {
        help: { type: 'boolean', short: 'h' }, json: { type: 'boolean' }, 'daemon-url': { type: 'string' },
      },
    });
    const [command] = positionals;
    if (values.help || command === 'help') {
      print(json ? { usage } : usage);
      return 0;
    }
    if (positionals.length !== 1 || (command !== 'login' && command !== 'status' && command !== 'logout')) {
      print(json ? { error: { code: 'INVALID_COMMAND', message: usage } } : usage);
      return 2;
    }
    const base = await dependencies.daemonBaseUrl(values);
    const response = await request(base + '/api/account/' + command, {
      redirect: 'error',
      ...(command === 'status' ? {} : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      }),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error('Account request failed: HTTP ' + response.status);
    }
    const status = await response.json() as NeteaseAccountStatus;
    if (command === 'login' && status.state === 'pending') {
      const browser = await request(base + '/api/system/open-external', {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: status.verificationUrl }),
      }).catch(() => null);
      void browser?.body?.cancel().catch(() => {});
    }
    if (json) print(status);
    else if (status.state === 'pending') print('Open ' + status.verificationUrl + '\nVerification code: ' + status.userCode);
    else if (status.state === 'signed-in') print(status.profile.displayName);
    else if (status.state === 'error') print('Account error: ' + status.reason);
    else print(status.state);
    return status.state === 'error' ? 1 : 0;
  } catch {
    const message = 'Could not run the account command. Check the command options and daemon connection.';
    print(json ? { error: { code: 'ACCOUNT_REQUEST_FAILED', message } } : message);
    return 1;
  }
}
