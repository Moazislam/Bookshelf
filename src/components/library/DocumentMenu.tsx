import { createContext, useContext, useRef, useState, type ReactElement, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import {
  BookOpen,
  ChevronDown,
  CircleDot,
  CloudDownload,
  Ellipsis,
  ExternalLink,
  FolderPlus,
  ImagePlus,
  Link,
  Pencil,
  ScanText,
  Send,
  Star,
  Tag,
  Trash,
  X,
} from "lucide-react";
import {
  ChoiceMark,
  sheetChoiceRow,
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui";
import { Sheet, usePhoneLayout } from "@/components/ui/Sheet";
import { useLibrary } from "@/stores/library";
import { useSync } from "@/stores/sync";
import { isPhonePlatform } from "@/features/sync/helpers";
import { useRemoteBookState } from "@/features/sync/RemoteBookBadge";
import { requestLibraryRemoval, useDocDialogs } from "./DocumentDialogs";
import { changeCover, relinkDocument, revealDocument, setStatus, toggleCollection, toggleFavorite } from "@/features/documents/actions";
import { api, errorMessage, isMobile } from "@/services/api";
import { androidHaptic, isAndroidApp } from "@/services/androidSystem";
import { needsOcr, useOcr, useOcrAvailability } from "@/services/ocr";
import { collectionOptions } from "./CollectionDialog";
import { cn, STATUSES, STATUS_LABEL, swatch } from "@/utils";
import type { Document } from "@/types";

const CloseSheet = createContext(() => {});
const sheetRow = cn(sheetChoiceRow, "[&>svg]:size-5 [&>svg]:shrink-0");

let pendingTagUpdate = Promise.resolve();

function toggleTag(documentId: string, tagId: string) {
  // Read committed tags for each tap, even if the preceding library refresh failed.
  pendingTagUpdate = pendingTagUpdate
    .then(async () => {
      const { tagIds: savedTagIds } = await api.getDocument(documentId);
      const tagIds = savedTagIds.includes(tagId) ? savedTagIds.filter((id) => id !== tagId) : [...savedTagIds, tagId];
      await api.setDocumentTags(documentId, tagIds);

      const library = useLibrary.getState();
      try {
        await library.refreshDocuments();
        await library.refreshTags();
      } catch (e) {
        toast.error("Could not refresh tags", { description: errorMessage(e) });
      }
    })
    .catch((e) => {
      toast.error("Could not update tags", { description: errorMessage(e) });
    });
}

function SheetItem({
  children,
  onSelect,
  disabled,
  danger,
  checked,
}: {
  children: ReactNode;
  onSelect?: (event: Event) => void;
  disabled?: boolean;
  danger?: boolean;
  checked?: boolean;
}) {
  const close = useContext(CloseSheet);
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={checked}
      className={cn(sheetRow, "disabled:opacity-40", danger && "text-danger")}
      onClick={(event) => {
        onSelect?.(event.nativeEvent);
        if (!event.nativeEvent.defaultPrevented) close();
      }}
    >
      {children}
      {checked && <ChoiceMark />}
    </button>
  );
}

const SheetSub = ({ children }: { children: ReactNode }) => <details className="group/doc-sub">{children}</details>;
const SheetSubTrigger = ({ children }: { children: ReactNode }) => (
  <summary className={cn(sheetRow, "list-none [&::-webkit-details-marker]:hidden")}>
    {children} <ChevronDown className="ms-auto group-open/doc-sub:rotate-180" />
  </summary>
);
const SheetSubContent = ({ children }: { children: ReactNode }) => <div className="ms-4 border-s border-border ps-2">{children}</div>;
const SheetSeparator = () => <hr className="my-1 border-border" />;

export function DocumentMenu({
  doc,
  className,
  children,
}: {
  doc: Document;
  className: string;
  children: (trigger: ReactElement, sheetOpen: boolean) => ReactElement;
}) {
  const phone = usePhoneLayout() || isAndroidApp();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const touch = useRef(false);
  const trigger = (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        if (phone) setSheetOpen(true);
      }}
      className={className}
      aria-label="More actions"
      aria-haspopup={phone ? "dialog" : undefined}
      aria-expanded={phone ? sheetOpen : undefined}
    >
      <Ellipsis className="size-4" />
    </button>
  );
  const actions = phone ? (
    trigger
  ) : (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent onClick={(event) => event.stopPropagation()} className="w-56">
        <DocumentMenuItems doc={doc} kind="dropdown" />
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <>
      <ContextMenu
        open={phone ? sheetOpen : contextOpen}
        onOpenChange={(open) => {
          if (!phone) {
            setContextOpen(open);
            return;
          }
          if (open && touch.current) void androidHaptic("longPress");
          if (open) setSheetOpen(true);
        }}
        modal={!phone}
      >
        <ContextMenuTrigger
          asChild
          onPointerDown={(event) => {
            touch.current = event.pointerType === "touch" || event.pointerType === "pen";
          }}
        >
          {children(actions, phone && sheetOpen)}
        </ContextMenuTrigger>
        {!phone && (
          <ContextMenuContent className="w-56">
            <DocumentMenuItems doc={doc} kind="context" />
          </ContextMenuContent>
        )}
      </ContextMenu>
      {/* Outside the card: React bubbles portal events through the component tree, so a sheet
          rendered inside the card's context-menu trigger was closed by its own taps. */}
      {phone && (
        <Sheet open={sheetOpen} onOpenChange={setSheetOpen} title={doc.title}>
          <CloseSheet.Provider value={() => setSheetOpen(false)}>
            <DocumentMenuItems doc={doc} kind="sheet" />
          </CloseSheet.Provider>
        </Sheet>
      )}
    </>
  );
}

