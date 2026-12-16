import { useEffect, useRef } from 'react';
import type { NeteaseAccountStatus } from '@open-design/contracts';
import { navigate } from '../../router';

export function useNeteaseOnboardingCompletion(
  status: NeteaseAccountStatus | null,
  active: boolean,
  onCompleteOnboarding: () => void,
) {
  const completed = useRef(false);
  const state = status?.state;

  useEffect(() => {
    if (state !== 'signed-in') {
      completed.current = false;
      return;
    }
    if (!active || completed.current) return;
    completed.current = true;
    onCompleteOnboarding();
    navigate({ kind: 'home', view: 'home' }, { replace: true });
  }, [active, onCompleteOnboarding, state]);
}
