import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Placeholder from "@tiptap/extension-placeholder";
import { Markdown } from "@tiptap/markdown";
import { Bold, Code, Heading1, Heading2, Italic, Link2, List, ListChecks, ListOrdered, Quote, SquareCode } from "lucide-react";
import { api, errorMessage } from "@/services/api";
import { cn } from "@/utils";
import { Button, Dialog, DialogContent, DialogFooter, Input, Tooltip } from "@/components/ui";
import { registerNoteFlusher } from "./noteFlush";
import type { Note } from "@/types";

export type SaveState = "saved" | "saving" | "dirty" | "error";

function ToolbarButton({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip content={label}>
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClick}
        className={cn(
          "grid size-7 max-md:size-11 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-bg-subtle hover:text-fg [&_svg]:size-4",
          active && "bg-bg-subtle text-fg",
        )}
        aria-label={label}
        aria-pressed={active}
      >
        {children}
      </button>
    </Tooltip>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [href, setHref] = useState("");
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((x) => x + 1);
    editor.on("transaction", f);
    return () => {
      editor.off("transaction", f);
    };
  }, [editor]);
  const c = () => editor.chain().focus();
  return (
    <div
      role="group"
      aria-label="Format note"
      className="flex flex-wrap items-center gap-0.5 max-md:min-w-0 max-md:flex-nowrap max-md:overflow-x-auto"
    >
      <ToolbarButton
        label="Heading 1"
        active={editor.isActive("heading", { level: 1 })}
        onClick={() => c().toggleHeading({ level: 1 }).run()}
      >
        <Heading1 />
      </ToolbarButton>
      <ToolbarButton
        label="Heading 2"
        active={editor.isActive("heading", { level: 2 })}
        onClick={() => c().toggleHeading({ level: 2 }).run()}
      >
        <Heading2 />
      </ToolbarButton>
      <span className="mx-1 h-4 w-px bg-border" />
      <ToolbarButton label="Bold (Ctrl+B)" active={editor.isActive("bold")} onClick={() => c().toggleBold().run()}>
        <Bold />
      </ToolbarButton>
      <ToolbarButton label="Italic (Ctrl+I)" active={editor.isActive("italic")} onClick={() => c().toggleItalic().run()}>
        <Italic />
      </ToolbarButton>
      <ToolbarButton label="Inline code" active={editor.isActive("code")} onClick={() => c().toggleCode().run()}>
        <Code />
      </ToolbarButton>
      <ToolbarButton
        label="Link"
        active={editor.isActive("link")}
        onClick={() => {
          setHref(editor.getAttributes("link").href ?? "");
          setLinkOpen(true);
        }}
      >
        <Link2 />
      </ToolbarButton>
      <span className="mx-1 h-4 w-px bg-border" />
      <Dialog open={linkOpen} onOpenChange={setLinkOpen}>
        <DialogContent
          title={editor.isActive("link") ? "Edit link" : "Add link"}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            editor.commands.focus();
          }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (editor.chain().extendMarkRange("link").setLink({ href: href.trim() }).run()) setLinkOpen(false);
            }}
          >
            <label className="block text-sm">
              Link URL
              <Input
                autoFocus
                type="url"
                required
                placeholder="https://example.com"
                className="mt-2"
                dir="ltr"
                value={href}
                onChange={(event) => setHref(event.target.value)}
              />
            </label>
            <DialogFooter className="mt-4 flex-wrap">
              {editor.isActive("link") && (
                <Button
                  type="button"
                  variant="danger"
                  onClick={() => {
                    editor.chain().extendMarkRange("link").unsetLink().run();
                    setLinkOpen(false);
                  }}
                >
                  Remove link
                </Button>
              )}
              <Button type="button" onClick={() => setLinkOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={!href.trim()}>
                Save link
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <ToolbarButton label="Bullet list" active={editor.isActive("bulletList")} onClick={() => c().toggleBulletList().run()}>
        <List />
      </ToolbarButton>
      <ToolbarButton label="Numbered list" active={editor.isActive("orderedList")} onClick={() => c().toggleOrderedList().run()}>
        <ListOrdered />
      </ToolbarButton>
      <ToolbarButton label="Checklist" active={editor.isActive("taskList")} onClick={() => c().toggleTaskList().run()}>
        <ListChecks />
      </ToolbarButton>
      <ToolbarButton label="Quote" active={editor.isActive("blockquote")} onClick={() => c().toggleBlockquote().run()}>
        <Quote />
      </ToolbarButton>
      <ToolbarButton label="Code block" active={editor.isActive("codeBlock")} onClick={() => c().toggleCodeBlock().run()}>
        <SquareCode />
      </ToolbarButton>
    </div>
  );
}

