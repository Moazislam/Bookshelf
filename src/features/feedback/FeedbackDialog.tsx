import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { toast } from "sonner";
import { Button, Dialog, DialogContent, DialogFooter, SegmentedControl, Switch } from "@/components/ui";
import { Sheet, usePhoneLayout } from "@/components/ui/Sheet";
import { BackPriority, useBackHandler } from "@/hooks/useBackHandler";
import { errorMessage } from "@/services/api";
import { clearFeedbackDraft, closeFeedback, updateFeedbackDraft, useFeedback } from "./store";
import { FEEDBACK_EMAIL, buildMailto, collectDiagnostics, formatDiagnostics, type Diagnostics, type FeedbackKind } from "./feedback";

export { openFeedback } from "./store";

const KINDS: { value: FeedbackKind; label: string }[] = [
  { value: "problem", label: "Problem" },
  { value: "idea", label: "Idea" },
  { value: "praise", label: "Praise" },
  { value: "other", label: "Other" },
];

const PLACEHOLDER: Record<FeedbackKind, string> = {
  problem: "What happened, and what did you expect?",
  idea: "What would make BookShelf better for you?",
  praise: "Tell us anything.",
  other: "Tell us anything.",
};

/** Writes an email to the developer: a dialog on desktop, a bottom sheet on phones. */
export function FeedbackDialog() {
  const open = useFeedback((s) => s.open);
  const phone = usePhoneLayout();
  useBackHandler(open && !phone, closeFeedback, BackPriority.overlay);

  if (phone) {
    return (
      <Sheet open={open} title="Send feedback" onOpenChange={(next) => !next && closeFeedback()}>
        {open && <FeedbackForm />}
      </Sheet>
    );
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && closeFeedback()}>
      {open && (
        <DialogContent title="Send feedback">
          <FeedbackForm />
        </DialogContent>
      )}
    </Dialog>
  );
}

// Mounted only while the window is open; the draft lives in the store, so closing keeps it.
function FeedbackForm() {
  const { kind, message, include } = useFeedback((s) => s.draft);
  const phone = usePhoneLayout();
  const area = useRef<HTMLTextAreaElement>(null);
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);

  useEffect(() => {
    let cancelled = false;
    collectDiagnostics().then(
      (d) => { if (!cancelled) setDiagnostics(d); },
      () => {},
    );
    return () => { cancelled = true; };
  }, []);

  // Focus the message with the cursor at the end (prefilled reports end with a prompt to finish).
  // Not on phones: the keyboard would cover the sheet.
  useEffect(() => {
    if (phone) return;
    const timer = setTimeout(() => {
      const el = area.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }, 0);
    return () => clearTimeout(timer);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A quick click can come before the details have loaded; wait for them rather than dropping them.
  const build = async () => {
    const details = include ? diagnostics ?? (await collectDiagnostics().catch(() => null)) : null;
    return buildMailto({ kind, message: message.trim(), diagnostics: details });
  };
  const blank = message.trim() === "";

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      toast.error("Could not copy", { description: errorMessage(e) });
      return false;
    }
  };

  const copy = async () => {
    if (blank) return;
    if (await copyText((await build()).fullText)) toast("Copied");
  };

  const openEmail = async () => {
    if (blank) return;
    const result = await build();
    if (result.truncated && (await copyText(result.fullText))) toast("The full message is on your clipboard");
    try {
      if (isTauri()) await openUrl(result.url);
      else window.location.href = result.url;
      clearFeedbackDraft();
      closeFeedback();
    } catch {
      toast.error("Could not open your email app", { description: `Use Copy and paste it into an email to ${FEEDBACK_EMAIL}.` });
    }
  };

  return (
    <div className="flex flex-col gap-4 pt-1">
      <SegmentedControl value={kind} onChange={(value) => updateFeedbackDraft({ kind: value })} options={KINDS} className="self-start" />
      <textarea
        ref={area}
        aria-label="Feedback message"
        dir="auto"
        maxLength={4000}
        rows={6}
        value={message}
        onChange={(event) => updateFeedbackDraft({ message: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void openEmail();
          }
        }}
        placeholder={PLACEHOLDER[kind]}
        className="w-full resize-y rounded-md border border-border bg-surface px-3 py-2 text-start text-[13px] text-fg shadow-sm placeholder:text-subtle focus:border-accent/70 focus:outline-none focus:ring-3 focus:ring-ring/40"
      />
      {!phone && <p className="-mt-2 text-[11px] text-subtle">Ctrl+Enter to open email</p>}
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <Switch checked={include} onChange={(value) => updateFeedbackDraft({ include: value })} label="Include app details" />
          <span className="text-[13px] text-fg">Include app details</span>
        </div>
        <details className="text-[12px] text-muted">
          <summary className="cursor-pointer select-none">Show details</summary>
          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap rounded-md bg-bg-subtle p-2 text-start text-[12px] text-muted" dir="ltr">
            {diagnostics ? formatDiagnostics(diagnostics) : "Collecting details…"}
          </pre>
        </details>
      </div>
      <p className="text-[12px] text-muted">Your email app opens with this message. Nothing is sent until you press Send there.</p>
      <DialogFooter className="mt-0 items-center">
        <Button variant="secondary" className="max-md:min-h-11" disabled={blank} onClick={() => void copy()}>Copy</Button>
        <Button variant="primary" className="max-md:min-h-11" disabled={blank} onClick={() => void openEmail()}>Open email</Button>
      </DialogFooter>
    </div>
  );
}
