import { useLayoutEffect, useRef } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { toast } from "sonner";
import { isTauri } from "@/services/api";
import { pdfjs, type PDFDocumentProxy, type PDFPageProxy } from "@/services/pdf";
import { normalizePdfRotation, type PdfPoint } from "./rotation";

type LayerParameters = Parameters<pdfjs.AnnotationLayer["render"]>[0];
type LinkService = LayerParameters["linkService"];
type Navigate = (page: number, position?: PdfPoint) => void;
type NavigateHistory = (direction: -1 | 1) => void;

const icons = import.meta.glob<string>("/node_modules/pdfjs-dist/web/images/annotation-*.svg", {
  eager: true,
  query: "?url",
  import: "default",
});
const iconPath = "/node_modules/pdfjs-dist/web/images/";
const { LINK, TEXT, POPUP, FREETEXT, HIGHLIGHT } = pdfjs.AnnotationType;
const namedActions = new Set(["FirstPage", "LastPage", "NextPage", "PrevPage", "GoBack", "GoForward"]);

function webUrl(value: unknown) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

function makeLinkService(pdf: PDFDocumentProxy, page: number, current: () => AnnotationOptions, signal: AbortSignal) {
  const goToPage = (page: number, position?: PdfPoint) => {
    if (!signal.aborted && page >= 1 && page <= pdf.numPages) current().onNavigate(page, position);
  };
  const linkService: Pick<
    LinkService,
    "addLinkAttributes" | "getDestinationHash" | "getAnchorUrl" | "goToDestination" | "executeNamedAction"
  > = {
    addLinkAttributes(link, value) {
      const url = webUrl(value);
      if (!url) return;
      // Keep WebView navigation under app control, including modified clicks.
      link.href = "#";
      link.title = url.href;
      link.ariaLabel = url.href;
      const follow = (event: MouseEvent) => {
        event.preventDefault();
        if (!isTauri()) {
          window.open(url, "_blank", "noopener,noreferrer");
          return;
        }
        void openUrl(url).catch((error) => {
          console.warn("Could not open PDF link", error);
          toast.error("Could not open link");
        });
      };
      link.addEventListener("click", follow, { signal });
      link.addEventListener(
        "auxclick",
        (event) => {
          if (event.button === 1) follow(event);
        },
        { signal },
      );
    },
    getDestinationHash: () => "#",
    getAnchorUrl: () => "#",
    async goToDestination(dest) {
      try {
        const target = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
        if (!Array.isArray(target) || !pdfjs.isValidExplicitDest(target)) return;
        const ref = target[0];
        const page = typeof ref === "number" ? ref + 1 : (pdf.cachedPageNumber(ref) ?? (await pdf.getPageIndex(ref)) + 1);
        if (signal.aborted || page < 1 || page > pdf.numPages) return;
        const kind = target[1].name;
        if (kind === "Fit" || kind === "FitB" || target.slice(2).every((value) => value === null)) {
          goToPage(page);
          return;
        }
        const proxy = await pdf.getPage(page);
        const [left, , , top] = proxy.view;
        const [x, y] =
          kind === "FitH" || kind === "FitBH"
            ? [left, target[2] ?? top]
            : kind === "FitV" || kind === "FitBV"
              ? [target[2] ?? left, top]
              : [target[2] ?? left, target[kind === "FitR" ? 5 : 3] ?? top];
        const viewport = proxy.getViewport({ scale: 1, rotation: normalizePdfRotation(proxy.rotate + current().rotation) });
        const [vx, vy] = viewport.convertToViewportPoint(x, y);
        goToPage(page, { x: vx / viewport.width, y: vy / viewport.height });
      } catch (error) {
        if (!signal.aborted) console.warn("Could not resolve PDF destination", error);
      }
    },
    executeNamedAction(action) {
      if (signal.aborted) return;
      switch (action) {
        case "FirstPage":
          goToPage(1);
          break;
        case "LastPage":
          goToPage(pdf.numPages);
          break;
        case "NextPage":
          goToPage(page + 1);
          break;
        case "PrevPage":
          goToPage(page - 1);
          break;
        case "GoBack":
          current().onHistory?.(-1);
          break;
        case "GoForward":
          current().onHistory?.(1);
          break;
      }
    },
  };
  return linkService as LinkService;
}

interface AnnotationOptions {
  rotation: number;
  scale: number;
  onNavigate: Navigate;
  onHistory?: NavigateHistory;
}

interface AnnotationProps extends AnnotationOptions {
  pdf: PDFDocumentProxy;
  page: number;
}

function annotationViewport(page: PDFPageProxy, { scale, rotation }: AnnotationOptions) {
  return page.getViewport({ scale, rotation: normalizePdfRotation(page.rotate + rotation), dontFlip: true });
}

function fitPopups(layer: HTMLDivElement) {
  const popups = layer.querySelectorAll<HTMLElement>(".popupAnnotation:not([hidden])");
  if (!popups.length) return;
  const scroller = layer.closest(".pdf-scroll");
  if (!scroller) return;
  const view = scroller.getBoundingClientRect();
  const rotation = Number(layer.dataset.mainRotation);
  const radians = (-rotation * Math.PI) / 180;
  const sin = Math.sin(radians);
  const cos = Math.cos(radians);
  const layerBounds = layer.getBoundingClientRect();
  const resizedWidth = rotation % 180 === 0 ? layerBounds.width : layerBounds.height;
  const zoom = resizedWidth / layer.offsetWidth;
  if (!zoom) return;
  for (const popup of popups) {
    popup.style.translate = "none";
    const box = popup.getBoundingClientRect();
    const dx = Math.max(view.left + 6, Math.min(box.left, view.right - box.width - 6)) - box.left;
    const dy = Math.max(view.top + 6, Math.min(box.top, view.bottom - box.height - 6)) - box.top;
    // The popup lives inside the rotated and temporarily scaled page layer.
    popup.style.translate = `${(dx * cos - dy * sin) / zoom}px ${(dx * sin + dy * cos) / zoom}px`;
  }
}

