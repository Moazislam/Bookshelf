import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { BookOpen, Check, CloudDownload, Link, Star, Unlink, X } from "lucide-react";
import { Button } from "@/components/ui";
import { RemoteBookBadge, useRemoteBookState } from "@/features/sync/RemoteBookBadge";
import { remoteDeviceLabel } from "@/features/sync/helpers";
import { usePhoneLayout } from "@/components/ui/Sheet";
import { relinkDocument } from "@/features/documents/actions";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { fileUrl } from "@/services/api";
import { useSettings } from "@/stores/settings";
import { useSync } from "@/stores/sync";
import { cn } from "@/utils";
import type { Document } from "@/types";
import { cacheCoverColor, readCoverColor } from "./coverColor";
import { BookTransitionCover, useBookReturn, useOpenBook } from "./DocumentCover";
import { DocumentMenu } from "./DocumentMenu";
import { leanAngle, packShelves, shelfOf, spineBinding, spineColors, spineHeight, spineWidth, verticalNeighbour } from "./shelfLayout";
import { useContainerWidth, useScrollParent } from "./virtualLayout";
import { motionTiming } from "@/utils/motion";

const SOURCE = "library-shelf";
const GAP = 1;
/** Space between the case and its first and last books. */
const PAD = 8;
/** Plain grey, but solid, so the title stays readable. */
const MISSING = ["#6b6761", "#ffffff"];
/** Room above the books for a lifted spine and its ribbon. Then the board, which the books stand on by a few pixels. */
const LIFT = 28;
const BOARD = 18;