function menuComponents(kind: "context" | "dropdown" | "sheet") {
  return kind === "context"
    ? {
        Item: ContextMenuItem,
        Check: ContextMenuCheckboxItem,
        Sep: ContextMenuSeparator,
        Sub: ContextMenuSub,
        SubTrigger: ContextMenuSubTrigger,
        SubContent: ContextMenuSubContent,
      }
    : kind === "dropdown"
      ? {
          Item: DropdownMenuItem,
          Check: DropdownMenuCheckboxItem,
          Sep: DropdownMenuSeparator,
          Sub: DropdownMenuSub,
          SubTrigger: DropdownMenuSubTrigger,
          SubContent: DropdownMenuSubContent,
        }
      : {
          Item: SheetItem,
          Check: SheetItem,
          Sep: SheetSeparator,
          Sub: SheetSub,
          SubTrigger: SheetSubTrigger,
          SubContent: SheetSubContent,
        };
}

function RemoteMenuAction({ documentId, kind }: { documentId: string; kind: "context" | "dropdown" | "sheet" }) {
  const C = menuComponents(kind);
  const remote = useRemoteBookState(documentId);
  if (remote.active) {
    const detail =
      remote.download?.state === "checking"
        ? " (Checking…)"
        : remote.waitingMessage
          ? " (Waiting…)"
          : remote.percent !== null
            ? ` (${remote.percent}%)`
            : "";
    return (
      <C.Item onSelect={remote.cancel}>
        <X /> Cancel download{detail}
      </C.Item>
    );
  }
  return (
    <C.Item onSelect={remote.start} disabled={!remote.syncEnabled}>
      <CloudDownload /> Download
    </C.Item>
  );
}

function SendToDeviceMenu({ doc, kind }: { doc: Document; kind: "context" | "dropdown" | "sheet" }) {
  const C = menuComponents(kind);
  const status = useSync((s) => s.status);
  const sendBook = useSync((s) => s.sendBook);
  if (doc.remoteOnly || doc.missing || !status?.enabled || !status.supportsListening || status.restorePending) return null;
  const peers = status.peers.filter((p) => p.state !== "firstMerge" && p.state !== "unpaired");
  if (peers.length === 0) return null;

  const handleSend = async (deviceId: string, name: string, platform: string, state: string) => {
    try {
      await sendBook(doc.id, deviceId);
      const deferred = isPhonePlatform(platform) || state === "offline";
      toast(deferred ? `Will send to ${name}` : `Sending to ${name}`, {
        description: deferred ? `"${doc.title}" will copy next time ${name} is open on the same Wi-Fi.` : `"${doc.title}"`,
      });
    } catch (e) {
      toast.error(`Could not send to ${name}`, { description: errorMessage(e) });
    }
  };

  if (peers.length === 1) {
    const peer = peers[0];
    return (
      <C.Item onSelect={() => void handleSend(peer.deviceId, peer.name, peer.platform, peer.state)}>
        <Send /> Send to {peer.name}
      </C.Item>
    );
  }
  return (
    <C.Sub>
      <C.SubTrigger>
        <Send /> Send to device
      </C.SubTrigger>
      <C.SubContent>
        {peers.map((peer) => (
          <C.Item key={peer.deviceId} onSelect={() => void handleSend(peer.deviceId, peer.name, peer.platform, peer.state)}>
            <bdi dir="auto">{peer.name}</bdi>
          </C.Item>
        ))}
      </C.SubContent>
    </C.Sub>
  );
}

