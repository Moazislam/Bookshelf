import { useEffect, useRef, useState } from "react";
import { Laptop, RefreshCw } from "lucide-react";
import { Button, Field, Input, Spinner } from "@/components/ui";
import { errorMessage } from "@/services/api";
import { sync, type FoundDevice } from "@/services/sync";

const SEARCH_GAP_MS = 1_500;
// A search the last view started may still be running in the app.
let running: Promise<FoundDevice[]> | null = null;

function useFoundDevices(onError: (message: string | null) => void) {
  const [searching, setSearching] = useState(false);
  const [found, setFound] = useState<FoundDevice[] | null>(null);
  const [round, setRound] = useState(0);
  const report = useRef(onError);
  useEffect(() => {
    report.current = onError;
  }, [onError]);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    let previous: FoundDevice[] = [];
    const search = async () => {
      if (running) await running.catch(() => {});
      if (!active) return;
      setSearching(true);
      const current = sync.findDevices();
      running = current;
      try {
        const devices = await current;
        if (!active) return;
        // Wi-Fi often drops a single answer, so a device leaves the list after two misses.
        const missed = previous.filter((old) => !devices.some((d) => d.name === old.name || d.address === old.address));
        setFound([...devices, ...missed]);
        previous = devices;
        timer = window.setTimeout(() => void search(), SEARCH_GAP_MS);
      } catch (e) {
        if (!active) return;
        setFound((devices) => devices ?? []);
        report.current(errorMessage(e));
      } finally {
        if (running === current) running = null;
        if (active) setSearching(false);
      }
    };
    void search();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [round]);

  return { searching, found, searchAgain: () => setRound((n) => n + 1) };
}

export function DeviceList({
  onConnect,
  onError,
  switchLabel,
  onSwitch,
}: {
  onConnect: (address: string) => void;
  onError: (message: string | null) => void;
  switchLabel: string;
  onSwitch: () => void;
}) {
  const { searching, found, searchAgain } = useFoundDevices(onError);
  const [address, setAddress] = useState("");

  return (
    <div className="space-y-4">
      <p className="text-[14px]">
        On your computer, open BookShelf and choose <strong className="font-medium">Sync with phone</strong>, or{" "}
        <strong className="font-medium">Add a device</strong> in Settings &gt; Devices. Then pick it here.
      </p>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[13px] font-medium">Computers on your Wi-Fi</h3>
          <Button
            size="sm"
            variant="ghost"
            disabled={searching}
            onClick={() => {
              onError(null);
              searchAgain();
            }}
          >
            {searching ? <Spinner className="size-3.5" /> : <RefreshCw />} Search again
          </Button>
        </div>

        {found === null ? (
          <div role="status" className="flex items-center gap-3 rounded-xl border border-border bg-bg-subtle p-4 text-[13px] text-muted">
            <Spinner className="size-4 shrink-0" /> Searching for computers…
          </div>
        ) : found.length > 0 ? (
          <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
            {found.map((device) => (
              <li key={device.address}>
                <button
                  type="button"
                  onClick={() => onConnect(device.address)}
                  className="flex min-h-12 w-full items-center justify-between gap-3 px-3.5 py-2.5 text-start hover:bg-bg-subtle active:bg-bg-subtle"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Laptop aria-hidden="true" className="size-4 shrink-0 text-muted" />
                    <span className="truncate text-[14px] font-medium">
                      <bdi dir="auto">{device.name}</bdi>
                    </span>
                  </span>
                  <span className="shrink-0 text-[13px] font-medium text-accent">Connect</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status" className="rounded-xl border border-border bg-bg-subtle p-3.5 text-[13px] text-muted">
            No computers found yet. Still looking.
          </p>
        )}
      </div>

      <details className="border-t border-border pt-3 text-[13px]">
        <summary className="cursor-pointer font-medium">Can&apos;t find it?</summary>
        <p className="mt-2 text-muted">
          Check that both devices use the same Wi-Fi, and allow BookShelf if Windows asks about the firewall. Some guest and public networks
          keep devices apart.
        </p>
        <form
          className="mt-3"
          onSubmit={(e) => {
            e.preventDefault();
            onConnect(address.trim());
          }}
        >
          <Field label="Type the address shown on the computer" hint="For example, 192.168.1.12:47656">
            <div className="flex gap-2">
              <Input
                dir="ltr"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="192.168.1.12:47656"
                aria-label="Address shown on the computer"
              />
              <Button type="submit" variant="primary" disabled={!address.trim()}>
                Connect
              </Button>
            </div>
          </Field>
        </form>
      </details>

      <Button variant="link" size="sm" className="px-0 max-md:min-h-11" onClick={onSwitch}>
        {switchLabel}
      </Button>
    </div>
  );
}
