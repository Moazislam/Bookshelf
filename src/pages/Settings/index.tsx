import { useEffect, useState } from "react";
import { open, save, ask } from "@tauri-apps/plugin-dialog";
import { Archive, BookOpen, Check, Database, FolderOpen, Keyboard, Library, Palette, RefreshCw, RotateCcw, Upload, Download, Wrench, CircleQuestionMark } from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage, isMobile, type LanguagePack } from "@/services/api";
import { isAndroidApp } from "@/services/androidSystem";
import { canSelfUpdateOnAndroid, checkForUpdates, getCurrentVersion, installUpdate, openReleasePage, restartToFinishUpdate, usesMobileUpdates } from "@/services/updates";
import { useBreadcrumbs, useAsync, formatShortcut } from "@/hooks";
import { useSettings, DEFAULT_SHORTCUTS, DARK_PALETTES, LIGHT_PALETTES, type Accent, type Settings } from "@/stores/settings";
import { useUpdates } from "@/stores/updates";
import { EyeComfortControls } from "@/components/layout/EyeComfort";
import { refreshLibrary, useLibrary } from "@/stores/library";
import { enqueuePdfProcessing } from "@/services/pdfProcessing";
import { refreshOcrModelStatus, useOcr } from "@/services/ocr";
import { downloadLanguagePack, refreshLanguages, useLanguages } from "@/stores/languages";
import { LanguagePicker } from "@/features/ocr/OcrDialog";
import { readingTextStyle, useGlobalTypography, useReadingPalette } from "@/features/reading/engines/common";
import { READING_LINE_LENGTHS, READING_THEME_OPTIONS, READING_WIDTH_OPTIONS } from "@/features/reading/typography";
import { Button, Input, Kbd, SegmentedControl, Select, Progress, Slider, Spinner, Switch } from "@/components/ui";
import { highlightsToMarkdown, notesToMarkdown } from "@/features/annotations/export";
import { cn, formatBytes } from "@/utils";
import { rearmReaderTour, replayLibraryTour } from "@/features/tour/useTour";

const SECTIONS = [
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "reading", label: "Reading", icon: BookOpen },
  { id: "library", label: "Library", icon: Library },
  { id: "data", label: "Data & backup", icon: Database },
  { id: "shortcuts", label: "Keyboard shortcuts", icon: Keyboard },
  { id: "updates", label: "Updates", icon: RefreshCw },
  { id: "help", label: "Help", icon: CircleQuestionMark },
] as const;

function Row({ label, description, children }: { label: string; description?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 border-b border-border py-4 last:border-0 sm:flex-row sm:items-center sm:justify-between sm:gap-8">
      <div className="min-w-0">
        <div className="text-[14px] font-medium">{label}</div>
        {description && <div className="mt-0.5 text-[13px] text-muted">{description}</div>}
      </div>
      {/* p-1/-m-1: 4px of room so focus outlines and rings aren't clipped by the scroller. */}
      <div className="-m-1 max-w-full shrink-0 overflow-x-auto p-1">{children}</div>
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="mb-1 font-serif text-[19px] font-medium">{title}</h2>
      <div className="rounded-xl border border-border bg-surface px-5 shadow-sm">{children}</div>
    </section>
  );
}

const ACCENTS: { id: Accent; color: string; label: string }[] = [
  { id: "ember", color: "#b5562f", label: "Ember" },
  { id: "ink", color: "#3b5ba9", label: "Ink" },
  { id: "moss", color: "#4a7656", label: "Moss" },
  { id: "plum", color: "#7a4e8c", label: "Plum" },
  { id: "slate", color: "#4b5563", label: "Slate" },
];

type PaletteDef = (typeof LIGHT_PALETTES)[number] | (typeof DARK_PALETTES)[number];

