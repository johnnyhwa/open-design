import { createContext, useContext } from 'react';
import type { NeteaseAccountStatus } from '@open-design/contracts';
import type { EntryHomeView, Route } from '../../router';
import type { NeteaseAccountControlState } from './useNeteaseAccount';

export const NeteaseAccountContext = createContext<NeteaseAccountControlState>({
  status: { state: 'disabled' },
  busy: false,
  requestFailed: false,
  refresh: async () => {},
  act: async () => {},
});

export function useNeteaseAccountContext() {
  return useContext(NeteaseAccountContext);
}

export function hidesCloudPromotions(status: NeteaseAccountStatus | null) {
  return status?.state === 'signed-in';
}

export function hidesCloudHomeAccount(
  { status, requestFailed }: Pick<NeteaseAccountControlState, 'status' | 'requestFailed'>,
  cloudSignedIn: boolean,
) {
  return hidesCloudPromotions(status)
    || (cloudSignedIn && (status ? status.state !== 'disabled' : !requestFailed));
}

const openIdFirstEntryViews: readonly EntryHomeView[] = [
  'home', 'drafts', 'all-projects', 'design-systems', 'plugins', 'community',
];

export function hidesCloudEntryChrome(
  view: EntryHomeView,
  account: Pick<NeteaseAccountControlState, 'status' | 'requestFailed'>,
  cloudSignedIn: boolean,
) {
  return openIdFirstEntryViews.includes(view)
    ? hidesCloudHomeAccount(account, cloudSignedIn)
    : hidesCloudPromotions(account.status);
}

export function defersCloudRedirectForEntry(
  route: Route,
  { status, requestFailed }: Pick<NeteaseAccountControlState, 'status' | 'requestFailed'>,
) {
  return route.kind === 'home' && route.view !== 'onboarding'
    && (status?.state === 'signed-in' || (status === null && !requestFailed));
}
