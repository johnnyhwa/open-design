import { useCallback, useEffect, useRef, useState } from 'react';
import type { NeteaseAccountStatus } from '@open-design/contracts';
import { isOpenDesignHostAvailable, openHostExternalUrl } from '@open-design/host';

async function requestAccount(command: 'status' | 'login' | 'cancel' | 'logout', signal: AbortSignal) {
  const response = await fetch('/api/account/' + command, {
    cache: 'no-store', signal, ...(command === 'status' ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    }),
  });
  if (!response.ok) throw new Error('Account request failed');
  return await response.json() as NeteaseAccountStatus;
}

export function useNeteaseAccount() {
  const [status, setStatus] = useState<NeteaseAccountStatus | null>(null);
  const [requestFailed, setRequestFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const read = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    if (operation.current || read.current) return;
    const active = new AbortController();
    read.current = active;
    try {
      const current = await requestAccount('status', active.signal);
      if (read.current === active) {
        setStatus(current);
        setRequestFailed(false);
      }
    } catch {
      if (read.current === active) setRequestFailed(true);
    } finally {
      if (read.current === active) read.current = null;
    }
  }, []);

  useEffect(() => {
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      read.current?.abort();
      read.current = null;
    };
  }, [refresh]);

  useEffect(() => () => {
    operation.current?.abort();
    operation.current = null;
  }, []);

  const expiresAt = status?.state === 'signed-in' ? status.profile.expiresAt : undefined;
  const checking = status?.state === 'pending' || requestFailed;
  useEffect(() => {
    if (checking) {
      const timer = window.setInterval(refresh, 2000);
      return () => window.clearInterval(timer);
    }
    if (expiresAt !== undefined) {
      const timer = window.setTimeout(() => {
        setStatus((current) => current?.state === 'signed-in' && current.profile.expiresAt <= Date.now()
          ? { state: 'signed-out' }
          : current);
        void refresh();
      }, Math.max(100, expiresAt - Date.now() + 50));
      return () => window.clearTimeout(timer);
    }
  }, [refresh, expiresAt, checking]);

  async function act(command: 'login' | 'cancel' | 'logout') {
    if (operation.current) return;
    const active = new AbortController();
    read.current?.abort();
    read.current = null;
    operation.current = active;
    let browser: Window | null = null;
    setBusy(true);
    try {
      const desktop = isOpenDesignHostAvailable();
      if (command === 'login' && !desktop) {
        try {
          browser = window.open('about:blank', '_blank');
          if (browser) browser.opener = null;
        } catch {
          browser?.close();
          browser = null;
        }
      }
      const next = await requestAccount(command, active.signal);
      if (operation.current !== active) return;
      setStatus(next);
      setRequestFailed(false);
      if (command === 'login' && next.state === 'pending') {
        if (desktop) await openHostExternalUrl(next.verificationUrl);
        else if (browser && !browser.closed) {
          browser.location.replace(next.verificationUrl);
          browser = null;
        }
      }
    } catch {
      if (operation.current === active) setRequestFailed(true);
    } finally {
      browser?.close();
      if (operation.current === active) {
        operation.current = null;
        setBusy(false);
      }
    }
  }

  return { status, busy, requestFailed, refresh, act };
}

export type NeteaseAccountControlState = ReturnType<typeof useNeteaseAccount>;