function PaletteCard({ p, selected, onSelect }: { p: PaletteDef; selected: boolean; onSelect: () => void }) {
  return (
    <button onClick={onSelect} className={cn("group flex flex-col gap-1.5 text-left", selected ? "text-fg" : "text-muted hover:text-fg")} aria-pressed={selected}>
      <span className={cn("relative block h-[68px] w-[104px] overflow-hidden rounded-lg border-2 transition", selected ? "border-accent" : "border-border group-hover:border-border-strong")} style={{ background: p.bg }}>
        <span className="absolute inset-y-0 left-0 w-6" style={{ background: p.surface, borderRight: `1px solid ${p.border}` }} />
        <span className="absolute left-8 right-2.5 top-2.5 h-9 rounded-md" style={{ background: p.surface, border: `1px solid ${p.border}` }} />
        <span className="absolute left-10 top-4 h-1.5 w-10 rounded-full" style={{ background: p.fg }} />
        <span className="absolute left-10 top-7 h-1 w-14 rounded-full opacity-50" style={{ background: p.fg }} />
        <span className="absolute bottom-2 left-8 h-2 w-8 rounded-full bg-accent" />
        {selected && <span className="absolute right-1.5 bottom-1.5 grid size-4 place-items-center rounded-full bg-accent"><Check className="size-2.5 text-accent-fg" /></span>}
      </span>
      <span className="text-[12px] font-medium">{p.label}</span>
    </button>
  );
}

function Appearance() {
  const v = useSettings((s) => s.values);
  const set = useSettings((s) => s.set);
  const [name, setName] = useState(v["profile.name"]);
  return (
    <Group title="Appearance">
      <Row label="Theme" description="Follow your system or pick one.">
        <SegmentedControl value={v["appearance.theme"]} onChange={(x) => set("appearance.theme", x)} options={[{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }, { value: "system", label: "System" }]} />
      </Row>
      <div className="border-b border-border py-4">
        <div className="text-[14px] font-medium">Light theme</div>
        <div className="mt-0.5 text-[13px] text-muted">Used in Light mode, and in System mode during the day.</div>
        <div className="mt-3 flex flex-wrap gap-4">
          {LIGHT_PALETTES.map((p) => <PaletteCard key={p.id} p={p} selected={v["appearance.lightPalette"] === p.id} onSelect={() => set("appearance.lightPalette", p.id)} />)}
        </div>
      </div>
      <div className="border-b border-border py-4">
        <div className="text-[14px] font-medium">Dark theme</div>
        <div className="mt-0.5 text-[13px] text-muted">Used in Dark mode, and in System mode at night.</div>
        <div className="mt-3 flex flex-wrap gap-4">
          {DARK_PALETTES.map((p) => <PaletteCard key={p.id} p={p} selected={v["appearance.darkPalette"] === p.id} onSelect={() => set("appearance.darkPalette", p.id)} />)}
        </div>
      </div>
      <Row label="Accent colour">
        {/* p-1 keeps the selected ring and its offset inside the scrolling row. */}
        <div className="flex gap-2 p-1">
          {ACCENTS.map((a) => (
            <button key={a.id} title={a.label} aria-label={a.label} onClick={() => set("appearance.accent", a.id)} className={cn("grid size-7 place-items-center rounded-full ring-offset-2 ring-offset-surface", v["appearance.accent"] === a.id && "ring-2 ring-fg/40")} style={{ background: a.color }}>
              {v["appearance.accent"] === a.id && <Check className="size-3.5 text-white" />}
            </button>
          ))}
        </div>
      </Row>
      <Row label="Interface density">
        <SegmentedControl value={v["appearance.density"]} onChange={(x) => set("appearance.density", x)} options={[{ value: "comfortable", label: "Comfortable" }, { value: "compact", label: "Compact" }]} />
      </Row>
      <Row label="Interface font">
        <SegmentedControl value={v["appearance.uiFont"]} onChange={(x) => set("appearance.uiFont", x)} options={[{ value: "inter", label: "Inter" }, { value: "system", label: "System" }]} />
      </Row>
      <Row label="Your name" description="Used for the dashboard greeting. Stays on this computer.">
        <Input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => set("profile.name", name.trim())} placeholder="Optional" className="w-52" />
      </Row>
    </Group>
  );
}

