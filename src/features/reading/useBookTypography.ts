import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/services/api";
import { parseTypographyOverrides, type ReadingTypography, type TypographyOverrides, type TypographyValue } from "./typography";

const CACHE_KEY = "reader.typography";
const EMPTY_OVERRIDES: TypographyOverrides = {};
const pendingWrites = new Map<string, Promise<void>>();

type OpenBook = {
  documentId: string;
  current: TypographyOverrides;
  saved: TypographyOverrides;
};

export function useBookTypography(documentId: string | undefined) {
  const openBook = useRef<OpenBook | null>(null);
  const [loaded, setLoaded] = useState<{ documentId: string; overrides: TypographyOverrides } | null>(null);

  useEffect(() => {
    setLoaded(null);
    if (!documentId) return;
    let active = true;
    const load = async () => {
      // A book reopened during a save needs the data from that save.
      await pendingWrites.get(documentId);
      if (!active) return;
      let overrides = EMPTY_OVERRIDES;
      try {
        overrides = parseTypographyOverrides(await api.cacheGet(documentId, CACHE_KEY));
      } catch (error) {
        console.warn("Could not load book reading settings", error);
      }
      if (!active) return;
      openBook.current = { documentId, current: overrides, saved: overrides };
      setLoaded({ documentId, overrides });
    };
    void load();
    return () => {
      active = false;
      openBook.current = null;
    };
  }, [documentId]);

  function updateOverrides(update: (current: TypographyOverrides) => TypographyOverrides) {
    const book = openBook.current;
    if (!book || book.documentId !== documentId) return;
    const overrides = update(book.current);
    book.current = overrides;
    setLoaded({ documentId, overrides });

    const save = async () => {
      try {
        await api.cacheSet(documentId, CACHE_KEY, JSON.stringify(overrides));
        book.saved = overrides;
      } catch (error) {
        console.warn("Could not save book reading settings", error);
        if (book.current !== overrides) return;
        if (openBook.current === book) {
          book.current = book.saved;
          setLoaded({ documentId, overrides: book.saved });
        }
        toast.error("Could not save reading settings");
      }
    };
    // Older slider and reset writes must finish before newer values replace them.
    const previous = pendingWrites.get(documentId);
    const write = previous ? previous.then(save) : save();
    pendingWrites.set(documentId, write);
    void write.then(() => {
      if (pendingWrites.get(documentId) === write) pendingWrites.delete(documentId);
    });
  }

  const book = loaded?.documentId === documentId ? loaded : null;
  return {
    overrides: book?.overrides ?? EMPTY_OVERRIDES,
    ready: !documentId || book !== null,
    setOverride<K extends keyof ReadingTypography>(field: K, value: TypographyValue<K>) {
      updateOverrides((current) => ({ ...current, [field]: value }));
    },
    resetOverrides() {
      updateOverrides(() => ({}));
    },
  };
}