export function SaveIndicator({ state }: { state: SaveState }) {
  const label = { saved: "Saved", saving: "Saving…", dirty: "Unsaved changes", error: "Could not save — retrying" }[state];
  return (
    <span role="status" className={cn("flex items-center gap-1.5 text-[12px]", state === "error" ? "text-danger" : "text-subtle")}>
      <span
        className={cn(
          "size-1.5 rounded-full",
          state === "saved" ? "bg-success" : state === "error" ? "bg-danger" : "bg-warning animate-pulse",
        )}
      />
      {label}
    </span>
  );
}

/**
 * Markdown note editor with debounced autosave. Pending changes are flushed on
 * unmount and on window close so nothing typed is ever lost.
 */
export function NoteEditor({
  note,
  onSaved,
  compact,
  autoFocus,
}: {
  note: Note;
  onSaved?: (n: Note) => void;
  compact?: boolean;
  autoFocus?: boolean;
}) {
  const [title, setTitle] = useState(note.title);
  const [state, setState] = useState<SaveState>("saved");
  const pending = useRef<{ title?: string; body?: string }>({});
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const noteId = useRef(note.id);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const userTypedRef = useRef(false);
  const applyingExternalRef = useRef(false);
  const lastPropRef = useRef({ title: note.title, body: note.body });

  const inFlight = useRef<Promise<void> | null>(null);
  const flush = useRef(async (): Promise<void> => {
    clearTimeout(timer.current);
    if (inFlight.current) {
      await inFlight.current;
      if (pending.current.title !== undefined || pending.current.body !== undefined) {
        await flush.current();
      }
      return;
    }
    const patch = pending.current;
    if (patch.title === undefined && patch.body === undefined) return;
    pending.current = {};
    setState("saving");
    const run = (async () => {
      try {
        const saved = await api.updateNote(noteId.current, patch);
        lastPropRef.current = { title: saved.title, body: saved.body };
        setState(Object.keys(pending.current).length ? "dirty" : "saved");
        onSavedRef.current?.(saved);
      } catch (e) {
        console.error("Note save failed", errorMessage(e));
        pending.current = { ...patch, ...pending.current };
        setState("error");
        timer.current = setTimeout(() => void flush.current(), 3000);
        return;
      } finally {
        inFlight.current = null;
      }
      // Keep writes ordered even when backgrounding during a save.
      if (Object.keys(pending.current).length) await flush.current();
    })();
    inFlight.current = run;
    await run;
  });

  const schedule = (patch: { title?: string; body?: string }) => {
    userTypedRef.current = true;
    pending.current = { ...pending.current, ...patch };
    setState("dirty");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush.current(), 700);
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: true } }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({ placeholder: "Write your thoughts… Markdown shortcuts like #, -, [ ] and > work as you type." }),
      Markdown,
    ],
    editorProps: { attributes: { "aria-label": "Note body", role: "textbox", "aria-multiline": "true" } },
    content: note.body,
    contentType: "markdown",
    autofocus: autoFocus ? "end" : false,
    onUpdate: ({ editor }) => {
      if (applyingExternalRef.current) return;
      schedule({ body: editor.getMarkdown() });
    },
  });

  // Reload a note from sync only if the user has not typed in it.
  useEffect(() => {
    if (note.id !== noteId.current) return;
    const prev = lastPropRef.current;
    if (note.title === prev.title && note.body === prev.body) return;
    lastPropRef.current = { title: note.title, body: note.body };
    if (userTypedRef.current || inFlight.current || Object.keys(pending.current).length > 0) return;
    setTitle(note.title);
    if (editor && note.body !== prev.body) {
      applyingExternalRef.current = true;
      try {
        editor.commands.setContent(note.body, { contentType: "markdown", emitUpdate: false });
      } finally {
        applyingExternalRef.current = false;
      }
    }
  }, [editor, note.body, note.id, note.title]);

  // Flush when switching notes / unmounting / closing the window / pausing sync.
  useEffect(() => {
    const before = () => void flush.current();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") before();
    };
    const unregister = registerNoteFlusher(() => flush.current());
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("beforeunload", before);
    return () => {
      unregister();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("beforeunload", before);
      void flush.current();
    };
  }, []);

  if (!editor) return null;
  return (
    <div className={cn("note-editor flex min-h-0 flex-col", compact ? "gap-2" : "gap-4")}>
      <input
        dir="auto"
        value={title}
        onChange={(e) => {
          setTitle(e.target.value);
          schedule({ title: e.target.value });
        }}
        aria-label="Note title"
        placeholder="Untitled note"
        className={cn(
          "w-full bg-transparent font-serif font-medium outline-none placeholder:text-subtle",
          compact ? "text-[16px]" : "text-[26px]",
        )}
      />
      <div className={cn("flex items-center justify-between gap-2 border-y border-border py-1.5", compact && "py-1")}>
        <Toolbar editor={editor} />
        <SaveIndicator state={state} />
      </div>
      <EditorContent
        editor={editor}
        dir="auto"
        className={cn("selectable min-h-0 flex-1", compact && "[&_.ProseMirror]:min-h-40 [&_.ProseMirror]:text-[14px]")}
      />
    </div>
  );
}