function Reading() {
  const v = useSettings((s) => s.values);
  const set = useSettings((s) => s.set);
  const typography = useGlobalTypography();
  const palette = useReadingPalette(typography.theme);
  return (
    <>
      <Group title="Reader controls">
        <Row label="Page turn animation" description="Applies to paginated reading layouts.">
          <SegmentedControl value={v["reading.pageTurn"]} onChange={(x) => set("reading.pageTurn", x)} options={[{ value: "slide", label: "Slide" }, { value: "fade", label: "Fade" }, { value: "none", label: "None" }]} />
        </Row>
        <Row label="Auto-hide reader controls" description="On desktop, hide the header and footer after three seconds. Move to the top or bottom edge to show them.">
          <Switch checked={v["reading.autoHideChrome"]} onChange={(x) => set("reading.autoHideChrome", x)} label="Auto-hide reader controls" />
        </Row>
      </Group>
      {isAndroidApp() && (
        <Group title="Android">
          <Row label="Keep screen on" description="Keep the display awake while a book is open.">
            <Switch checked={v["reading.keepScreenOn"]} onChange={(x) => set("reading.keepScreenOn", x)} label="Keep screen on" />
          </Row>
          <Row label="Volume buttons turn pages" description="Use volume down for next and volume up for previous.">
            <Switch checked={v["reading.volumeKeys"]} onChange={(x) => set("reading.volumeKeys", x)} label="Volume buttons turn pages" />
          </Row>
        </Group>
      )}
      <Group title="PDF">
        <Row label="Default zoom">
          <Select value={String(v["reading.pdfZoom"])} onChange={(e) => set("reading.pdfZoom", e.target.value === "fit-width" || e.target.value === "fit-page" ? e.target.value : Number(e.target.value))} className="w-40">
            <option value="fit-width">Fit width</option>
            <option value="fit-page">Fit page</option>
            {[0.75, 1, 1.25, 1.5, 2].map((z) => <option key={z} value={z}>{z * 100}%</option>)}
          </Select>
        </Row>
        <Row label="Page layout">
          <SegmentedControl value={v["reading.pdfLayout"]} onChange={(x) => set("reading.pdfLayout", x)} options={[{ value: "continuous", label: "Continuous" }, { value: "single", label: "Single page" }]} />
        </Row>
        <Row label="Dark pages in dark mode" description="Inverts page colours for comfortable night reading.">
          <Switch checked={v["reading.pdfDarkInvert"]} onChange={(x) => set("reading.pdfDarkInvert", x)} label="Dark pages" />
        </Row>
        <Row label="Two-page spread">
          <Switch checked={v["reading.pdfSpread"]} onChange={(x) => set("reading.pdfSpread", x)} label="Two-page spread" />
        </Row>
        <Row label="Cover page on its own">
          <Switch checked={v["reading.pdfCoverPage"]} onChange={(x) => set("reading.pdfCoverPage", x)} label="Cover page on its own" />
        </Row>
        <Row label="Right-to-left spreads">
          <Switch checked={v["reading.pdfRightToLeft"]} onChange={(x) => set("reading.pdfRightToLeft", x)} label="Right-to-left spreads" />
        </Row>
      </Group>
      <Group title="Typography">
        <Row label="Reading theme">
          <SegmentedControl value={v["reading.theme"]} onChange={(x) => set("reading.theme", x)} options={READING_THEME_OPTIONS} className="flex-wrap" />
        </Row>
        <Row label="Font">
          <Select value={v["reading.font"]} onChange={(e) => set("reading.font", e.target.value as Settings["reading.font"])} className="w-48">
            <option value="literata">Literata</option>
            <option value="serif">Source Serif</option>
            <option value="sans">Inter</option>
            <option value="publisher">Publisher default (EPUB)</option>
          </Select>
        </Row>
        <Row label="Font size" description={`${v["reading.fontSize"]}%`}>
          <Slider value={v["reading.fontSize"]} min={70} max={200} step={5} onChange={(x) => set("reading.fontSize", x)} className="w-48" label="Font size" />
        </Row>
        <Row label="Line spacing" description={v["reading.lineHeight"].toFixed(2)}>
          <Slider value={v["reading.lineHeight"]} min={1.2} max={2.4} step={0.05} onChange={(x) => set("reading.lineHeight", x)} className="w-48" label="Line spacing" />
        </Row>
        <Row label="Line length" description={`Up to ${READING_LINE_LENGTHS[typography.width]} characters`}>
          <SegmentedControl value={v["reading.width"]} onChange={(x) => set("reading.width", x)} options={READING_WIDTH_OPTIONS} />
        </Row>
        <Row label="Text alignment">
          <SegmentedControl value={v["reading.align"]} onChange={(x) => set("reading.align", x)} options={[{ value: "left", label: "Left" }, { value: "justify", label: "Justified" }]} />
        </Row>
        <Row label="EPUB layout">
          <SegmentedControl value={v["reading.epubFlow"]} onChange={(x) => set("reading.epubFlow", x)} options={[{ value: "paginated", label: "Paginated" }, { value: "scrolled", label: "Continuous scroll" }]} />
        </Row>
        <div className="py-4">
          <h3 className="mb-3 text-[14px] font-medium">Reading preview</h3>
          <div className="rounded-lg border border-border px-4 py-5" style={{ background: palette.bg, color: palette.fg }}>
            <div className="prose-reader reader-prose mx-auto" data-align={typography.align} style={readingTextStyle(typography)}>
              <p>Some books are best read slowly. A few quiet pages can make a familiar place feel different, or leave you with a question to carry into the next chapter.</p>
            </div>
          </div>
        </div>
      </Group>
    </>
  );
}

