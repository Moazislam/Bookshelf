import { useState } from "react";
import { create } from "zustand";
import { open } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import { Dialog, DialogContent, Button, Checkbox } from "@/components/ui";
import { useSettings } from "@/stores/settings";
import { errorMessage } from "@/services/api";
import { importPaths, SUPPORTED_EXTENSIONS } from "./importer";

const useTarget = create<{ paths: string[] | null; collectionId?: string | null; opener?: HTMLElement }>(() => ({ paths: null }));

export function offerDesktopImport(paths: string[], collectionId?: string | null) {
  const current = useTarget.getState();
  const focused = document.activeElement;
  useTarget.setState({
    paths: [...new Set([...(current.paths ?? []), ...paths])],
    collectionId: current.paths ? current.collectionId : collectionId,
    opener: current.paths ? current.opener : focused instanceof HTMLElement && focused !== document.body ? focused : undefined,
  });
}

export function ImportTarget() {
  const paths = useTarget((s) => s.paths);
  const opener = useTarget((s) => s.opener);
  return (
    <Dialog
      open={!!paths}
      onOpenChange={(open) => {
        if (!open) useTarget.setState({ paths: null, opener: undefined });
      }}
    >
      {paths && <Selection paths={paths} opener={opener} />}
    </Dialog>
  );
}

function Selection({ paths, opener }: { paths: string[]; opener?: HTMLElement }) {
  const folder = useSettings((s) => s.values["library.folder"]);
  const [copy, setCopy] = useState(() => useSettings.getState().values["library.copyOnImport"] && !!folder);
  const pick = async (directory: boolean) => {
    try {
      const result = await open({
        multiple: true,
        directory,
        filters: directory ? undefined : [{ name: "Books", extensions: SUPPORTED_EXTENSIONS }],
      });
      if (result) offerDesktopImport(Array.isArray(result) ? result : [result]);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <DialogContent
      title="Add books"
      description="Drop files and folders together, or browse to add them to this list."
      onCloseAutoFocus={(event) => {
        if (!opener?.isConnected || document.activeElement !== document.body) return;
        event.preventDefault();
        opener.focus({ preventScroll: true });
      }}
    >
      <div className="rounded-xl border border-dashed border-border-strong p-4">
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void pick(false)}>Browse files</Button>
          <Button onClick={() => void pick(true)}>Browse folders</Button>
        </div>
        <ul className="mt-2 max-h-48 overflow-auto">
          {paths.map((path) => (
            <li key={path} className="flex items-center gap-2 text-sm">
              <bdi className="min-w-0 flex-1 [overflow-wrap:anywhere]">{path}</bdi>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Remove ${path}`}
                onClick={() => useTarget.setState({ paths: paths.filter((p) => p !== path) })}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      </div>
      <Checkbox
        className="my-3 items-start"
        checked={copy}
        onChange={(e) => setCopy(e.target.checked)}
        label={<>Copy into {folder ?? "BookShelf storage"}. Leave unchecked to read from the original locations.</>}
      />
      <Button
        variant="primary"
        disabled={!paths.length}
        onClick={() => {
          const { collectionId } = useTarget.getState();
          useTarget.setState({ paths: null, opener: undefined });
          void importPaths(paths, collectionId, undefined, undefined, copy);
        }}
      >
        Import selection
      </Button>
    </DialogContent>
  );
}
