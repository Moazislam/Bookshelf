import { useCallback, useEffect, useRef, useState } from "react";

const CODE_PREFIX = "bookshelf://pair?";
const FRAME_SIZE = 480;
const FRAME_GAP_MS = 60;
/** Android answers this fast only when it did not show its question. */
const INSTANT_REFUSAL_MS = 400;

export type ScanPhase = "starting" | "scanning" | "refused" | "blocked" | "unavailable";

function failurePhase(error: unknown, askedAt: number): ScanPhase {
  if (!(error instanceof DOMException) || error.name !== "NotAllowedError") return "unavailable";
  return performance.now() - askedAt < INSTANT_REFUSAL_MS ? "blocked" : "refused";
}

/**
 * Runs the camera while mounted and visible, and stops it on the first BookShelf code.
 * Frames never leave this device and are not kept.
 */
export function useQrScanner(onCode: (code: string) => void) {
  const video = useRef<HTMLVideoElement>(null);
  const report = useRef(onCode);
  const stopCurrent = useRef(() => {});
  const [phase, setPhase] = useState<ScanPhase>("starting");
  const [foreign, setForeign] = useState(false);

  useEffect(() => {
    report.current = onCode;
  }, [onCode]);

  const start = useCallback(() => {
    stopCurrent.current();
    let active = true;
    let stream: MediaStream | undefined;
    let worker: Worker | undefined;
    let timer: number | undefined;
    const view = video.current;
    const stop = () => {
      active = false;
      window.clearTimeout(timer);
      worker?.terminate();
      stream?.getTracks().forEach((track) => track.stop());
      if (view) view.srcObject = null;
    };
    stopCurrent.current = stop;
    setPhase("starting");
    setForeign(false);

    const run = async () => {
      const askedAt = performance.now();
      try {
        const media = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        stream = media;
        if (!active || !view) return stop();
        view.srcObject = media;
        await view.play();
        if (!active) return;

        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = FRAME_SIZE;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("No canvas");
        worker = new Worker(new URL("./qr.worker.ts", import.meta.url), { type: "module", name: "qr" });

        const sendFrame = () => {
          if (!active) return;
          // The preview shows this same centred square.
          const side = Math.min(view.videoWidth, view.videoHeight);
          if (!side) {
            timer = window.setTimeout(sendFrame, FRAME_GAP_MS);
            return;
          }
          const left = (view.videoWidth - side) / 2;
          const top = (view.videoHeight - side) / 2;
          context.drawImage(view, left, top, side, side, 0, 0, FRAME_SIZE, FRAME_SIZE);
          const frame = context.getImageData(0, 0, FRAME_SIZE, FRAME_SIZE);
          worker?.postMessage(frame, [frame.data.buffer]);
        };
        worker.onmessage = ({ data: text }: MessageEvent<string | null>) => {
          if (!active) return;
          if (text?.startsWith(CODE_PREFIX)) {
            stop();
            report.current(text);
            return;
          }
          if (text) setForeign(true);
          timer = window.setTimeout(sendFrame, FRAME_GAP_MS);
        };
        worker.onerror = () => {
          if (!active) return;
          stop();
          setPhase("unavailable");
        };
        setPhase("scanning");
        sendFrame();
      } catch (error) {
        if (!active) return;
        stop();
        setPhase(failurePhase(error, askedAt));
      }
    };
    void run();
  }, []);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") stopCurrent.current();
      else start();
    };
    if (document.visibilityState !== "hidden") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      stopCurrent.current();
    };
  }, [start]);

  return { video, phase, foreign, retry: start };
}
