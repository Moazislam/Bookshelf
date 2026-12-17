import { useCallback, useEffect, useRef } from "react";
import { toast } from "sonner";
import { reportAction } from "@/features/feedback/report";
import type { PDFDocumentProxy } from "@/services/pdf";
import { bitmapDimension, cappedOutputScale } from "./pageRendering";

const PRINT_SCALE = 150 / 72;

function encodePage(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not encode the print page"))), "image/jpeg", 0.94);
  });
}

export function usePdfPrint(pdf: PDFDocumentProxy | null, title: string, rotation: number) {
  const active = useRef<{ dispose: () => void; printing: boolean } | null>(null);
  useEffect(() => () => active.current?.dispose(), [pdf]);

  return useCallback(() => {
    if (!pdf || (active.current && !active.current.printing)) return;
    active.current?.dispose();
    const controller = new AbortController();
    const { signal } = controller;
    const frame = document.createElement("iframe");
    frame.title = "PDF print preview";
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;border:0;";
    document.body.append(frame);
    const urls: string[] = [];
    const notice = toast.loading("Preparing PDF for print", {
      duration: Infinity,
      cancel: { label: "Cancel", onClick: () => job.dispose() },
    });
    const job = {
      printing: false,
      dispose: () => {
        controller.abort();
        toast.dismiss(notice);
        frame.remove();
        for (const url of urls) URL.revokeObjectURL(url);
        if (active.current === job) active.current = null;
      },
    };
    active.current = job;

    void (async () => {
      const printDoc = frame.contentDocument;
      const printWindow = frame.contentWindow;
      if (!printDoc || !printWindow) throw new Error("Could not open the print frame");
      printDoc.title = title;
      const style = printDoc.createElement("style");
      style.textContent =
        "@page { margin: 0; } html, body { margin: 0; } img { display: block; } section { break-after: page; } section:last-child { break-after: auto; }";
      printDoc.head.append(style);
      for (let page = 1; page <= pdf.numPages; page++) {
        signal.throwIfAborted();
        toast.loading(`Preparing PDF for print · ${page} of ${pdf.numPages}`, { id: notice });
        // Give input and the progress toast a turn between pages.
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        signal.throwIfAborted();
        const proxy = await pdf.getPage(page);
        signal.throwIfAborted();
        const angle = (proxy.rotate + rotation) % 360;
        const size = proxy.getViewport({ scale: 1, rotation: angle });
        const outputScale = cappedOutputScale(size.width, size.height, PRINT_SCALE, 12_000_000, 8192);
        const viewport = proxy.getViewport({ scale: outputScale, rotation: angle });
        const canvas = document.createElement("canvas");
        canvas.width = bitmapDimension(size.width, outputScale);
        canvas.height = bitmapDimension(size.height, outputScale);
        try {
          const render = proxy.render({ canvas, viewport, intent: "print" });
          const cancel = () => render.cancel();
          signal.addEventListener("abort", cancel, { once: true });
          try {
            await render.promise;
          } finally {
            signal.removeEventListener("abort", cancel);
          }
          signal.throwIfAborted();
          const blob = await encodePage(canvas);
          signal.throwIfAborted();
          const url = URL.createObjectURL(blob);
          urls.push(url);
          const image = printDoc.createElement("img");
          image.alt = `Page ${page}`;
          image.style.width = `${size.width}pt`;
          image.style.height = `${size.height}pt`;
          const sheet = printDoc.createElement("section");
          sheet.style.setProperty("page", `sheet-${page}`);
          style.sheet?.insertRule(`@page sheet-${page} { size: ${size.width}pt ${size.height}pt; }`);
          sheet.append(image);
          printDoc.body.append(sheet);
          await new Promise<void>((resolve, reject) => {
            const cancel = () => reject(signal.reason);
            signal.addEventListener("abort", cancel, { once: true });
            image.onload = () => {
              signal.removeEventListener("abort", cancel);
              resolve();
            };
            image.onerror = () => {
              signal.removeEventListener("abort", cancel);
              reject(new Error("Could not load a print page"));
            };
            image.src = url;
          });
        } finally {
          canvas.width = canvas.height = 0;
        }
      }
      signal.throwIfAborted();
      job.printing = true;
      toast.dismiss(notice);
      printWindow.addEventListener("afterprint", job.dispose, { once: true });
      printWindow.focus();
      printWindow.print();
    })().catch((error: unknown) => {
      if (!signal.aborted) {
        console.warn("Could not print PDF", error);
        toast.error("Could not print PDF", { action: reportAction("Could not print PDF", error) });
      }
      job.dispose();
    });
  }, [pdf, title, rotation]);
}