function OcrModelSettings() {
  const engine = useSettings((s) => s.values["ocr.engine"]);
  const set = useSettings((s) => s.set);
  const status = useOcr((s) => s.modelStatus);
  const downloading = useOcr((s) => s.modelDownload !== null);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => {
    void refreshOcrModelStatus();
  }, []);

  const remove = async (id: string) => {
    setDeleting(true);
    try {
      await api.ocrDeleteModels(id);
      await refreshOcrModelStatus();
    } catch (e) {
      toast.error("Could not delete the model pack", { description: errorMessage(e) });
    } finally {
      setDeleting(false);
    }
  };

  if (!status?.supported) return null;
  const installed = status.packs.filter((pack) => pack.installed);
  return (
    <>
      <Row label="Engine" description="Auto uses enhanced recognition when its language models are installed.">
        <Select aria-label="Text recognition engine" value={engine} onChange={(e) => set("ocr.engine", e.target.value as Settings["ocr.engine"])} className="w-40">
          <option value="auto">Auto</option>
          <option value="paddle">Enhanced</option>
          <option value="tesseract">Standard</option>
        </Select>
      </Row>
      <div className="border-b border-border py-4">
        <div className="text-[14px] font-medium">Enhanced recognition model packs</div>
        {installed.length ? (
          <ul className="mt-2 space-y-2">
            {installed.map(({ id, sizeBytes }) => (
              <li key={id} className="flex items-center justify-between gap-3 text-[13px]">
                <span><span className="capitalize">{id}</span> <span className="text-muted">· {formatBytes(sizeBytes)}</span></span>
                <Button size="sm" variant="ghost" disabled={deleting || downloading} aria-label={`Delete ${id} model pack`} onClick={() => remove(id)}>Delete</Button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="mt-0.5 text-[13px] text-muted">Download model packs from the text recognition dialog for a scanned book.</div>
        )}
      </div>
    </>
  );
}

function LanguagePackRow({ pack }: { pack: LanguagePack }) {
  const download = useLanguages((s) => s.downloads[pack.id]);
  const busy = useLanguages((s) => Object.keys(s.downloads).length > 0);
  const [deleting, setDeleting] = useState(false);
  const startDownload = async () => {
    try {
      await downloadLanguagePack(pack.id);
    } catch (e) {
      toast.error("Could not download the language pack", { description: errorMessage(e) });
    }
  };
  const remove = async () => {
    if (!(await ask(`Delete the ${pack.label} language pack? You can download it again later.`, { title: "Delete language pack", kind: "warning" }))) return;
    setDeleting(true);
    try {
      await api.languageDelete(pack.id);
      await refreshLanguages();
    } catch (e) {
      toast.error("Could not delete the language pack", { description: errorMessage(e) });
    } finally {
      setDeleting(false);
    }
  };
  const fraction = download && download.total > 0 ? download.received / download.total : 0;
  return (
    <Row label={pack.label} description={formatBytes(pack.sizeBytes)}>
      {download ? (
        <div className="flex w-full min-w-0 items-center gap-3 sm:w-48">
          <Progress value={fraction} className="flex-1" />
          <span className="w-9 text-right text-[12px] tabular-nums text-muted">{Math.round(fraction * 100)}%</span>
        </div>
      ) : pack.installed ? (
        <Button size="sm" variant="ghost" disabled={deleting || busy} aria-label={`Delete ${pack.label} language pack`} onClick={remove}>Delete</Button>
      ) : (
        <Button size="sm" disabled={busy} aria-label={`Download ${pack.label} language pack`} onClick={startDownload}>
          <Download /> Download
        </Button>
      )}
    </Row>
  );
}

function LanguagesSettings() {
  const packs = useLanguages((s) => s.packs);
  useEffect(() => {
    void refreshLanguages();
  }, []);
  if (!packs?.length) return null;
  const translation = packs.filter((pack) => pack.kind === "translation");
  const dictionaries = packs.filter((pack) => pack.kind === "dictionary");
  return (
    <Group title="Languages">
      {translation.length > 0 && (
        <div className="border-b border-border py-4">
          <div className="text-[14px] font-medium">Translation</div>
          <div className="mt-0.5 text-[13px] text-muted">Downloaded once, then translation works offline.</div>
        </div>
      )}
      {translation.map((pack) => <LanguagePackRow key={pack.id} pack={pack} />)}
      {dictionaries.length > 0 && (
        <>
          <div className="border-b border-border py-4 text-[14px] font-medium">Dictionaries</div>
          {dictionaries.map((pack) => <LanguagePackRow key={pack.id} pack={pack} />)}
        </>
      )}
      <div className="py-4 text-[12px] text-subtle">
        Translation models by Mozilla (Firefox Translations), MPL 2.0.
        {dictionaries.length > 0 && " Dictionary data from Wiktionary, CC BY-SA 4.0."}
      </div>
    </Group>
  );
}

function LibrarySettings() {
  const v = useSettings((s) => s.values);
  const set = useSettings((s) => s.set);
  const documents = useLibrary((s) => s.documents);
  const [checking, setChecking] = useState(false);
  const pdfPending = documents.filter((d) => d.format === "pdf" && (!d.metadataReady || !d.textIndexed));
  return (
    <Group title="Library">
      {isMobile() ? (
        <Row label="Storage" description="Imported books are copied into BookShelf's own storage on this device. The originals are never modified.">
          <span className="text-[12px] text-subtle">Automatic</span>
        </Row>
      ) : (<>
      <Row label="Library folder" description={v["library.folder"] ?? "Not set — documents stay where you imported them from."}>
        <div className="flex gap-2">
          {v["library.folder"] && <Button size="sm" onClick={() => set("library.folder", null)}>Clear</Button>}
          <Button
            size="sm"
            onClick={async () => {
              const dir = await open({ directory: true, title: "Choose a library folder" });
              if (typeof dir === "string") set("library.folder", dir);
            }}
          >
            <FolderOpen /> Choose…
          </Button>
        </div>
      </Row>
      <Row label="Copy files into the library folder on import" description="Keeps a managed copy; originals are never modified or moved.">
        <Switch checked={v["library.copyOnImport"]} disabled={!v["library.folder"]} onChange={(x) => set("library.copyOnImport", x)} label="Copy on import" />
      </Row>
      </>)}
      <Row label="Index PDF text for search" description="Extracts text in the background after import so PDFs are fully searchable.">
        <Switch checked={v["library.extractText"]} onChange={(x) => set("library.extractText", x)} label="Index PDF text" />
      </Row>
      <OcrModelSettings />
      <div className="border-b border-border py-4">
        <div className="text-[14px] font-medium">Text recognition (OCR) languages</div>
        <div className="mt-0.5 mb-3 text-[13px] text-muted">For standard recognition, English is built in. Other languages download once from jsDelivr and then work offline.</div>
        <LanguagePicker />
      </div>
      <Row label="Duplicate handling" description="Files are identified by content. Re-importing a file you already have is skipped; if the original was moved, the document is relinked to the new location.">
        <span className="text-[12px] text-subtle">Automatic</span>
      </Row>
      <Row label="Find moved or deleted files" description="Checks every document's file is still where BookShelf expects it.">
        <Button
          size="sm"
          disabled={checking}
          onClick={async () => {
            setChecking(true);
            try {
              const missing = await api.checkMissingFiles();
              await refreshLibrary();
              toast[missing ? "warning" : "success"](missing ? `${missing} file${missing === 1 ? " is" : "s are"} missing` : "All files found", missing ? { description: "Use “Locate file…” on those documents to relink them." } : undefined);
            } finally {
              setChecking(false);
            }
          }}
        >
          {checking ? <Spinner className="size-3.5" /> : <RefreshCw />} Check now
        </Button>
      </Row>
      {pdfPending.length > 0 && (
        <Row label={`${pdfPending.length} PDF${pdfPending.length === 1 ? "" : "s"} not fully processed`} description="Metadata or search text is still missing.">
          <Button size="sm" onClick={() => enqueuePdfProcessing(pdfPending.map((d) => d.id))}><RefreshCw /> Process now</Button>
        </Row>
      )}
    </Group>
  );
}

function Data() {
  const tags = useLibrary((s) => s.tags);
  const info = useAsync(() => api.libraryInfo(), []);
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast.error("Something went wrong", { description: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <Group title="Backup">
        <Row label="Back up library" description="Saves your database (metadata, collections, tags, highlights, notes, bookmarks, progress, history) and covers into one .zip. Document files themselves are not included.">
          <Button
            size="sm"
            disabled={!!busy}
            onClick={() =>
              run("backup", async () => {
                const path = await save({ title: "Save backup", defaultPath: `BookShelf-backup-${new Date().toISOString().slice(0, 10)}.zip`, filters: [{ name: "Zip archive", extensions: ["zip"] }] });
                if (!path) return;
                const size = await api.createBackup(path);
                toast.success("Backup created", { description: `${path} (${formatBytes(size)})` });
              })
            }
          >
            {busy === "backup" ? <Spinner className="size-3.5" /> : <Archive />} Create backup…
          </Button>
        </Row>
        <Row label="Restore from backup" description="Replaces your current library data. A safety copy of the current database is kept next to it.">
          <Button
            size="sm"
            disabled={!!busy}
            onClick={() =>
              run("restore", async () => {
                const path = await open({ title: "Choose a BookShelf backup", filters: [{ name: "Zip archive", extensions: ["zip"] }] });
                if (typeof path !== "string") return;
                const ok = await ask("Restoring replaces all current library data with the backup. Continue?", { title: "Restore backup", kind: "warning", okLabel: "Restore" });
                if (!ok) return;
                await api.restoreBackup(path);
                toast.success("Backup restored");
                setTimeout(() => window.location.reload(), 600);
              })
            }
          >
            {busy === "restore" ? <Spinner className="size-3.5" /> : <Upload />} Restore…
          </Button>
        </Row>
      </Group>
      <Group title="Export">
        <Row label="Export all notes" description="One Markdown file with every note.">
          <Button size="sm" disabled={!!busy} onClick={() => run("notes", async () => {
            const notes = await api.listNotes();
            const path = await save({ title: "Export notes", defaultPath: "BookShelf-notes.md", filters: [{ name: "Markdown", extensions: ["md"] }] });
            if (!path) return;
            await api.writeExport(path, notesToMarkdown(notes, tags));
            toast.success(`Exported ${notes.length} notes`);
          })}>
            <Download /> Export…
          </Button>
        </Row>
        <Row label="Export all highlights" description="Markdown grouped by document, or JSON for other tools.">
          <div className="flex gap-2">
            <Button size="sm" disabled={!!busy} onClick={() => run("hl", async () => {
              const hl = await api.listHighlights();
              const path = await save({ title: "Export highlights", defaultPath: "BookShelf-highlights.md", filters: [{ name: "Markdown", extensions: ["md"] }] });
              if (!path) return;
              await api.writeExport(path, highlightsToMarkdown(hl));
              toast.success(`Exported ${hl.length} highlights`);
            })}><Download /> Markdown…</Button>
            <Button size="sm" disabled={!!busy} onClick={() => run("hljson", async () => {
              const hl = await api.listHighlights();
              const path = await save({ title: "Export highlights", defaultPath: "BookShelf-highlights.json", filters: [{ name: "JSON", extensions: ["json"] }] });
              if (!path) return;
              await api.writeExport(path, JSON.stringify(hl, null, 2));
              toast.success(`Exported ${hl.length} highlights`);
            })}>JSON…</Button>
          </div>
        </Row>
      </Group>
      <Group title="Maintenance">
        <Row label="Optimise database" description="Checks integrity, compacts the database, optimises search indexes and removes unused cover images.">
          <Button size="sm" disabled={!!busy} onClick={() => run("maint", async () => {
            const r = await api.runMaintenance();
            toast.success(r.integrity === "ok" ? "Database is healthy" : `Integrity check: ${r.integrity}`, { description: `${formatBytes(r.sizeBefore)} → ${formatBytes(r.sizeAfter)} · ${r.orphanCoversRemoved} unused covers removed${r.orphanFilesRemoved ? ` · ${r.orphanFilesRemoved} unused stored files removed` : ""}` });
            info.reload();
          })}>
            {busy === "maint" ? <Spinner className="size-3.5" /> : <Wrench />} Run now
          </Button>
        </Row>
        {info.data && (
          <div className="space-y-1 py-4 text-[12px] text-muted">
            <div>Data folder: <span className="selectable text-fg">{info.data.dataDir}</span></div>
            <div>Database: {formatBytes(info.data.databaseSize)} · Covers: {formatBytes(info.data.coversSize)} · Schema v{info.data.schemaVersion}</div>
          </div>
        )}
      </Group>
    </>
  );
}

const SHORTCUT_LABELS: Record<string, string> = {
  search: "Open search",
  import: "Import documents",
  toggleSidebar: "Toggle sidebar",
  toggleTheme: "Toggle light / dark",
  toggleEyeComfort: "Toggle eye comfort",
  readerLeftPanel: "Reader: contents panel",
  readerRightPanel: "Reader: highlights panel",
  readerFind: "Reader: find in document",
  readerBookmark: "Reader: bookmark page",
  readerFullscreen: "Reader: full screen",
  zoomIn: "Reader: zoom in",
  zoomOut: "Reader: zoom out",
};

function ShortcutRecorder({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [recording, setRecording] = useState(false);
  useEffect(() => {
    if (!recording) return;
    const on = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setRecording(false);
      if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
      const parts = [e.ctrlKey || e.metaKey ? "Ctrl" : "", e.altKey ? "Alt" : "", e.shiftKey ? "Shift" : ""].filter(Boolean);
      const key = e.key === " " ? "Space" : e.key.length === 1 ? e.key.toUpperCase() : e.key;
      onChange([...parts, key].join("+"));
      setRecording(false);
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, [recording, onChange]);
  return (
    <button onClick={() => setRecording(true)} className={cn("flex h-8 min-w-36 items-center justify-center gap-1 rounded-md border px-3 text-[12px]", recording ? "border-accent bg-accent-soft text-accent" : "border-border bg-surface-2 hover:border-border-strong")}>
      {recording ? "Press keys… (Esc to cancel)" : formatShortcut(value).split("+").map((k, i) => <Kbd key={i}>{k}</Kbd>)}
    </button>
  );
}

const PDF_SHORTCUTS = [
  { label: "PDF previous position", keys: ["Alt+←"] },
  { label: "PDF next position", keys: ["Alt+→"] },
  { label: "PDF next match", keys: ["Enter", "F3"] },
  { label: "PDF previous match", keys: ["Shift+Enter", "Shift+F3"] },
  { label: "PDF rotate clockwise", keys: ["Ctrl+R"] },
  { label: "PDF rotate counterclockwise", keys: ["Ctrl+Shift+R"] },
  { label: "PDF fit width / actual size", keys: ["Ctrl+0", "Ctrl+1"] },
  { label: "PDF presentation next page", keys: ["→", "↓", "Page Down", "Space"] },
  { label: "PDF presentation previous page", keys: ["←", "↑", "Page Up", "Shift+Space"] },
  { label: "Close PDF find or presentation", keys: ["Esc"] },
];

function Shortcuts() {
  const shortcuts = useSettings((s) => s.values.shortcuts);
  const set = useSettings((s) => s.set);
  return (
    <Group title="Keyboard shortcuts">
      {Object.keys(DEFAULT_SHORTCUTS).map((k) => (
        <Row key={k} label={SHORTCUT_LABELS[k] ?? k}>
          <ShortcutRecorder value={shortcuts[k] ?? DEFAULT_SHORTCUTS[k]} onChange={(v) => set("shortcuts", { ...shortcuts, [k]: v })} />
        </Row>
      ))}
      {PDF_SHORTCUTS.map(({ label, keys }) => (
        <Row key={label} label={label}>
          <div className="flex flex-wrap justify-end gap-1">{keys.map((key) => <Kbd key={key}>{formatShortcut(key)}</Kbd>)}</div>
        </Row>
      ))}
      <div className="flex items-center justify-between py-4 text-[13px] text-muted">
        <span>In the reader, ← → / Page Up / Page Down turn pages and Esc closes popups.</span>
        <Button size="sm" variant="ghost" onClick={() => set("shortcuts", DEFAULT_SHORTCUTS)}><RotateCcw /> Reset to defaults</Button>
      </div>
    </Group>
  );
}

function Updates() {
  const checkUpdates = useSettings((s) => s.values["app.checkUpdates"]);
  const set = useSettings((s) => s.set);
  const release = useUpdates((s) => s.available ? s.latest : null);
  const currentVersion = useUpdates((s) => s.currentVersion);
  const checkedAt = useUpdates((s) => s.checkedAt);
  const checking = useUpdates((s) => s.checking);
  const checkError = useUpdates((s) => s.checkError);
  const upToDate = useUpdates((s) => s.upToDate);
  const installation = useUpdates((s) => s.installation);
  const mobile = usesMobileUpdates();
  // Desktop always installs in-app; Android only for release-signed builds.
  const [selfUpdate, setSelfUpdate] = useState(!mobile);

  useEffect(() => {
    if (mobile) void canSelfUpdateOnAndroid().then(setSelfUpdate);
  }, [mobile]);

  useEffect(() => {
    void getCurrentVersion().catch((error) => console.warn("Could not get the BookShelf version", error));
  }, []);

  let status: string;
  switch (installation?.phase) {
    case "preparing": status = "Preparing update…"; break;
    case "downloading":
      status = installation.percentage === null ? "Downloading…" : `Downloading ${installation.percentage}%`;
      break;
    case "installing": status = "Installing update…"; break;
    case "restart": status = "Restart to finish"; break;
    case "restarting": status = "Restarting…"; break;
    default:
      if (checking) status = "Checking for updates…";
      else if (release) status = `Version ${release.version} is available`;
      else if (checkError) status = "Could not check for updates";
      else status = upToDate ? "Up to date" : "Update status unknown";
  }

  const lastChecked = checkedAt === null ? "" : `Last successful check ${new Date(checkedAt).toLocaleString()}`;
  const description = [release && checkError ? `Could not check for updates. ${checkError}` : checkError, lastChecked]
    .filter(Boolean).join(" · ") || undefined;

  return (
    <Group title="Updates">
      <Row label="Automatically check for updates">
        <Switch checked={checkUpdates} onChange={(value) => set("app.checkUpdates", value)} label="Automatically check for updates" />
      </Row>
      <Row label="Current version">
        <span className="text-[13px] text-muted">{currentVersion ?? "Unavailable"}</span>
      </Row>
      <Row label={status} description={description}>
        {installation?.phase === "restart" ? (
          <Button size="sm" onClick={() => void restartToFinishUpdate()}>Restart</Button>
        ) : (
          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
            {release && <Button size="sm" variant="ghost" onClick={() => void openReleasePage(release.url)}>What's new</Button>}
            {release && selfUpdate && <Button size="sm" disabled={checking || installation !== null} onClick={() => installUpdate(release)}>
              {installation ? <Spinner className="size-3.5" /> : <Download />} Install update
            </Button>}
            <Button size="sm" disabled={checking || installation !== null} onClick={() => void checkForUpdates({ manual: true })}>
              {checking ? <Spinner className="size-3.5" /> : <RefreshCw />} Check for updates
            </Button>
          </div>
        )}
      </Row>
    </Group>
  );
}

function Help() {
  return (
    <Group title="Help">
      <Row label="Show the tour again" description="A short walkthrough of the library.">
        <Button size="sm" onClick={replayLibraryTour}>Show the tour again</Button>
      </Row>
      <Row label="Show the reader tour again" description="Plays the next time you open a book.">
        <Button size="sm" onClick={() => { rearmReaderTour(); toast("The reader tour will play the next time you open a book."); }}>Show the reader tour again</Button>
      </Row>
    </Group>
  );
}

export function SettingsPage() {
  useBreadcrumbs([{ label: "Settings" }]);
  const [section, setSection] = useState<(typeof SECTIONS)[number]["id"]>("appearance");
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4 px-4 py-7 md:flex-row md:gap-10 md:px-8">
      <nav className="h-fit shrink-0 md:sticky md:top-7 md:w-48">
        <h1 className="mb-5 font-serif text-[28px] font-medium">Settings</h1>
        {/* Phones: the section list becomes a horizontally scrolling tab strip. */}
        <ul className="-m-1 flex gap-1 overflow-x-auto p-1 [scrollbar-width:none] md:block md:space-y-0.5 [&_button]:max-md:whitespace-nowrap">
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <button onClick={() => setSection(s.id)} className={cn("flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium", section === s.id ? "bg-surface text-fg shadow-sm ring-1 ring-border" : "text-muted hover:bg-bg-subtle hover:text-fg")}>
                <s.icon className={cn("size-4", section === s.id ? "text-accent" : "text-subtle")} /> {s.label}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-w-0 flex-1 md:pt-16">
        {section === "appearance" && (
          <>
            <Appearance />
            <Group title="Eye comfort">
              <div className="py-4">
                <EyeComfortControls />
              </div>
            </Group>
          </>
        )}
        {section === "reading" && <Reading />}
        {section === "library" && (
          <>
            <LibrarySettings />
            <LanguagesSettings />
          </>
        )}
        {section === "data" && <Data />}
        {section === "shortcuts" && <Shortcuts />}
        {section === "updates" && <Updates />}
        {section === "help" && <Help />}
      </div>
    </div>
  );
}