function DocumentMenuItems({ doc, kind }: { doc: Document; kind: "context" | "dropdown" | "sheet" }) {
  const ocr = useOcrAvailability();
  const C = menuComponents(kind);
  const navigate = useNavigate();
  const collections = useLibrary((s) => s.collections);
  const tags = useLibrary((s) => s.tags);
  const { openEdit, openRemove } = useDocDialogs();

  return (
    <>
      {doc.remoteOnly ? (
        <RemoteMenuAction documentId={doc.id} kind={kind} />
      ) : (
        <C.Item onSelect={() => navigate(`/read/${doc.id}`)} disabled={doc.missing}>
          <BookOpen /> {doc.progress > 0 ? "Continue reading" : "Open"}
        </C.Item>
      )}
      <SendToDeviceMenu doc={doc} kind={kind} />
      <C.Item onSelect={() => toggleFavorite(doc)}>
        <Star className={doc.favorite ? "fill-current text-warning!" : ""} /> {doc.favorite ? "Remove from favorites" : "Add to favorites"}
      </C.Item>
      <C.Sub>
        <C.SubTrigger>
          <CircleDot /> Reading status
        </C.SubTrigger>
        <C.SubContent>
          {STATUSES.map((s) => (
            <C.Check key={s} checked={doc.status === s} onSelect={() => setStatus([doc.id], s)}>
              {STATUS_LABEL[s]}
            </C.Check>
          ))}
        </C.SubContent>
      </C.Sub>
      <C.Sub>
        <C.SubTrigger>
          <FolderPlus /> Collections
        </C.SubTrigger>
        <C.SubContent>
          {collections.length === 0 && <C.Item disabled>No collections yet</C.Item>}
          {collectionOptions(collections).map((c) => (
            <C.Check
              key={c.id}
              checked={doc.collectionIds.includes(c.id)}
              onSelect={(e: Event) => {
                e.preventDefault();
                void toggleCollection(doc, c.id);
              }}
            >
              <span style={{ paddingInlineStart: c.depth * 12 }} className="flex items-center gap-2">
                <span className="size-2 rounded-full" style={{ background: swatch(collections.find((x) => x.id === c.id)!.color) }} />
                <bdi dir="auto">{c.label}</bdi>
              </span>
            </C.Check>
          ))}
        </C.SubContent>
      </C.Sub>
      <C.Sub>
        <C.SubTrigger>
          <Tag /> Tags
        </C.SubTrigger>
        <C.SubContent>
          {tags.length === 0 && <C.Item disabled>No tags yet — add them in Edit details</C.Item>}
          {tags.map((t) => (
            <C.Check
              key={t.id}
              checked={doc.tagIds.includes(t.id)}
              onSelect={(e: Event) => {
                e.preventDefault();
                toggleTag(doc.id, t.id);
              }}
            >
              <span className="flex items-center gap-2">
                <span className="size-2 rounded-full" style={{ background: swatch(t.color) }} />
                <bdi dir="auto">{t.name}</bdi>
              </span>
            </C.Check>
          ))}
        </C.SubContent>
      </C.Sub>
      <C.Sep />
      <C.Item onSelect={() => openEdit(doc.id)}>
        <Pencil /> Edit details…
      </C.Item>
      {needsOcr(doc) && ocr.available && (
        <C.Item onSelect={() => useOcr.getState().openDialog(doc.id)}>
          <ScanText /> Recognise text (OCR)
        </C.Item>
      )}
      <C.Item onSelect={() => changeCover(doc)}>
        <ImagePlus /> Change cover…
      </C.Item>
      {doc.remoteOnly || doc.missing ? (
        <C.Item onSelect={() => relinkDocument(doc)}>
          <Link /> Locate file…
        </C.Item>
      ) : isMobile() ? null : (
        <C.Item onSelect={() => revealDocument(doc)}>
          <ExternalLink /> Show in folder
        </C.Item>
      )}
      <C.Sep />
      <C.Item danger onSelect={() => requestLibraryRemoval([doc.id])}>
        <Trash /> {isMobile() ? "Remove from library…" : "Remove from library"}
      </C.Item>
      {!isMobile() && !doc.remoteOnly && !doc.missing && (
        <C.Item danger onSelect={() => openRemove([doc.id])}>
          <Trash /> Remove and delete file…
        </C.Item>
      )}
    </>
  );
}
