import { useState } from "react";
import { create } from "zustand";
import { open } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import { X } from "lucide-react";
import { Badge, Dialog, DialogContent, Button, Checkbox } from "@/components/ui";
import { useSettings } from "@/stores/settings";
import { errorMessage } from "@/services/api";
import { importPaths, SUPPORTED_EXTENSIONS } from "./importer";
import { describeImportPath } from "./importPath";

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

function SelectedPath({ path, onRemove }: { path: string; onRemove: () => void }) {
  const { name, location, format } = describeImportPath(path);
  return (
    <li className="flex items-center gap-2 py-1.5">
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2 text-[13px] font-medium leading-snug">
          <bdi dir="auto" className="min-w-0 [overflow-wrap:anywhere]">
            {name}
          </bdi>
          {format && <Badge className="shrink-0">{format}</Badge>}
        </div>
        {location && (
          <p className="mt-0.5 text-[12px] text-muted [overflow-wrap:anywhere]">
            <bdi dir="ltr">{location}</bdi>
          </p>
        )}
      </div>
      <Button size="icon-sm" variant="ghost" className="shrink-0" aria-label={`Remove ${path}`} title="Remove" onClick={onRemove}>
        <X />
      </Button>
    </li>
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
        {paths.length > 0 && (
          <>
            <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-2">
              <span role="status" className="text-[12px] font-medium text-muted">
                {paths.length} {paths.length === 1 ? "item" : "items"} selected
              </span>
              <Button size="sm" variant="ghost" onClick={() => useTarget.setState({ paths: [] })}>
                Remove all
              </Button>
            </div>
            <ul aria-label="Selected files and folders" className="max-h-56 divide-y divide-border overflow-auto">
              {paths.map((path) => (
                <SelectedPath key={path} path={path} onRemove={() => useTarget.setState({ paths: paths.filter((p) => p !== path) })} />
              ))}
            </ul>
          </>
        )}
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