/** Read a cover's colour once; after that it comes from the cache. */
function useSpineColor({ id, updatedAt, hasCover }: Document) {
  const [, refresh] = useState(0);
  const color = hasCover ? readCoverColor(id, updatedAt) : null;
  const unknown = color === undefined;
  useEffect(() => {
    if (!unknown) return;
    let alive = true;
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.src = fileUrl.cover(id, updatedAt);
    image
      .decode()
      .then(() => {
        if (!alive) return;
        cacheCoverColor(id, updatedAt, image);
        refresh((n) => n + 1);
      })
      // The generated colours stay when a cover can't be read.
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [id, updatedAt, unknown]);
  return color;
}

interface ShelfBookProps {
  doc: Document;
  index: number;
  width: number;
  coverHeight: number;
  open: boolean;
  /** Already out when the page appeared, such as after coming back from the reader. */
  settled: boolean;
  tabStop: boolean;
  /** Degrees this book leans on the one before it. */
  lean: number;
  rtl: boolean;
  selected: boolean;
  selecting: boolean;
  /** The More button, for the open book only. */
  menu: ReactElement | null;
  onToggle: (index: number) => void;
  onSelect: (id: string, e: React.MouseEvent) => void;
}

/** Closed books stay light: a shelf draws dozens at a time while scrolling. */
function RemoteShelfBook(props: ShelfBookProps) {
  const label = useSync((s) => remoteDeviceLabel(s.status?.peers));
  return <ShelfBookInner {...props} remoteLabel={label} />;
}

const ShelfBook = memo(function ShelfBook(props: ShelfBookProps) {
  return props.doc.remoteOnly ? <RemoteShelfBook {...props} /> : <ShelfBookInner {...props} />;
});

function ShelfBookInner(props: ShelfBookProps & { remoteLabel?: string }) {
  const { doc, index, width, coverHeight, open, tabStop, lean, rtl, selected, selecting, onToggle, onSelect, remoteLabel } = props;
  const coverColor = useSpineColor(doc);
  const [background, color] = doc.remoteOnly
    ? spineColors(doc.title, coverColor)
    : doc.missing
      ? MISSING
      : spineColors(doc.title, coverColor);
  const name = [doc.title, doc.author, doc.favorite && "favorite", doc.remoteOnly ? remoteLabel : doc.missing && "file missing"]
    .filter(Boolean)
    .join(", ");
  const height = open ? coverHeight : Math.round(coverHeight * spineHeight(doc.id));
  const reading = doc.progress > 0 && doc.status !== "completed";
  return (
    <div
      data-shelf-book={doc.id}
      className={cn(
        "relative min-w-0 self-end transition-[translate,rotate] duration-(--motion-normal) ease-(--motion-ease)",
        open ? "z-10 shrink-0 translate-y-1" : "shrink",
        selected && "z-10",
        !open && (selected ? "-translate-y-2" : "hover:-translate-y-2 has-[:focus-visible]:-translate-y-2"),
      )}
      style={{
        flexBasis: open ? Math.round((coverHeight * 2) / 3) : width,
        height,
        marginInlineStart: lean ? Math.round(height * Math.sin((lean * Math.PI) / 180)) : undefined,
        rotate: lean ? `${rtl ? lean : -lean}deg` : undefined,
        transformOrigin: rtl ? "bottom right" : "bottom left",
      }}
    >
      {reading && !open && <span aria-hidden="true" className="spine-ribbon" style={{ height: 14 + Math.round(doc.progress * 14) }} />}
      <button
        type="button"
        data-book-target={doc.id}
        data-shelf-index={index}
        tabIndex={tabStop ? 0 : -1}
        aria-label={selecting ? (selected ? "Deselect " : "Select ") + name : name}
        aria-expanded={selecting ? undefined : open}
        title={doc.author ? doc.title + " · " + doc.author : doc.title}
        onClick={(e) => {
          if (selecting || e.ctrlKey || e.metaKey || e.shiftKey) return onSelect(doc.id, e);
          // The second half of a double-click shouldn't put the book straight back.
          if (open && e.detail > 1) return;
          onToggle(index);
        }}
        className={cn(
          "absolute inset-0 overflow-hidden",
          open ? "z-10 rounded-[4px]" : "spine",
          !open && doc.remoteOnly && "opacity-85",
          open && selected && "ring-3 ring-accent",
        )}
        data-selected={selected || undefined}
        data-binding={open ? undefined : spineBinding(doc.id)}
        style={open ? undefined : ({ "--spine": background, "--spine-fg": color } as React.CSSProperties)}
      >
        {!open && (
          <>
            <span className="spine-title">
              <span data-spine-title className="spine-text" style={{ fontSize: Math.min(16, Math.max(12, Math.round(width * 0.28))) }}>
                <span dir="auto" className="block max-h-full truncate">
                  {doc.title}
                </span>
                {doc.author && width >= 46 && (
                  <span dir="auto" className="block max-h-full truncate text-[0.72em] font-normal">
                    {doc.author}
                  </span>
                )}
              </span>
            </span>
            {(selected || doc.remoteOnly || doc.missing || doc.favorite) && (
              <span className="absolute inset-x-0 bottom-[7px] grid place-items-center">
                {selected ? (
                  <Check className="size-3.5" strokeWidth={3} />
                ) : doc.remoteOnly ? (
                  <CloudDownload className="size-3" />
                ) : doc.missing ? (
                  <Unlink className="size-3" />
                ) : (
                  <Star className="size-3 fill-current" />
                )}
              </span>
            )}
          </>
        )}
      </button>
      {open && <OpenCover {...props} />}
    </div>
  );
}

function RemoteOpenCoverControls({ documentId }: { documentId: string }) {
  const remote = useRemoteBookState(documentId);
  const notice = remote.waitingMessage ?? remote.error;
  return (
    <>
      <RemoteBookBadge
        documentId={documentId}
        className="pointer-events-none absolute inset-x-9 top-2 z-20 justify-center max-md:inset-x-11"
      />
      {notice && (
        <p
          role={remote.error ? "alert" : "status"}
          aria-live={remote.error ? undefined : "polite"}
          className="absolute inset-x-2 top-9 z-20 rounded bg-surface/95 px-2 py-1 text-[11px] text-fg shadow"
        >
          {notice}
        </p>
      )}
      <Button
        variant={remote.active ? "secondary" : "primary"}
        size="sm"
        disabled={!remote.active && !remote.syncEnabled}
        className="absolute inset-x-2 bottom-2 z-20 shadow-md max-md:h-11"
        onClick={() => {
          if (remote.active) remote.cancel();
          else remote.start();
        }}
      >
        {remote.active ? <X /> : <CloudDownload />}
        {remote.active ? "Cancel" : "Download"}
      </Button>
    </>
  );
}

function OpenCover({ doc, settled, selected, menu, onSelect }: ShelfBookProps) {
  const openBook = useOpenBook();
  const reading = doc.progress > 0 && doc.status !== "completed";
  return (
    <div className={cn("absolute inset-0", !settled && "animate-[book-turn_var(--motion-normal)_var(--motion-ease)]")}>
      <BookTransitionCover
        source={SOURCE}
        doc={doc}
        // The select button sits where a generated cover has a short line.
        className={cn(
          "size-full rounded-[4px] shadow-lg [&_.rounded-full]:invisible",
          doc.remoteOnly ? "opacity-85 pb-12 max-md:pb-14" : doc.missing && "opacity-50 grayscale",
        )}
      />
      <span aria-hidden="true" className="cover-hinge" />
      {doc.favorite && <Star className="absolute bottom-13 end-2 size-4 fill-warning text-warning drop-shadow" />}
      <button
        type="button"
        aria-label={(selected ? "Deselect " : "Select ") + doc.title}
        onClick={(e) => onSelect(doc.id, e)}
        className={cn(
          "absolute start-2 top-2 z-20 grid size-5 place-items-center rounded-full border-2 text-white shadow max-md:after:absolute max-md:after:-inset-3.5",
          selected ? "border-accent bg-accent" : "border-white bg-black/30",
        )}
      >
        {selected && <Check className="size-3" strokeWidth={3} />}
      </button>
      {menu}
      {doc.remoteOnly ? (
        <RemoteOpenCoverControls documentId={doc.id} />
      ) : (
        <Button
          variant="primary"
          size="sm"
          className="absolute inset-x-2 bottom-2 z-20 shadow-md max-md:h-11"
          onClick={(e) => {
            if (doc.missing) void relinkDocument(doc);
            else openBook(`/read/${doc.id}`, SOURCE, e.detail === 0 ? doc.id : undefined);
          }}
        >
          {doc.missing ? <Link /> : <BookOpen />}
          {doc.missing ? "Locate file" : reading ? "Continue" : "Read"}
        </Button>
      )}
      {reading && (
        <div className="absolute inset-x-0 bottom-0 h-[3px] overflow-hidden rounded-b-[5px] bg-black/25">
          <div className="h-full bg-accent" style={{ width: `${doc.progress * 100}%` }} />
        </div>
      )}
    </div>
  );
}

/** Books as spines on shelves. One tab stop: arrow keys, Home and End move between books, Escape puts one back. */
export function ShelfView({
  docs,
  selected,
  onSelect,
}: {
  docs: Document[];
  selected: Set<string>;
  onSelect: (id: string, e: React.MouseEvent) => void;
}) {
  const phone = usePhoneLayout();
  const reduced = useReducedMotion();
  const rtl = useSettings((s) => s.direction) === "rtl";
  const returned = useBookReturn();
  const [returnedId] = useState(() => (returned?.source === SOURCE ? returned.readerPath.replace("/read/", "") : null));
  const [openId, setOpenId] = useState(returnedId);
  const [activeId, setActiveId] = useState(returnedId);
  const [menuId, setMenuId] = useState(returnedId);
  const ref = useRef<HTMLDivElement>(null);
  const focusIndex = useRef<number | null>(null);
  /** Where the books were on screen before one opened or closed. */
  const lefts = useRef<Map<string, number> | null>(null);
  const width = useContainerWidth(ref);
  const getScroll = useScrollParent();

  const coverHeight = phone ? 204 : 228;
  const rowHeight = LIFT + coverHeight + BOARD;
  const widths = useMemo(() => docs.map((doc) => spineWidth(doc.pageCount, phone)), [docs, phone]);
  const starts = useMemo(() => (width ? packShelves(widths, width - PAD * 2, GAP) : []), [widths, width]);
  const activeIndex = Math.max(
    0,
    docs.findIndex((doc) => doc.id === activeId),
  );
  const virtualizer = useVirtualizer({
    count: starts.length,
    getScrollElement: getScroll,
    estimateSize: () => rowHeight,
    initialOffset: returned?.scrollTop ?? 0,
    overscan: 2,
    scrollMargin: ref.current?.offsetTop ?? 0,
  });
  useLayoutEffect(() => virtualizer.measure(), [virtualizer, rowHeight]);

  /** Bring a book's whole shelf between the sticky toolbar and the phone dock. */
  const reveal = useCallback(
    (index: number, smooth: boolean) => {
      const scroll = getScroll();
      const shelf = ref.current;
      if (!scroll || !shelf) return;
      const toolbar = shelf.previousElementSibling?.getBoundingClientRect().height ?? 0;
      const covered = parseFloat(getComputedStyle(scroll).scrollPaddingBottom) || 0;
      const shelfTop = scroll.scrollTop + shelf.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
      const top = shelfTop + shelfOf(starts, index) * rowHeight;
      const highest = top - toolbar;
      const lowest = top + rowHeight + covered - scroll.clientHeight;
      const next = scroll.scrollTop > highest ? highest : scroll.scrollTop < lowest ? Math.min(lowest, highest) : undefined;
      if (next !== undefined) scroll.scrollTo({ top: next, behavior: smooth && !reduced ? "smooth" : "auto" });
    },
    [getScroll, starts, rowHeight, reduced],
  );

  const books = () => [...(ref.current?.querySelectorAll<HTMLElement>("[data-shelf-book]") ?? [])];
  const changeOpen = useCallback((next: (current: string | null) => string | null) => {
    lefts.current = new Map(books().map((el) => [el.dataset.shelfBook!, el.getBoundingClientRect().left]));
    setOpenId(next);
  }, []);
  // The shelf is laid out once with the book open or closed. Its neighbours then slide over from where they were.
  useLayoutEffect(() => {
    const before = lefts.current;
    lefts.current = null;
    if (!before || reduced) return;
    const all = books();
    for (const el of all) el.getAnimations?.().forEach((animation) => animation.id === "shelf" && animation.cancel());
    const moves = all.map((el) => [el, (before.get(el.dataset.shelfBook!) ?? NaN) - el.getBoundingClientRect().left] as const);
    const timing = motionTiming(document.documentElement);
    for (const [el, shift] of moves) {
      if (Math.abs(shift) >= 1) el.animate?.([{ transform: `translateX(${shift}px)` }, { transform: "none" }], { id: "shelf", ...timing });
    }
  }, [openId, reduced]);

  const onToggle = useCallback(
    (index: number) => {
      const { id } = docs[index];
      changeOpen((current) => (current === id ? null : id));
      setActiveId(id);
      reveal(index, true);
    },
    [docs, reveal, changeOpen],
  );

  // The next book can be on a shelf that isn't mounted yet, so focus follows once it is.
  useLayoutEffect(() => {
    if (focusIndex.current === null) return;
    const target = ref.current?.querySelector<HTMLElement>(`[data-shelf-index="${focusIndex.current}"]`);
    if (!target) return;
    focusIndex.current = null;
    target.focus({ preventScroll: true });
  });

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // Menus and dialogs opened from a book bubble here through React.
    if (!(event.target instanceof HTMLElement) || !event.currentTarget.contains(event.target)) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "Escape" && openId !== null) {
      event.preventDefault();
      const index = docs.findIndex((doc) => doc.id === openId);
      if (index >= 0) {
        focusIndex.current = index;
        reveal(index, false);
      }
      changeOpen(() => null);
      return;
    }
    const from = event.target.dataset.shelfIndex;
    if (from === undefined) return;
    const index = Number(from);
    const move: Record<string, () => number | undefined> = {
      ArrowRight: () => index + (rtl ? -1 : 1),
      ArrowLeft: () => index + (rtl ? 1 : -1),
      ArrowDown: () => verticalNeighbour(widths, starts, GAP, index, 1),
      ArrowUp: () => verticalNeighbour(widths, starts, GAP, index, -1),
      Home: () => 0,
      End: () => docs.length - 1,
    };
    if (!Object.hasOwn(move, event.key)) return;
    event.preventDefault();
    const next = move[event.key]();
    if (next === undefined || next < 0 || next >= docs.length) return;
    focusIndex.current = next;
    setActiveId(docs[next].id);
    reveal(next, false);
  };

  /** All books share one menu. Point it at the book under the pointer or focus before it can open. */
  const aimMenu = (event: React.SyntheticEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return;
    const id = event.target.closest<HTMLElement>("[data-shelf-book]")?.dataset.shelfBook;
    if (id !== undefined) setMenuId(id);
    // Between books there is nothing to open a menu for.
    else if (event.type !== "focus") event.preventDefault();
    return id;
  };

  const selecting = selected.size > 0;
  const rows = virtualizer.getVirtualItems();
  // Tab must reach the shelf even when the book used last is on a shelf that isn't drawn.
  const drawn = rows.some((row) => row.index === shelfOf(starts, activeIndex));
  const inView = Math.min((virtualizer.range?.startIndex ?? 0) + 1, virtualizer.range?.endIndex ?? 0);
  const tabIndex = drawn ? activeIndex : (starts[inView] ?? 0);

  return (
    <DocumentMenu
      doc={docs.find((doc) => doc.id === menuId) ?? docs[activeIndex]}
      className="absolute end-1 top-1 z-20 grid size-7 place-items-center rounded-md bg-black/55 text-white hover:bg-black/75 max-md:end-0 max-md:top-0 max-md:size-11 max-md:bg-transparent max-md:[&_svg]:size-6 max-md:[&_svg]:rounded-md max-md:[&_svg]:bg-black/55 max-md:[&_svg]:p-0.5"
    >
      {(menu, sheetOpen) => (
        <div
          ref={ref}
          role="group"
          aria-label="Bookshelf"
          className="bookcase relative isolate mx-4 my-5 md:mx-8 md:my-7"
          // Shelves need the width first. Until then, keep enough height for the page to return to its scroll position.
          style={{ height: width ? virtualizer.getTotalSize() : (returned?.scrollTop ?? 0) + window.innerHeight }}
          onKeyDown={onKeyDown}
          onPointerDownCapture={aimMenu}
          onContextMenuCapture={aimMenu}
          onFocusCapture={(event) => {
            const id = aimMenu(event);
            if (id !== undefined) setActiveId(id);
          }}
          // Lifting the finger after a long press isn't a tap on the book.
          onClickCapture={sheetOpen ? (event) => event.stopPropagation() : undefined}
        >
          {width > 0 &&
            rows.map((row) => {
              const start = starts[row.index];
              const books = docs.slice(start, starts[row.index + 1]);
              const last = books.length - 1;
              const used = widths.slice(start, start + books.length).reduce((sum, w) => sum + w + GAP, 0);
              // Opening a book needs the space, so a leaning one stands up.
              const lean =
                last < 2 || books.some((doc) => doc.id === openId)
                  ? 0
                  : leanAngle(
                      books[last].id,
                      coverHeight * spineHeight(books[last].id),
                      coverHeight * spineHeight(books[last - 1].id),
                      width - PAD * 2 - used,
                    );
              return (
                <div
                  key={row.key}
                  className="bookcase-shelf absolute inset-x-0"
                  style={{ top: row.start - virtualizer.options.scrollMargin, height: rowHeight, paddingTop: LIFT }}
                >
                  <div className="relative z-10 flex" style={{ height: coverHeight, gap: GAP, paddingInline: PAD }}>
                    {books.map((doc, i) => (
                      <ShelfBook
                        key={doc.id}
                        doc={doc}
                        index={start + i}
                        width={widths[start + i]}
                        coverHeight={coverHeight}
                        open={doc.id === openId}
                        settled={doc.id === returnedId}
                        tabStop={start + i === tabIndex}
                        lean={i === last ? lean : 0}
                        rtl={rtl}
                        selected={selected.has(doc.id)}
                        selecting={selecting}
                        menu={doc.id === openId ? menu : null}
                        onToggle={onToggle}
                        onSelect={onSelect}
                      />
                    ))}
                  </div>
                  <div aria-hidden="true" className="bookcase-board" />
                </div>
              );
            })}
        </div>
      )}
    </DocumentMenu>
  );
}
