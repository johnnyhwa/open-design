import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NeteaseAccountProfile } from '@open-design/contracts';
import { parseNeteaseProfile } from './ndsc-client.js';

export function createNeteaseSessionStore(dataDir: string, origin: string, now = Date.now) {
  const target = join(dataDir, 'netease-account.json');
  return {
    read(): NeteaseAccountProfile | null {
      try {
        const session = JSON.parse(readFileSync(target, 'utf8'));
        return session?.origin === origin ? parseNeteaseProfile(session.profile, now()) : null;
      } catch {
        return null;
      }
    },
    write(profile: NeteaseAccountProfile) {
      const temporary = target + '.' + randomUUID();
      try {
        writeFileSync(temporary, JSON.stringify({ origin, profile }), { mode: 0o600, flag: 'wx' });
        renameSync(temporary, target);
      } finally {
        rmSync(temporary, { force: true });
      }
    },
    clear() {
      rmSync(target, { force: true });
    },
  };
}
