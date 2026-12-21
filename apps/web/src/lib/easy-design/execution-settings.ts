import type { AppVersionInfo, NeteaseAccountStatus } from '@open-design/contracts';
import type { AgentInfo } from '../../types';
import { isVisibleLocalCliAgent } from '../../utils/visibleAgents';

export function usesLocalExecutionSettings(
  version: AppVersionInfo | null | undefined,
  account: NeteaseAccountStatus | null,
): boolean {
  return version?.easyDesign?.product === 'EasyDesign'
    || (account != null && account.state !== 'disabled');
}

export function isSettingsCliAgent(agent: AgentInfo, localOnly: boolean): boolean {
  return isVisibleLocalCliAgent(agent) && (!localOnly || agent.id !== 'amr');
}
