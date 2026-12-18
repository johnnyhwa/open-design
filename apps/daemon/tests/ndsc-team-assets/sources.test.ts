import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ndscPersonalAssetSource } from '../../src/integrations/ndsc-team-assets/sources.js';

it('resolves a bound personal skill only for the current member who imported it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'od-ndsc-sources-'));
  try {
    const folder = join(root, 'personal-skill');
    await mkdir(folder);
    const binding = {
      workspaceId: 'source-workspace',
      createdByWorkspaceMemberId: 'source-member',
      visibility: 'personal',
      resourceState: 'active',
    };
    const membership = {
      workspaceId: binding.workspaceId,
      workspaceMemberId: binding.createdByWorkspaceMemberId,
      memberStatus: 'active',
      lifecycleState: 'active',
    };
    const readMemberships = vi.fn(async () => [membership]);
    const lookup = vi.fn(async () => ({ path: folder, allowed: true }));
    const resolve = ndscPersonalAssetSource({
      roots: { skill: root, plugin: root, design_system: root },
      binding: () => binding,
      readMemberships,
      lookup,
    });

    expect(await resolve('skill', 'personal-skill')).toBe(await realpath(folder));
    expect(lookup).toHaveBeenLastCalledWith('skill', 'personal-skill', {
      workspaceId: binding.workspaceId,
      workspaceMemberId: binding.createdByWorkspaceMemberId,
    });
    lookup.mockClear();

    readMemberships.mockResolvedValueOnce([{ ...membership, workspaceMemberId: 'other-member' }]);
    expect(await resolve('skill', 'personal-skill')).toBeNull();
    readMemberships.mockResolvedValueOnce([{ ...membership, memberStatus: 'removed' }]);
    expect(await resolve('skill', 'personal-skill')).toBeNull();
    readMemberships.mockResolvedValueOnce([{ ...membership, lifecycleState: 'deleted' }]);
    expect(await resolve('skill', 'personal-skill')).toBeNull();
    binding.visibility = 'team';
    expect(await resolve('skill', 'personal-skill')).toBeNull();
    binding.visibility = 'personal';
    binding.resourceState = 'deleted';
    expect(await resolve('skill', 'personal-skill')).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
