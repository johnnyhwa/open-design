import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createNeteaseAccountService } from '../../src/integrations/netease-account/service.js';
import { createNdscAccountClient, parseNeteaseOrigin } from '../../src/integrations/netease-account/ndsc-client.js';

const origin = 'https://ndsc.example.test';
const deviceCode = 'X'.repeat(43);
const userCode = 'ABCDEFGH';
const verificationUrl = origin + '/app-authorization/open-design?code=' + userCode;
let directory: string;
let now: number;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'netease-account-test-'));
  now = Date.now();
});
afterEach(() => rmSync(directory, { force: true, recursive: true }));

function fixture() {
  const waits: number[] = [];
  let releaseWait: () => void = () => {};
  const wait = (milliseconds: number) => new Promise<void>((resolve) => {
    waits.push(milliseconds);
    releaseWait = () => { now += milliseconds; resolve(); };
  });
  const request = vi.fn<typeof fetch>();
  const options = { origin, development: false, dataDir: directory, request, wait, now: () => now };
  const service = createNeteaseAccountService(options);
  request.mockResolvedValueOnce(Response.json({ deviceCode, userCode, verificationUrl, expiresAt: now + 300_000 }, { status: 201 }));
  return { service, options, request, waits, tick: () => releaseWait() };
}

it('shares concurrent starts, honors backoff and restores only the approved identity', async () => {
  const { service, request, options, waits, tick } = fixture();
  request.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '8' } }));
  request.mockResolvedValueOnce(Response.json({ id: 'netease:test', displayName: 'Test Employee', avatarUrl: null, expiresAt: now + 60_000 }));
  const [first, second] = await Promise.all([service.start(), service.start()]);
  expect(first).toEqual({ state: 'pending', userCode, verificationUrl, expiresAt: now + 300_000 });
  expect(second).toEqual(first);
  expect(request).toHaveBeenCalledTimes(1);
  expect(waits).toEqual([5000]);
  tick();
  await vi.waitFor(() => expect(waits).toEqual([5000, 8000]));
  tick();
  await vi.waitFor(() => expect(service.status().state).toBe('signed-in'));
  expect(createNeteaseAccountService(options).status()).toEqual(service.status());
  expect(createNeteaseAccountService({ ...options, origin: 'https://other.example.test' }).status().state).toBe('signed-out');
  now += 60_000;
  expect(service.status().state).toBe('signed-out');
  expect(service.logout().state).toBe('signed-out');
  expect(createNeteaseAccountService(options).status().state).toBe('signed-out');
});

it('ignores a success that arrives after cancellation', async () => {
  const { service, request, options, tick } = fixture();
  let resolveApproval!: (value: Response) => void;
  const approved = new Promise<Response>((resolve) => { resolveApproval = resolve; });
  request.mockReturnValueOnce(approved);
  await service.start();
  tick();
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(service.cancel()).toEqual({ state: 'signed-out' });
  resolveApproval(Response.json({ id: 'netease:test', displayName: 'Test Employee', avatarUrl: null, expiresAt: now + 90_000 }));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(service.status()).toEqual({ state: 'signed-out' });
  expect(createNeteaseAccountService(options).status()).toEqual({ state: 'signed-out' });
});

it('rejects nonlocal HTTP and authorization URLs outside the configured HTTPS origin', async () => {
  expect(() => parseNeteaseOrigin('http://localhost:8002', false)).toThrow();
  expect(() => parseNeteaseOrigin('http://example.test:8002', true)).toThrow();
  expect(parseNeteaseOrigin('http://localhost:8002', true)).toBe('http://localhost:8002');
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    deviceCode, userCode, verificationUrl: verificationUrl.replace(origin, 'https://wrong.test'), expiresAt: now + 60_000,
  }, { status: 201 }));
  await expect(createNdscAccountClient(origin, request).start(new AbortController().signal)).rejects.toThrow('Invalid authorization link');
  expect(request.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });
});
