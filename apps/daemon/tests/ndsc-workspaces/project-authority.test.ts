import type { Request } from 'express';
import { expect, it, vi } from 'vitest';
import { createNdscProjectAuthority } from '../../src/integrations/ndsc-workspaces/project-authority.js';
import type { NdscWorkspaceService } from '../../src/integrations/ndsc-workspaces/selection.js';
import { NdscWorkspaceError } from '../../src/integrations/ndsc-workspaces/credential-client.js';

const workspaceId = '36cad3e9-440f-47af-bc57-14c866ee73a4';
const origin = 'https://ndsc.example.test';
const creator = { origin, actorId: 'member-a', token: 'A'.repeat(43) };
const binding = { origin, workspaceId, creatorId: creator.actorId };
const workspace = { id: workspaceId, name: 'Design', role: 'admin' } as const;

function request(headers: Record<string, string> = {}) {
  return { get: (name: string) => headers[name.toLowerCase()] } as Request;
}

it('requires explicit workspace scope and verifies the real current creator membership', async () => {
  let session = creator;
  const verify = vi.fn(async () => ({ workspace, session }));
  const service = {
    session: () => session, verify, browserScope: () => null,
  } as unknown as NdscWorkspaceService;
  const authority = createNdscProjectAuthority(service, () => true, (id) => id === 'managed' ? binding : null);
  await expect(authority.check(request({ 'x-od-ndsc-workspace': workspaceId }), 'managed')).resolves.toBe(true);
  await expect(authority.check(request(), 'managed')).rejects.toMatchObject({ status: 403 });
  await expect(authority.check(request({ 'x-od-ndsc-workspace': workspaceId, 'x-od-workspace-id': workspaceId }), 'managed'))
    .rejects.toMatchObject({ status: 403 });
  session = { ...creator, actorId: 'member-b' };
  await expect(authority.check(request({ 'x-od-ndsc-workspace': workspaceId }), 'managed')).rejects.toMatchObject({ status: 403 });
  expect(verify).toHaveBeenCalledTimes(1);
  session = creator;
  verify.mockRejectedValueOnce(new NdscWorkspaceError(503, 'Unavailable'));
  await expect(authority.check(request({ 'x-od-ndsc-workspace': workspaceId }), 'managed')).rejects.toMatchObject({ status: 503 });
  await expect(authority.check(request(), 'local')).resolves.toBe(false);
});
