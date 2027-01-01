import { useEffect, useState } from "react";
import { Button, Spinner } from "@/components/ui";
import { cn } from "@/utils";
import { useQrScanner } from "./useQrScanner";

const SLOW_SCAN_MS = 10_000;

export function CodeScanner({ onCode, onPickFromList }: { onCode: (code: string) => void; onPickFromList: () => void }) {
  const { video, phase, foreign, retry } = useQrScanner(onCode);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (phase !== "scanning") return;
    const timer = window.setTimeout(() => setSlow(true), SLOW_SCAN_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  const live = phase === "starting" || phase === "scanning";

  return (
    <div className="space-y-4">
      <p className="text-[14px]">
        On your computer, open BookShelf and choose <strong className="font-medium">Sync with phone</strong>, or{" "}
        <strong className="font-medium">Add a device</strong> in Settings &gt; Devices. Then point this phone at the code.
      </p>

      <div className="relative mx-auto aspect-square w-full max-w-[min(20rem,48dvh)] overflow-hidden rounded-2xl bg-black">
        <video ref={video} muted playsInline aria-label="Camera view" className="size-full object-cover" />
        {phase === "scanning" && <div aria-hidden="true" className="absolute inset-[14%] rounded-2xl border-4 border-white/85" />}
        {phase !== "scanning" && (
          <div className="absolute inset-0 grid place-items-center px-6 text-center text-[14px] text-white">
            {phase === "starting" ? (
              <span role="status" className="flex items-center gap-2">
                <Spinner className="size-4" /> Starting the camera…
              </span>
            ) : phase === "unavailable" ? (
              <p role="alert">The camera isn&apos;t available. Close other apps that use it, or pick your computer from the list.</p>
            ) : (
              <div role="alert" className="space-y-3">
                <p>
                  {phase === "blocked"
                    ? "Camera access is off. Allow it in Android settings, under BookShelf > Permissions."
                    : "BookShelf needs the camera to scan the code."}
                </p>
                <Button variant="primary" onClick={retry}>
                  Allow camera
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      <p role="status" aria-live="polite" className="text-[13px] text-muted">
        {live && foreign
          ? "That isn't a BookShelf code. Scan the one BookShelf shows on your computer."
          : live && slow
            ? "Move closer until the code fills the frame, or pick your computer from the list."
            : "The camera is used only to read the code. Nothing is recorded."}
      </p>

      {phase === "unavailable" && <Button onClick={retry}>Try the camera again</Button>}
      <Button
        variant={live && !slow ? "link" : "secondary"}
        className={cn("max-md:min-h-11", live && !slow && "px-0")}
        onClick={onPickFromList}
      >
        Can&apos;t scan? Pick from list
      </Button>
    </div>
  );
}
