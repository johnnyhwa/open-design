import type { NeteaseAccountProfile } from '@open-design/contracts';
import { parseNdscDeviceCredential, type NdscDeviceCredential } from '../ndsc-workspaces/credential-client.js';

type Attempt = { deviceCode: string; userCode: string; verificationUrl: string; expiresAt: number };
type Exchange = { state: 'pending' } | { state: 'limited'; seconds: number }
  | { state: 'denied' } | { state: 'expired' } | { state: 'success'; profile: NeteaseAccountProfile; credential: NdscDeviceCredential | null };

export function parseNeteaseOrigin(value: string, development: boolean): string {
  const parsed = new URL(value);
  if (parsed.href !== parsed.origin + '/' ||
      (parsed.protocol !== 'https:' && !(development && parsed.origin === 'http://localhost:8002'))) {
    throw new Error('Invalid NDSC account origin');
  }
  return parsed.origin;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value);
}

export function parseNeteaseProfile(value: unknown, now: number): NeteaseAccountProfile {
  if (!isRecord(value) || !validText(value.id, 256) || !validText(value.displayName, 256) ||
      typeof value.expiresAt !== 'number' || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= now) {
    throw new Error('Invalid account profile');
  }
  const avatar = validText(value.avatarUrl, 2048) ? URL.parse(value.avatarUrl) : null;
  return {
    id: value.id,
    displayName: value.displayName,
    expiresAt: value.expiresAt,
    avatarUrl: avatar?.protocol === 'https:' && !avatar.username && !avatar.password ? avatar.href : null,
  };
}

async function boundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing authorization response');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    bytes += chunk.value.byteLength;
    if (bytes > 16_384) {
      void reader.cancel().catch(() => {});
      throw new Error('Authorization response too large');
    }
    chunks.push(chunk.value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createNdscAccountClient(origin: string, request = fetch, now = Date.now) {
  function post(endpoint: 'start' | 'exchange', body: object, signal: AbortSignal) {
    return request(origin + '/api/app-authorization/' + endpoint, {
      method: 'POST', redirect: 'error', headers: endpoint === 'exchange'
        ? { 'Content-Type': 'application/json', 'X-NDSC-OpenDesign-Workspace': '1' }
        : { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
  }

  return {
    async start(signal: AbortSignal): Promise<Attempt> {
      const response = await post('start', {}, signal);
      if (response.status !== 201) {
        void response.body?.cancel().catch(() => {});
        throw new Error('Unable to start authorization');
      }
      const data = await boundedJson(response);
      if (!isRecord(data) || typeof data.deviceCode !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(data.deviceCode) ||
          typeof data.userCode !== 'string' || !/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/.test(data.userCode) ||
          !validText(data.verificationUrl, 512) || typeof data.expiresAt !== 'number' ||
          !Number.isSafeInteger(data.expiresAt) || data.expiresAt <= now()) {
        throw new Error('Invalid authorization response');
      }
      const url = new URL(data.verificationUrl);
      if (url.origin !== origin || url.username || url.password || url.hash ||
          url.pathname !== '/app-authorization/open-design' ||
          url.search !== '?code=' + data.userCode) {
        throw new Error('Invalid authorization link');
      }
      return {
        deviceCode: data.deviceCode, userCode: data.userCode, verificationUrl: url.href,
        expiresAt: Math.min(data.expiresAt, now() + 300_000),
      };
    },
    async exchange(deviceCode: string, signal: AbortSignal): Promise<Exchange> {
      const response = await post('exchange', { deviceCode }, signal);
      if (response.status === 200) {
        const value = await boundedJson(response);
        return {
          state: 'success',
          profile: parseNeteaseProfile(value, now()),
          credential: isRecord(value) ? parseNdscDeviceCredential(value.appSession, now()) : null,
        };
      }
      void response.body?.cancel().catch(() => {});
      switch (response.status) {
        case 202: return { state: 'pending' };
        case 403: return { state: 'denied' };
        case 410: return { state: 'expired' };
        case 429: {
          const retryAfter = response.headers.get('Retry-After') ?? '';
          const seconds = /^\d+$/.test(retryAfter) ? Number(retryAfter) : Math.ceil((Date.parse(retryAfter) - now()) / 1000);
          return { state: 'limited', seconds: Number.isFinite(seconds) ? Math.min(300, Math.max(5, seconds)) : 5 };
        }
        default: throw new Error('Unable to check authorization');
      }
    },
  };
}