export function PdfAnnotations({ pdf, page, scale, rotation, onNavigate, onHistory }: AnnotationProps) {
  const ref = useRef<HTMLDivElement>(null);
  const mounted = useRef<{ page: PDFPageProxy; layer: pdfjs.AnnotationLayer; params: LayerParameters } | null>(null);
  const current = useRef<AnnotationOptions>({ scale, rotation, onNavigate, onHistory });

  useLayoutEffect(() => {
    current.current = { scale, rotation, onNavigate, onHistory };
  }, [scale, rotation, onNavigate, onHistory]);

  useLayoutEffect(() => {
    const state = mounted.current;
    if (!state || !ref.current) return;
    state.layer.update({ ...state.params, viewport: annotationViewport(state.page, current.current) });
    fitPopups(ref.current);
  }, [scale, rotation]);

  useLayoutEffect(() => {
    const div = ref.current;
    if (!div) return;
    const controller = new AbortController();
    const { signal } = controller;
    div.addEventListener(
      "click",
      (event) => {
        if (event.target instanceof Element && event.target.closest("[data-pdf-annotation-action]")) event.stopPropagation();
      },
      { signal },
    );
    let layer: pdfjs.AnnotationLayer | undefined;
    let popupObserver: MutationObserver | undefined;
    let viewObserver: ResizeObserver | undefined;
    void (async () => {
      const proxy = await pdf.getPage(page);
      const data = await proxy.getAnnotations({ intent: "display" });
      if (signal.aborted) return;
      const annotations = data.flatMap((annotation) => {
        switch (annotation.annotationType) {
          case LINK:
            return annotation.url
              ? webUrl(annotation.url)
                ? [annotation]
                : []
              : annotation.dest || namedActions.has(annotation.action)
                ? [annotation]
                : [];
          case TEXT:
          case POPUP:
          case FREETEXT:
          case HIGHLIGHT:
            // Display rich-text comments as text so they cannot introduce their own link behavior.
            return [
              {
                ...annotation,
                richText: null,
                contentsObj: {
                  ...annotation.contentsObj,
                  str: annotation.contentsObj?.str || annotation.richText?.str || "",
                },
              },
            ];
          default:
            return [];
        }
      });
      if (!annotations.length) return;
      const viewport = annotationViewport(proxy, current.current);
      const linkService = makeLinkService(pdf, page, () => current.current, signal);
      const optionalContentConfig = annotations.some((annotation) => annotation.oc)
        ? await pdf.getOptionalContentConfig({ intent: "display" })
        : undefined;
      if (signal.aborted) return;
      const params: LayerParameters = {
        viewport,
        div,
        page: proxy,
        annotations,
        linkService,
        optionalContentConfig,
        // Forms are painted by the regular page canvas. Note icons are bundled below.
        renderForms: false,
        enableAnnotationEditing: false,
        imageResourcesPath: "data:,",
      };
      layer = new pdfjs.AnnotationLayer({
        div,
        page: proxy,
        viewport,
        linkService,
        annotationStorage: undefined,
        accessibilityManager: undefined,
        annotationCanvasMap: undefined,
        annotationEditorUIManager: undefined,
        structTreeLayer: undefined,
        commentManager: undefined,
      });
      await layer.render(params);
      if (signal.aborted) return;
      mounted.current = { page: proxy, layer, params };
      layer.update({ ...params, viewport: annotationViewport(proxy, current.current) });
      for (const image of div.querySelectorAll<HTMLImageElement>(".textAnnotation img")) {
        const icon = image.getAttribute("src")?.slice("data:,".length) ?? "";
        image.src = icons[iconPath + icon] ?? icons[`${iconPath}annotation-note.svg`];
        image.alt = "PDF comment";
      }
      for (const target of div.querySelectorAll<HTMLElement>("a[href], .popupTriggerArea, .popupAnnotation")) {
        target.setAttribute("data-pdf-annotation-action", "");
        if (target.matches("section.popupTriggerArea")) {
          target.setAttribute("role", "button");
          target.setAttribute("aria-label", "Show PDF comment");
        } else if (target.matches("a") && !target.ariaLabel) {
          target.ariaLabel = target.title || "Go to PDF destination";
        }
      }
      for (const section of div.querySelectorAll<HTMLElement>("section:not(.popupTriggerArea)")) section.removeAttribute("tabindex");
      if (div.querySelector(".popupAnnotation")) {
        popupObserver = new MutationObserver(() => fitPopups(div));
        popupObserver.observe(div, { subtree: true, attributeFilter: ["hidden"] });
        // Resizing a side panel or the window at a fixed zoom does not re-render the page.
        const scroller = div.closest(".pdf-scroll");
        if (scroller) {
          viewObserver = new ResizeObserver(() => fitPopups(div));
          viewObserver.observe(scroller);
        }
        fitPopups(div);
      }
    })().catch((error) => {
      if (signal.aborted) return;
      mounted.current = null;
      layer?.destroy();
      layer = undefined;
      console.warn("PDF annotation layer failed", page, error);
    });
    return () => {
      controller.abort();
      popupObserver?.disconnect();
      viewObserver?.disconnect();
      mounted.current = null;
      layer?.destroy();
    };
  }, [pdf, page]);

  return <div ref={ref} className="annotationLayer" />;
}
