import { describe, expect, it } from 'vitest';
import type { RunContextSelection } from '@open-design/contracts';
import { ndscTeamAssetSendErrorToast } from '../../src/components/ndsc-workspaces/team-asset-send-error';

const context: RunContextSelection = {
  ndscTeamAssets: [{ kind: 'skill', workspaceId: 'workspace', assetId: 'skill' }],
};
const title = '启动任务失败，请重试。';
const reason = 'The team asset was updated while opening it. Try again.';
const rejected = Object.assign(new Error(reason), { code: 'CONFLICT', status: 409 });

describe('pre-run error feedback for NDSC team assets', () => {
  it('keeps the daemon reason visible until dismissed', () => {
    expect(ndscTeamAssetSendErrorToast(context, rejected, title)).toEqual({
      message: title, details: reason, tone: 'error', scope: 'chat-pane', ttlMs: 0,
    });
  });

  it('does not display a raw proxy response', () => {
    expect(ndscTeamAssetSendErrorToast(context, new Error('daemon 502: <html>'), title))
      .toMatchObject({ message: title, details: null });
  });

  it('does not change feedback for sends without team assets', () => {
    expect(ndscTeamAssetSendErrorToast(undefined, rejected, title)).toBeNull();
  });
});
