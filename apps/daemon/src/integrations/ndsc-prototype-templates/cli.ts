import { parseArgs } from 'node:util';
import { isNdscPrototypeTemplateId, NDSC_PROTOTYPE_TEMPLATES_API } from '@open-design/contracts';

const usage = 'Usage: od prototype-template list [--q <query>] [--tag <id>] [--sort <latest|downloads>] [--cursor <cursor>] [--limit <n>] | tags | prompt <id> [--json]';
const options = {
  q: { type: 'string' }, tag: { type: 'string', multiple: true }, sort: { type: 'string' },
  cursor: { type: 'string' }, limit: { type: 'string' }, json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' }, 'daemon-url': { type: 'string' },
} as const;

export async function runNdscPrototypeTemplateCli(args: string[], dependencies: {
  daemonBaseUrl(flags: { 'daemon-url'?: string }): Promise<string>;
  request?: typeof fetch;
  write?(text: string): unknown;
  writeError?(text: string): unknown;
}): Promise<number> {
  const write = dependencies.write ?? ((text) => process.stdout.write(text));
  const writeError = dependencies.writeError ?? ((text) => process.stderr.write(text));
  const reportError = (message: string, code: number, status?: number) => {
    writeError((args.includes('--json') ? JSON.stringify({ error: { message, ...(status ? { status } : {}) } }) : message) + '\n');
    return code;
  };
  let flags: ReturnType<typeof parseArgs<{ args: string[]; allowPositionals: true; options: typeof options }>>;
  try {
    flags = parseArgs({ args, allowPositionals: true, options });
  } catch {
    return reportError(usage, 2);
  }
  const [command, id] = flags.positionals;
  if (flags.values.help || command === 'help' || !command) {
    write((flags.values.json ? JSON.stringify({ usage }) : usage) + '\n');
    return 0;
  }
  const path = NDSC_PROTOTYPE_TEMPLATES_API;
  const filters = new URLSearchParams();
  for (const key of ['q', 'sort', 'cursor', 'limit'] as const) {
    const value = flags.values[key];
    if (value !== undefined) filters.set(key, value);
  }
  for (const tag of flags.values.tag ?? []) filters.append('tagIds', tag);

  let endpoint: string;
  if (command === 'list' && flags.positionals.length === 1) {
    endpoint = path + (filters.size ? '?' + filters.toString() : '');
  } else if (command === 'tags' && flags.positionals.length === 1 && !filters.size) {
    endpoint = path + '/tags';
  } else if (command === 'prompt' && flags.positionals.length === 2 && !filters.size && isNdscPrototypeTemplateId(id)) {
    endpoint = path + '/' + id + '/prompt';
  } else {
    return reportError(usage, 2);
  }
  try {
    const base = await dependencies.daemonBaseUrl(flags.values);
    const result = await (dependencies.request ?? fetch)(new URL(endpoint, base), {
      redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (!result.ok) {
      void result.body?.cancel().catch(() => {});
      return reportError('Prototype template request failed (HTTP ' + result.status + ').', 1, result.status);
    }
    const data: unknown = await result.json();
    if (command === 'prompt') {
      if (typeof data !== 'object' || !data || !('originalPrompt' in data) || typeof data.originalPrompt !== 'string') {
        return reportError('Invalid prototype template prompt response.', 1);
      }
      write(flags.values.json ? JSON.stringify(data) + '\n' : data.originalPrompt);
    } else {
      write(JSON.stringify(data, null, flags.values.json ? undefined : 2) + '\n');
    }
    return 0;
  } catch {
    return reportError('Could not read prototype templates. Check the daemon connection.', 1);
  }
}
