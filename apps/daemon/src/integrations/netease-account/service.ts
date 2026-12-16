import { setTimeout as sleep } from 'node:timers/promises';
import type { NeteaseAccountStatus } from '@open-design/contracts';
import { createNdscWorkspaceClient, type NdscWorkspaceSession } from '../ndsc-workspaces/credential-client.js';
import { createNdscAccountClient, parseNeteaseOrigin } from './ndsc-client.js';
import { createNeteaseSessionStore } from './session-store.js';

export function createNeteaseAccountService(options: {
  origin: string | undefined;
  development: boolean;
  dataDir: string;
  now?: () => number;
  request?: typeof fetch;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}) {
  const now = options.now ?? Date.now;
  const wait = options.wait ?? ((milliseconds, signal) => sleep(milliseconds, undefined, { signal, ref: false }));
  let origin: string | undefined;
  try {
    if (options.origin) origin = parseNeteaseOrigin(options.origin.trim(), options.development);
  } catch {
    origin = undefined;
  }
  const store = origin ? createNeteaseSessionStore(options.dataDir, origin, now) : null;
  const client = origin ? createNdscAccountClient(origin, options.request, now) : null;
  const stored = store?.read();
  const profile = stored?.profile;
  let credential = stored?.credential ?? null;
  const invalidConfiguration = Boolean(options.origin) && !client;
  let current: NeteaseAccountStatus = profile ? { state: 'signed-in', profile }
    : invalidConfiguration ? { state: 'error', reason: 'unavailable' }
    : client ? { state: 'signed-out' } : { state: 'disabled' };
  let controller: AbortController | null = null;
  let startup: Promise<NeteaseAccountStatus> | null = null;
  let closed = false;

  function status(): NeteaseAccountStatus {
    if (current.state === 'signed-in' && current.profile.expiresAt <= now()) {
      credential = null;
      current = { state: 'signed-out' };
    }
    if (current.state === 'pending' && current.expiresAt <= now()) {
      abort();
      current = { state: 'error', reason: 'expired' };
    }
    return current;
  }

  function abort() {
    controller?.abort();
    controller = null;
    startup = null;
  }

  async function poll(remote: NonNullable<typeof client>, deviceCode: string, expiresAt: number, active: AbortController) {
    const { signal } = active;
    let delay = 5000;
    try {
      while (controller === active) {
        await wait(Math.max(0, Math.min(delay, expiresAt - now())), signal);
        if (controller !== active) return;
        if (expiresAt <= now()) {
          current = { state: 'error', reason: 'expired' };
          return;
        }
        const result = await remote.exchange(deviceCode, signal);
        if (controller !== active) return;
        if (expiresAt <= now()) {
          current = { state: 'error', reason: 'expired' };
          return;
        }
        if (result.state === 'denied' || result.state === 'expired') {
          current = { state: 'error', reason: result.state };
          return;
        }
        if (result.state === 'success') {
          const profile = { ...result.profile, expiresAt: Math.min(result.profile.expiresAt, now() + 28_800_000) };
          store!.write(profile, result.credential);
          credential = result.credential;
          current = { state: 'signed-in', profile };
          return;
        }
        delay = result.state === 'limited' ? result.seconds * 1000 : 5000;
      }
    } catch {
      if (controller === active) current = { state: 'error', reason: 'unavailable' };
    } finally {
      if (controller === active) controller = null;
    }
  }

  function start(): Promise<NeteaseAccountStatus> {
    const account = status();
    if (!client || closed || account.state === 'signed-in' || account.state === 'pending') {
      return Promise.resolve(account);
    }
    if (startup) return startup;
    const active = new AbortController();
    controller = active;
    const remote = client;
    startup = (async () => {
      try {
        const { deviceCode, ...attempt } = await remote.start(active.signal);
        if (controller === active) {
          current = { state: 'pending', ...attempt };
          void poll(remote, deviceCode, attempt.expiresAt, active);
        }
      } catch {
        if (controller === active) {
          current = { state: 'error', reason: 'unavailable' };
          controller = null;
        }
      } finally {
        if (controller === active || controller === null) startup = null;
      }
      return status();
    })();
    return startup;
  }

  function cancel(): NeteaseAccountStatus {
    abort();
    if (client && current.state !== 'signed-in') current = { state: 'signed-out' };
    return status();
  }

  function logout(): NeteaseAccountStatus {
    const session = workspaceSession();
    abort();
    store?.clear();
    credential = null;
    if (client) current = { state: 'signed-out' };
    if (session) void createNdscWorkspaceClient(options.request).revoke(session).catch(() => {});
    return status();
  }

  function workspaceSession(): NdscWorkspaceSession | null {
    const account = status();
    return !closed && origin && account.state === 'signed-in' && credential && credential.expiresAt > now()
      ? { origin, actorId: account.profile.id, token: credential.token } : null;
  }

  return { status, start, cancel, logout, workspaceSession, close() { closed = true; abort(); } };
}
