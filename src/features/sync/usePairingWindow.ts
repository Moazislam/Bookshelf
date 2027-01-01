import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "@/services/api";
import { sync, type PairingWindow } from "@/services/sync";
import { useSync } from "@/stores/sync";

/** Renew well before expiry, because timers run late in a minimized window. */
const RENEW_BEFORE_MS = 60_000;
const MAX_RENEWALS = 5;
/** The window closes a moment before the news that a phone has connected. */
const CLOSED_GRACE_MS = 1_000;

// Opening and closing must reach the app in order, also when a view is replaced at once.
let calls: Promise<unknown> = Promise.resolve();
function inOrder<T>(call: () => Promise<T>): Promise<T> {
  const next = calls.then(call);
  calls = next.catch(() => {});
  return next;
}

const closeWindow = () =>
  void inOrder(async () => {
    if (useSync.getState().status?.enabled) await sync.cancelPairing();
  }).catch(() => {});

/** Keeps this computer open to a new device, with a fresh code, while `active`. */
export function usePairingWindow(active: boolean) {
  const pairingOpen = useSync((s) => Boolean(s.status?.pairingOpen));
  const prompted = useSync((s) => s.pairingPrompt !== null);
  const [shown, setShown] = useState<(PairingWindow & { expiresAt: number }) | null>(null);
  const [stopped, setStopped] = useState<string | null>(null);
  const request = useRef(0);
  const renewals = useRef(0);
  const sawOpen = useRef(false);
  const knownPeers = useRef(new Set<string>());

  const stop = useCallback((message: string) => {
    request.current++;
    sawOpen.current = false;
    setShown(null);
    setStopped(message);
    closeWindow();
  }, []);

  const open = useCallback(async () => {
    const id = ++request.current;
    setStopped(null);
    try {
      const next = await inOrder(sync.openPairing);
      if (request.current === id) setShown({ ...next, expiresAt: Date.now() + next.expiresInMs });
    } catch (e) {
      if (request.current === id) stop(errorMessage(e));
    }
  }, [stop]);

  const showNew = useCallback(() => {
    renewals.current = 0;
    knownPeers.current = new Set(useSync.getState().status?.peers.map((p) => p.deviceId));
    void open();
  }, [open]);

  const renew = useCallback(() => {
    if (renewals.current >= MAX_RENEWALS) return stop("The code is no longer active.");
    renewals.current++;
    void open();
  }, [open, stop]);

  useEffect(() => {
    if (!active) return;
    showNew();
    return () => {
      request.current++;
      sawOpen.current = false;
      setShown(null);
      closeWindow();
    };
  }, [active, showNew]);

  useEffect(() => {
    if (!shown || prompted) return;
    const timer = window.setTimeout(renew, Math.max(1_000, shown.expiresAt - RENEW_BEFORE_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [shown, prompted, renew]);

  useEffect(() => {
    if (!shown || prompted) return;
    if (pairingOpen) {
      sawOpen.current = true;
      return;
    }
    if (!sawOpen.current) return;
    const timer = window.setTimeout(() => {
      if (useSync.getState().status?.peers.some((p) => !knownPeers.current.has(p.deviceId))) return;
      if (Date.now() >= shown.expiresAt - CLOSED_GRACE_MS) renew();
      else stop("Too many tries did not work, so BookShelf stopped accepting new devices.");
    }, CLOSED_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [shown, prompted, pairingOpen, renew, stop]);

  return { qr: shown?.qr ?? null, ready: shown !== null, stopped, stop, showNew };
}
