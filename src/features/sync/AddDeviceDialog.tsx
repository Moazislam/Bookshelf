import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, Laptop, RefreshCw, Smartphone, Wifi } from "lucide-react";
import { Button, Dialog, DialogContent, DialogFooter, Field, Input, Spinner } from "@/components/ui";
import { errorMessage } from "@/services/api";
import { sync, type FoundDevice } from "@/services/sync";
import { useSync } from "@/stores/sync";
import { formatDeviceAddress, formatPairingCode, isPhonePlatform } from "./helpers";

export function AddDeviceDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const status = useSync((s) => s.status);
  const pairingPrompt = useSync((s) => s.pairingPrompt);
  const pairingEnded = useSync((s) => s.pairingEnded);
  const setPairingDialogOpen = useSync((s) => s.setPairingDialogOpen);
  const clearPairingPrompt = useSync((s) => s.clearPairingPrompt);
  const openPreview = useSync((s) => s.openPreview);

  const supportsListening = Boolean(status?.supportsListening);
  const [mode, setMode] = useState<"listen" | "connect">(supportsListening ? "listen" : "connect");
  const [searching, setSearching] = useState(false);
  const [found, setFound] = useState<FoundDevice[]>([]);
  const [searchedOnce, setSearchedOnce] = useState(false);
  const [address, setAddress] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [answeredYes, setAnsweredYes] = useState(false);
  const [answering, setAnswering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const noButtonRef = useRef<HTMLButtonElement>(null);
  const pairingOpenRef = useRef(false);
  const seenPairingOpenRef = useRef(false);
  const ownCancelRef = useRef(false);
  const completedRef = useRef(false);
  const attemptRef = useRef(0);
  const endedAttemptRef = useRef<number | null>(null);
  const errorShownAttemptRef = useRef<number | null>(null);
  const peersBeforeRef = useRef<Set<string>>(new Set());
  const handledEndedIdRef = useRef<number>(0);

  const showErrorOnce = useCallback((attempt: number, msg: string | null) => {
    if (!msg) return;
    if (errorShownAttemptRef.current === attempt) return;
    errorShownAttemptRef.current = attempt;
    setError(msg);
  }, []);

  const pendingSearch = useRef<Promise<FoundDevice[]> | null>(null);
  const searchFailed = useRef(false);
  const [searchRequest, setSearchRequest] = useState(0);
  const canSearch = open && mode === "connect" && status?.enabled && !connecting && !pairingPrompt;

  useEffect(() => {
    if (!open) searchFailed.current = false;
    if (!canSearch || searchFailed.current || completedRef.current) return;
    let active = true;
    let timer: number | undefined;
    let previous: FoundDevice[] = [];
    const search = async () => {
      // A previous view's native browse may still be finishing.
      if (pendingSearch.current) await pendingSearch.current.catch(() => {});
      if (!active) return;
      setSearching(true);
      try {
        pendingSearch.current = sync.findDevices();
        const devices = await pendingSearch.current;
        if (!active) return;
        // Wi-Fi often drops a single answer, so a device leaves the list after two misses.
        const missed = previous.filter((old) => !devices.some((d) => d.name === old.name || d.address === old.address));
        setFound([...devices, ...missed]);
        previous = devices;
        timer = window.setTimeout(() => void search(), 1500);
      } catch (e) {
        if (!active) return;
        searchFailed.current = true;
        setError((previous) => previous ?? errorMessage(e));
      } finally {
        pendingSearch.current = null;
        if (active) {
          setSearching(false);
          setSearchedOnce(true);
        }
      }
    };
    void search();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [canSearch, open, searchRequest]);

  const searchDevices = () => {
    searchFailed.current = false;
    setError(null);
    setSearchRequest((request) => request + 1);
  };

  const startListening = useCallback(async () => {
    if (!useSync.getState().status?.enabled) return;
    attemptRef.current++;
    errorShownAttemptRef.current = null;
    endedAttemptRef.current = null;
    completedRef.current = false;
    ownCancelRef.current = false;
    seenPairingOpenRef.current = false;
    setError(null);
    setAnsweredYes(false);
    setAnswering(false);
    try {
      await sync.openPairing();
      pairingOpenRef.current = true;
    } catch (e) {
      showErrorOnce(attemptRef.current, errorMessage(e));
    }
  }, [showErrorOnce]);

  const stopPairingIfActive = useCallback(() => {
    if (pairingOpenRef.current || connecting || useSync.getState().pairingPrompt) {
      pairingOpenRef.current = false;
      ownCancelRef.current = true;
      seenPairingOpenRef.current = false;
      if (useSync.getState().status?.enabled) {
        void sync.cancelPairing().catch(() => {});
      }
    }
  }, [connecting]);

  const finishPairing = useCallback(
    async (pairedDeviceId?: string) => {
      if (completedRef.current) return;
      completedRef.current = true;
      pairingOpenRef.current = false;
      seenPairingOpenRef.current = false;
      setConnecting(false);
      setAnsweredYes(false);
      setAnswering(false);
      clearPairingPrompt();
      let latest = useSync.getState().status;
      try {
        latest = await sync.status();
        useSync.setState({ status: latest });
      } catch {
        /* use existing store status */
      }
      onOpenChange(false);
      const targetId =
        pairedDeviceId ??
        latest?.peers.find((p) => p.state === "firstMerge" && !peersBeforeRef.current.has(p.deviceId))?.deviceId ??
        latest?.peers.find((p) => p.state === "firstMerge")?.deviceId;
      if (targetId) {
        void openPreview(targetId, "firstMerge");
      }
    },
    [clearPairingPrompt, onOpenChange, openPreview],
  );

  // Sync open state with the store and kick off initial listening or discovery.
  useEffect(() => {
    setPairingDialogOpen(open);
    if (!open) return;
    const currentStatus = useSync.getState().status;
    peersBeforeRef.current = new Set((currentStatus?.peers ?? []).map((p) => p.deviceId));
    completedRef.current = false;
    ownCancelRef.current = false;
    seenPairingOpenRef.current = false;
    endedAttemptRef.current = null;
    errorShownAttemptRef.current = null;
    handledEndedIdRef.current = useSync.getState().pairingEnded?.id ?? 0;
    setError(null);
    setAddress("");
    setFound([]);
    setSearchedOnce(false);
    setConnecting(false);
    setAnsweredYes(false);
    setAnswering(false);
    setCopied(false);

    const initialMode = currentStatus?.supportsListening ? "listen" : "connect";
    setMode(initialMode);
    if (initialMode === "listen") {
      void startListening();
    }

    return () => {
      setPairingDialogOpen(false);
      seenPairingOpenRef.current = false;
      if (!completedRef.current && pairingOpenRef.current && useSync.getState().status?.enabled) {
        pairingOpenRef.current = false;
        ownCancelRef.current = true;
        void sync.cancelPairing().catch(() => {});
      }
    };
  }, [open, setPairingDialogOpen, startListening]);

  // Focus the safe choice ("No") as soon as the 6-digit code appears.
  useEffect(() => {
    if (open && pairingPrompt && !answeredYes) {
      noButtonRef.current?.focus();
    }
  }, [open, pairingPrompt, answeredYes]);

  // Handle sync-pairing-ended events while the dialog is open.
  useEffect(() => {
    if (!open || !pairingEnded || pairingEnded.id === handledEndedIdRef.current) return;
    handledEndedIdRef.current = pairingEnded.id;
    endedAttemptRef.current = attemptRef.current;
    seenPairingOpenRef.current = false;
    setConnecting(false);
    setAnsweredYes(false);
    setAnswering(false);
    if (pairingEnded.paired) {
      void finishPairing();
      return;
    }
    pairingOpenRef.current = false;
    showErrorOnce(attemptRef.current, pairingEnded.message);
  }, [open, pairingEnded, finishPairing, showErrorOnce]);

  // Detect the pairing window expiring silently in listen mode.
  useEffect(() => {
    if (!open || mode !== "listen") {
      seenPairingOpenRef.current = false;
      return;
    }
    if (pairingPrompt) {
      seenPairingOpenRef.current = false;
      return;
    }
    if (status?.pairingOpen) {
      seenPairingOpenRef.current = true;
      return;
    }
    if (seenPairingOpenRef.current) {
      seenPairingOpenRef.current = false;
      if (
        !completedRef.current &&
        !ownCancelRef.current &&
        endedAttemptRef.current !== attemptRef.current &&
        errorShownAttemptRef.current !== attemptRef.current
      ) {
        pairingOpenRef.current = false;
        showErrorOnce(attemptRef.current, "No device connected in time.");
      }
    }
  }, [open, mode, status?.pairingOpen, pairingPrompt, showErrorOnce]);

  const connectTo = async (target: string) => {
    const trimmed = target.trim();
    if (!trimmed || !useSync.getState().status?.enabled) return;
    const attempt = ++attemptRef.current;
    errorShownAttemptRef.current = null;
    completedRef.current = false;
    setError(null);
    setConnecting(true);
    setAnsweredYes(false);
    setAnswering(false);
    try {
      const peer = await sync.pairWith(trimmed);
      await finishPairing(peer.deviceId);
    } catch (e) {
      setConnecting(false);
      setAnsweredYes(false);
      setAnswering(false);
      clearPairingPrompt();
      if (!completedRef.current) {
        showErrorOnce(attempt, errorMessage(e));
      }
    }
  };

  const answer = async (accept: boolean) => {
    if (!useSync.getState().status?.enabled) return;
    setAnswering(true);
    setError(null);
    try {
      await sync.answerPairing(accept);
      if (accept) {
        setAnsweredYes(true);
      } else {
        clearPairingPrompt();
        setConnecting(false);
        setAnsweredYes(false);
        if (mode === "listen") {
          pairingOpenRef.current = false;
          ownCancelRef.current = true;
          seenPairingOpenRef.current = false;
        }
      }
    } catch (e) {
      showErrorOnce(attemptRef.current, errorMessage(e));
    } finally {
      setAnswering(false);
    }
  };

  const cancelActive = async () => {
    if (!useSync.getState().status?.enabled) return;
    pairingOpenRef.current = false;
    ownCancelRef.current = true;
    seenPairingOpenRef.current = false;
    setConnecting(false);
    setAnsweredYes(false);
    setAnswering(false);
    clearPairingPrompt();
    try {
      await sync.cancelPairing();
    } catch {
      /* ignore */
    }
  };

  const switchToConnect = async () => {
    if (pairingOpenRef.current && useSync.getState().status?.enabled) {
      pairingOpenRef.current = false;
      ownCancelRef.current = true;
      seenPairingOpenRef.current = false;
      await sync.cancelPairing().catch(() => {});
    }
    setMode("connect");
    searchDevices();
  };

  const switchToListen = () => {
    setError(null);
    setConnecting(false);
    setMode("listen");
    void startListening();
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      stopPairingIfActive();
    }
    onOpenChange(next);
  };

  const deviceAddress = status ? formatDeviceAddress(status.addresses, status.port) : null;
  const alternatives = status?.addresses
    .slice(1)
    .map((ip) => formatDeviceAddress([ip], status.port))
    .join(", ");
  const copyAddress = async () => {
    if (!deviceAddress || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(deviceAddress);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable */
    }
  };

  const codeDisplay = pairingPrompt ? formatPairingCode(pairingPrompt.code) : null;
  const OtherIcon = pairingPrompt && isPhonePlatform(pairingPrompt.platform) ? Smartphone : Laptop;
  const busyPairing = Boolean(pairingPrompt || connecting);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        title="Add a device"
        className="max-md:h-[85dvh]"
        onOpenAutoFocus={(e) => {
          if (pairingPrompt && !answeredYes) {
            e.preventDefault();
            noButtonRef.current?.focus();
          }
        }}
        onInteractOutside={(e) => {
          if (busyPairing) e.preventDefault();
        }}
      >
        {pairingPrompt && codeDisplay ? (
          answeredYes ? (
            <div className="space-y-4 py-2">
              <div role="status" aria-live="polite" className="flex items-center gap-3 rounded-xl border border-border bg-bg-subtle p-4">
                <Spinner className="size-4 shrink-0 text-accent" />
                <div className="min-w-0 text-[14px] font-medium">
                  Waiting for <bdi dir="auto">{pairingPrompt.deviceName}</bdi>…
                </div>
              </div>
              <p className="text-[13px] text-muted">
                Confirm the same code on <bdi dir="auto">{pairingPrompt.deviceName}</bdi> to finish connecting.
              </p>
              <DialogFooter>
                <Button onClick={() => void cancelActive()}>Cancel</Button>
              </DialogFooter>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center gap-2.5 text-[14px] font-medium">
                <OtherIcon aria-hidden="true" className="size-4 shrink-0 text-muted" />
                <span className="min-w-0 truncate">
                  <bdi dir="auto">{pairingPrompt.deviceName}</bdi>
                </span>
              </div>
              <p
                dir="ltr"
                className="rounded-xl border border-border bg-bg-subtle px-4 py-5 text-center font-mono text-3xl font-semibold tracking-[0.2em] tabular-nums"
              >
                <span aria-hidden="true">{codeDisplay.grouped}</span>
                <span className="sr-only">Code {codeDisplay.spoken}</span>
              </p>
              <p className="text-[14px] font-medium">
                Is the same code on <bdi dir="auto">{pairingPrompt.deviceName}</bdi>?
              </p>
              <p className="text-[13px] text-muted">If the code is different, someone else may be trying to connect, so choose No.</p>
              <DialogFooter>
                <Button ref={noButtonRef} disabled={answering} onClick={() => void answer(false)}>
                  No
                </Button>
                <Button variant="primary" disabled={answering} onClick={() => void answer(true)}>
                  Yes, it matches
                </Button>
              </DialogFooter>
            </div>
          )
        ) : mode === "listen" ? (
          <div className="space-y-4">
            <div role="status" aria-live="polite" className="flex items-center gap-3 rounded-xl border border-border bg-bg-subtle p-4">
              {error ? (
                <Wifi aria-hidden="true" className="size-4 shrink-0 text-muted" />
              ) : (
                <Spinner className="size-4 shrink-0 text-accent" />
              )}
              <span className="text-[14px] font-medium">{error ? "Pairing stopped" : "Waiting for your other device…"}</span>
            </div>

            {error && (
              <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-[13px] text-danger">
                {error}
              </div>
            )}

            <ol className="list-decimal space-y-1.5 ps-5 text-[13px] text-muted">
              <li>Open BookShelf on your phone or other computer on the same Wi-Fi.</li>
              <li>Go to Settings &gt; Devices and choose Add a device.</li>
              <li>Choose this device from the list, or type the address below.</li>
            </ol>

            {deviceAddress ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-subtle">This computer&apos;s address</div>
                  <div className="selectable truncate font-mono text-[13px] text-fg">
                    <bdi dir="ltr">{deviceAddress}</bdi>
                  </div>
                </div>
                <Button size="sm" variant="ghost" aria-label="Copy address" onClick={() => void copyAddress()}>
                  {copied ? <Check className="text-success" /> : <Copy />}
                  {copied ? "Copied" : "Copy"}
                </Button>
              </div>
            ) : (
              <p className="text-[13px] text-muted">Address unavailable. Check that this computer is connected to Wi-Fi.</p>
            )}

            {deviceAddress && alternatives && (
              <p className="selectable break-words text-[12px] text-muted">If that does not connect, try {alternatives}.</p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <Button variant="link" size="sm" onClick={() => void switchToConnect()}>
                Connect to another computer
              </Button>
              {error && (
                <Button size="sm" onClick={() => void startListening()}>
                  Try again
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {!supportsListening && (
              <p className="text-[13px] text-muted">Two phones cannot sync with each other yet. Connect each phone to a computer.</p>
            )}

            {error && (
              <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-[13px] text-danger">
                {error}
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[13px] font-medium">Devices on your Wi-Fi</h3>
                <Button size="sm" variant="ghost" disabled={searching || connecting} onClick={searchDevices}>
                  {searching ? <Spinner className="size-3.5" /> : <RefreshCw />} Search again
                </Button>
              </div>

              {connecting ? (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center justify-between gap-3 rounded-xl border border-border bg-bg-subtle p-4"
                >
                  <div className="flex items-center gap-3">
                    <Spinner className="size-4 shrink-0 text-accent" />
                    <span className="text-[13px] font-medium">Connecting…</span>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => void cancelActive()}>
                    Cancel
                  </Button>
                </div>
              ) : searching && !searchedOnce ? (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-3 rounded-xl border border-border bg-bg-subtle p-4 text-[13px] text-muted"
                >
                  <Spinner className="size-4 shrink-0" /> Searching for devices…
                </div>
              ) : found.length > 0 ? (
                <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
                  {found.map((device) => (
                    <li key={device.address}>
                      <button
                        type="button"
                        disabled={connecting}
                        onClick={() => void connectTo(device.address)}
                        className="flex min-h-12 w-full items-center justify-between gap-3 px-3.5 py-2.5 text-start hover:bg-bg-subtle active:bg-bg-subtle disabled:opacity-50"
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <Laptop aria-hidden="true" className="size-4 shrink-0 text-muted" />
                          <span className="min-w-0">
                            <span className="block truncate text-[14px] font-medium">
                              <bdi dir="auto">{device.name}</bdi>
                            </span>
                            <span className="block truncate font-mono text-[12px] text-subtle">
                              <bdi dir="ltr">{device.address}</bdi>
                            </span>
                          </span>
                        </span>
                        <span className="shrink-0 text-[13px] font-medium text-accent">Connect</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : searchedOnce ? (
                <p role="status" aria-live="polite" className="rounded-xl border border-border bg-bg-subtle p-3.5 text-[13px] text-muted">
                  No devices found. Open BookShelf on the computer, go to Settings &gt; Devices &gt; Add a device, check that both use the
                  same Wi-Fi, and allow BookShelf if Windows asks about the firewall.
                </p>
              ) : null}
            </div>

            <form
              className="space-y-2 border-t border-border pt-4"
              onSubmit={(e) => {
                e.preventDefault();
                void connectTo(address);
              }}
            >
              <Field label="Type the address" hint="For example, 192.168.1.12:47656">
                <div className="flex gap-2">
                  <Input
                    dir="ltr"
                    value={address}
                    disabled={connecting}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="192.168.1.12:47656"
                    aria-label="Type the address"
                  />
                  <Button type="submit" variant="primary" disabled={connecting || !address.trim()}>
                    Connect
                  </Button>
                </div>
              </Field>
            </form>

            {supportsListening && (
              <div className="border-t border-border pt-3">
                <Button variant="link" size="sm" disabled={connecting} onClick={switchToListen}>
                  Wait for another device instead
                </Button>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
