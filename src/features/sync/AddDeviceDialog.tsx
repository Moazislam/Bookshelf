import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Dialog, DialogContent, Spinner } from "@/components/ui";
import { errorMessage } from "@/services/api";
import { sync, type SyncPeer } from "@/services/sync";
import { useSync } from "@/stores/sync";
import { CodeScanner } from "./CodeScanner";
import { CompareCode } from "./CompareCode";
import { DeviceList } from "./DeviceList";
import { codeProblemText } from "./helpers";
import { ShowCode } from "./ShowCode";
import { usePairingWindow } from "./usePairingWindow";

type View = "show" | "scan" | "list";

export function AddDeviceDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const listens = useSync((s) => Boolean(s.status?.supportsListening));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Add a device"
        wide={listens}
        className="max-md:h-[85dvh]"
        // A stray click must not end pairing halfway.
        onInteractOutside={(e) => e.preventDefault()}
      >
        {open && <AddDevice onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function AddDevice({ onDone }: { onDone: () => void }) {
  const listens = useSync((s) => Boolean(s.status?.supportsListening));
  const prompt = useSync((s) => s.pairingPrompt);
  const ended = useSync((s) => s.pairingEnded);
  const setPairingDialogOpen = useSync((s) => s.setPairingDialogOpen);
  const clearPrompt = useSync((s) => s.clearPairingPrompt);
  const openPreview = useSync((s) => s.openPreview);

  const [view, setView] = useState<View>(listens ? "show" : "scan");
  const [connecting, setConnecting] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [answering, setAnswering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const pairing = usePairingWindow(view === "show");
  const { stop: stopPairing } = pairing;

  const attempt = useRef(0);
  const scanned = useRef(false);
  const prompted = useRef(false);
  const done = useRef(false);
  const handledEnd = useRef(useSync.getState().pairingEnded?.id ?? 0);
  const peersBefore = useRef(new Set(useSync.getState().status?.peers.map((p) => p.deviceId)));

  useEffect(() => {
    setPairingDialogOpen(true);
    const outgoing = attempt;
    return () => {
      setPairingDialogOpen(false);
      // Closing the dialog also ends a connection this device started.
      if (outgoing.current > 0 && !done.current && useSync.getState().status?.enabled) void sync.cancelPairing().catch(() => {});
    };
  }, [setPairingDialogOpen]);

  const reset = useCallback(() => {
    setConnecting(false);
    setConfirmed(false);
    setAnswering(false);
    clearPrompt();
  }, [clearPrompt]);

  const finish = useCallback(
    async (pairedId?: string) => {
      if (done.current) return;
      done.current = true;
      let latest = useSync.getState().status;
      try {
        latest = await sync.status();
        useSync.setState({ status: latest });
      } catch {
        /* the stored status will do */
      }
      onDone();
      const waiting = latest?.peers.filter((p) => p.state === "firstMerge") ?? [];
      const id = pairedId ?? (waiting.find((p) => !peersBefore.current.has(p.deviceId)) ?? waiting[0])?.deviceId;
      if (id) void openPreview(id, "firstMerge");
    },
    [onDone, openPreview],
  );

  useEffect(() => {
    if (prompt) prompted.current = true;
  }, [prompt]);

  useEffect(() => {
    if (!ended || ended.id === handledEnd.current) return;
    handledEnd.current = ended.id;
    const compared = prompted.current;
    prompted.current = false;
    if (ended.paired) return void finish();
    // The answer to a scanned code says more than this event does.
    if (scanned.current) return;
    reset();
    if (view !== "show") setError((shown) => shown ?? ended.message);
    else if (compared) stopPairing(ended.message ?? "The devices did not connect.");
    else setNote("A phone could not connect. Scan the code again.");
  }, [ended, finish, reset, stopPairing, view]);

  const connect = async (start: () => Promise<SyncPeer>) => {
    const id = ++attempt.current;
    setError(null);
    setConnecting(true);
    try {
      const peer = await start();
      if (attempt.current === id) await finish(peer.deviceId);
    } catch (e) {
      if (attempt.current !== id) return;
      reset();
      setError((shown) => shown ?? errorMessage(e));
    }
  };

  const connectByCode = (code: string) => {
    scanned.current = true;
    void connect(async () => {
      const result = await sync.pairWithCode(code);
      if (!result.peer) throw new Error(codeProblemText(result));
      return result.peer;
    });
  };

  const connectByAddress = (address: string) => {
    scanned.current = false;
    void connect(() => sync.pairWith(address));
  };

  const cancel = () => {
    attempt.current++;
    reset();
    if (view === "show") stopPairing("You canceled this connection.");
    else void sync.cancelPairing().catch(() => {});
  };

  const answer = async (accept: boolean) => {
    setAnswering(true);
    try {
      await sync.answerPairing(accept);
      if (accept) return setConfirmed(true);
      attempt.current++;
      reset();
      if (view === "show") stopPairing("You chose No, so nothing was connected.");
      else setError("You chose No, so nothing was connected.");
    } catch (e) {
      reset();
      if (view === "show") stopPairing(errorMessage(e));
      else setError(errorMessage(e));
    } finally {
      setAnswering(false);
    }
  };

  const change = (next: View) => {
    setError(null);
    setNote(null);
    setView(next);
  };

  if (prompt) {
    return (
      <CompareCode
        prompt={prompt}
        confirmed={confirmed}
        busy={answering}
        scanning={view === "show"}
        onAnswer={(yes) => void answer(yes)}
        onCancel={cancel}
      />
    );
  }
  if (connecting) {
    return (
      <div role="status" className="flex items-center justify-between gap-3 rounded-xl border border-border bg-bg-subtle p-4">
        <span className="flex items-center gap-3 text-[14px] font-medium">
          <Spinner className="size-4 shrink-0 text-accent" /> Connecting to your computer…
        </span>
        <Button size="sm" variant="ghost" onClick={cancel}>
          Cancel
        </Button>
      </div>
    );
  }
  if (view === "show") {
    return (
      <ShowCode
        qr={pairing.qr}
        ready={pairing.ready}
        stopped={pairing.stopped}
        note={note}
        onShowNew={() => {
          setNote(null);
          pairing.showNew();
        }}
        onOtherComputer={() => change("list")}
      />
    );
  }
  const alert = error && (
    <p role="alert" className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-[13px] text-danger">
      {error}
    </p>
  );
  if (view === "scan") {
    return error ? (
      <div className="space-y-4">
        {alert}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => change("scan")}>
            Scan again
          </Button>
          <Button onClick={() => change("list")}>Pick from list</Button>
        </div>
      </div>
    ) : (
      <CodeScanner onCode={connectByCode} onPickFromList={() => change("list")} />
    );
  }
  return (
    <div className="space-y-4">
      {alert}
      <DeviceList
        onConnect={connectByAddress}
        onError={(message) => setError((shown) => (message === null ? null : (shown ?? message)))}
        switchLabel={listens ? "Show a code for my phone instead" : "Scan a code instead"}
        onSwitch={() => change(listens ? "show" : "scan")}
      />
    </div>
  );
}
