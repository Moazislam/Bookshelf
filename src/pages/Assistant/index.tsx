import { useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Sparkles } from "lucide-react";
import { Button, EmptyState } from "@/components/ui";
import { AssistantView } from "@/features/assistant/AssistantView";
import { useAssistant } from "@/features/assistant/store";
import { useBreadcrumbs } from "@/hooks";
import { useLibrary } from "@/stores/library";
import { useSetting } from "@/stores/settings";

export function AssistantPage() {
  useBreadcrumbs([{ label: "Assistant" }]);
  const navigate = useNavigate();
  const enabled = useSetting("assistant.enabled");
  const [params, setParams] = useSearchParams();
  const initialQuery = params.get("q");
  const initialBook = params.get("book");
  const libraryLoaded = useLibrary((s) => s.loaded);
  const linkedBookId = useLibrary((s) => (initialBook ? s.byId[initialBook]?.id : undefined));
  const selectedBook = useAssistant((s) => s.globalDocId);
  const setGlobalDocId = useAssistant((s) => s.setGlobalDocId);
  const bookReady = !initialBook || (libraryLoaded && Boolean(linkedBookId) && selectedBook === linkedBookId);

  useEffect(() => {
    if (linkedBookId) setGlobalDocId(linkedBookId);
  }, [linkedBookId, setGlobalDocId]);

  useEffect(() => {
    if (!bookReady || (!initialQuery && !initialBook)) return;
    // Clear query params once handed off so refreshing doesn't re-run duplicates.
    const timer = window.setTimeout(() => setParams({}, { replace: true }), 0);
    return () => window.clearTimeout(timer);
  }, [initialQuery, initialBook, bookReady, setParams]);

  if (!enabled) {
    return (
      <div className="grid min-h-[60vh] place-items-center px-4">
        <EmptyState
          icon={Sparkles}
          title="Built-in assistant is turned off"
          description="Turn it back on in Settings → Reading to use offline rules, extractive summaries, and reading calculators."
          action={
            <Button variant="primary" onClick={() => navigate("/settings", { state: { section: "reading" } })}>
              Open Reading settings
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="mx-auto flex h-full max-w-3xl flex-col px-4 pt-1 md:px-8 md:pt-2">
      {initialBook && libraryLoaded && !linkedBookId && (
        <p className="pb-2 text-[12px] text-muted" role="status">
          The book in this link is unavailable.
        </p>
      )}
      <div className="min-h-0 flex-1">
        <AssistantView mode="global" initialPrompt={bookReady ? initialQuery : null} />
      </div>
    </div>
  );
}
