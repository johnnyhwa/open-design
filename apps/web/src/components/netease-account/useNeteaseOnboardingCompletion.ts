import { useEffect, useRef } from 'react';
import type { NeteaseAccountStatus } from '@open-design/contracts';
import { navigate } from '../../router';

export function useNeteaseOnboardingCompletion(
  status: NeteaseAccountStatus | null,
  {
    active,
    setupCompleted,
    onCompleteOnboarding,
  }: {
    active: boolean;
    setupCompleted: boolean;
    onCompleteOnboarding: () => void;
  },
) {
  const completed = useRef(false);
  const state = status?.state;

  useEffect(() => {
    if (state !== 'signed-in') {
      completed.current = false;
      return;
    }
    if (!active || !setupCompleted || completed.current) return;
    completed.current = true;
    onCompleteOnboarding();
    navigate({ kind: 'home', view: 'home' }, { replace: true });
  }, [active, setupCompleted, onCompleteOnboarding, state]);
}
