import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button, Spinner } from "@/components/ui";
import type { QrPicture } from "@/services/sync";
import { useSync } from "@/stores/sync";
import { FirewallNotice } from "./FirewallNotice";
import { formatDeviceAddress } from "./helpers";

const QUIET_ZONE = 4;

function QrImage({ qr }: { qr: QrPicture }) {
  const side = qr.size + QUIET_ZONE * 2;
  // Dark on white in every theme: many scanners cannot read an inverted code.
  return (
    <svg
      role="img"
      aria-label="Pairing code. Scan it with BookShelf on your phone."
      viewBox={`${-QUIET_ZONE} ${-QUIET_ZONE} ${side} ${side}`}
      shapeRendering="crispEdges"
      className="size-full"
    >
      <rect x={-QUIET_ZONE} y={-QUIET_ZONE} width={side} height={side} fill="#fff" />
      <path d={qr.path} fill="#000" />
    </svg>
  );
}

function ThisAddress() {
  const status = useSync((s) => s.status);
  const [copied, setCopied] = useState(false);
  const address = status && formatDeviceAddress(status.addresses, status.port);
  if (!status || !address) return null;
  const others = status.addresses
    .slice(1)
    .map((ip) => formatDeviceAddress([ip], status.port))
    .join(", ");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <div className="mt-2">
      <p>If it isn&apos;t in the list, type this address on your phone:</p>
      <div className="mt-1 flex items-center gap-2">
        <bdi dir="ltr" className="selectable font-mono text-fg">
          {address}
        </bdi>
        <Button size="sm" variant="ghost" aria-label="Copy address" onClick={() => void copy()}>
          {copied ? <Check className="text-success" /> : <Copy />} {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      {others && <p className="selectable break-words">If that does not connect, try {others}.</p>}
    </div>
  );
}

export function ShowCode({
  qr,
  ready,
  stopped,
  note,
  onShowNew,
  onOtherComputer,
}: {
  qr: QrPicture | null;
  ready: boolean;
  stopped: string | null;
  note: string | null;
  onShowNew: () => void;
  onOtherComputer: () => void;
}) {
  return (
    <div className="space-y-4">
      <FirewallNotice />
      <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-start">
        <div className="grid aspect-square w-72 max-w-full shrink-0 place-items-center overflow-hidden rounded-xl border border-border bg-white text-center text-[13px] text-neutral-700">
          {stopped ? (
            <p className="px-4 font-medium">Pairing stopped</p>
          ) : qr ? (
            <QrImage qr={qr} />
          ) : ready ? (
            <p className="px-4">This computer isn&apos;t on a network. Connect it to your Wi-Fi, then show a new code.</p>
          ) : (
            <span role="status" aria-label="Making a code">
              <Spinner className="size-5" />
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-3 text-[14px]">
          {stopped ? (
            <p role="alert">{stopped}</p>
          ) : (
            <ol className="list-decimal space-y-2 ps-5">
              <li>Connect your phone to the same Wi-Fi as this computer.</li>
              <li>
                Open BookShelf on it and choose <strong className="font-medium">Sync with computer</strong> on Home, or{" "}
                <strong className="font-medium">Add a device</strong> in Settings &gt; Devices.
              </li>
              <li>Point the phone at this code.</li>
            </ol>
          )}
          <p role="status" aria-live="polite" className="text-[13px] text-muted">
            {!stopped && note}
          </p>
          {(stopped || (ready && !qr)) && (
            <Button variant="primary" onClick={onShowNew}>
              Show a new code
            </Button>
          )}
        </div>
      </div>

      <details className="border-t border-border pt-3 text-[13px] text-muted">
        <summary className="cursor-pointer font-medium text-fg">Can&apos;t scan, or no camera?</summary>
        <p className="mt-2">
          Choose <strong className="font-medium">Can&apos;t scan? Pick from list</strong> on your phone, then choose this computer.
        </p>
        <ThisAddress />
        <Button variant="link" size="sm" className="mt-2 px-0" onClick={onOtherComputer}>
          Connect to another computer
        </Button>
      </details>
    </div>
  );
}
