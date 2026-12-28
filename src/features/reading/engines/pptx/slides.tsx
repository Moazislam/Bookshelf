import { useEffect, useState } from "react";
import { create } from "zustand";
import { Spinner } from "@/components/ui";
import { cn } from "@/utils";

export interface PptxDeck {
  id: string;
  total: number;
  aspect: number;
  notes: string[];
  slide: (page: number) => Promise<string>;
}

export const usePptxDeck = create<{ deck: PptxDeck | null }>(() => ({ deck: null }));

export function PptxSlide({
  deck,
  page,
  thumbnail,
  onRender,
  className,
}: {
  deck: PptxDeck;
  page: number;
  thumbnail?: boolean;
  onRender?: () => void;
  className?: string;
}) {
  const [result, setResult] = useState<{ url: string | null }>();
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => {
    let live = true;
    let url: string | undefined;
    void deck
      .slide(page)
      .then((svg) => {
        if (!live) return;
        // Render as an image so the WebView paints vectors at its own device-pixel density
        // and any SVG content from a deck is isolated from the reader DOM.
        url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        setResult({ url });
      })
      .catch((error) => {
        if (!live) return;
        console.warn("Could not render PowerPoint slide", error);
        setResult({ url: null });
      });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [deck, page]);

  if (result?.url && !imageFailed) {
    return (
      <img
        alt={thumbnail ? "" : `Slide ${page}`}
        src={result.url}
        draggable={false}
        onLoad={onRender}
        onError={() => {
          console.warn(`Could not decode PowerPoint slide ${page}`);
          setImageFailed(true);
        }}
        className={cn("h-full w-full select-none object-contain", className)}
      />
    );
  }

  return (
    <div className={cn("grid h-full w-full place-items-center text-[12px] text-muted", className)}>
      {!result ? <Spinner /> : thumbnail ? null : `Slide ${page} could not be displayed.`}
    </div>
  );
}
