import { useLocation } from "react-router-dom";
import { backupDue, saveBackup, backupFolderKey, checkWeeklyBackup } from "@/services/backup";
import { ask } from "@/components/ui/ConfirmDialog";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  Archive,
  BookOpen,
  Check,
  Database,
  FolderOpen,
  Keyboard,
  Library,
  Palette,
  RefreshCw,
  RotateCcw,
  Upload,
  Download,
  Wrench,
  CircleQuestionMark,
  Search,
} from "lucide-react";
import { toast } from "sonner";
import { reportAction } from "@/features/feedback/report";
import { api, errorMessage, isMobile, type LanguagePack } from "@/services/api";
import { isAndroidApp } from "@/services/androidSystem";
import {
  canSelfUpdateOnAndroid,
  checkForUpdates,
  getCurrentVersion,
  installUpdate,
  openReleasePage,
  restartToFinishUpdate,
  usesMobileUpdates,
} from "@/services/updates";
import { useBreadcrumbs, useAsync, formatShortcut, matchesShortcut } from "@/hooks";
import { useSettings, DEFAULT_SHORTCUTS, DARK_PALETTES, LIGHT_PALETTES, type Accent } from "@/stores/settings";
import { useUpdates } from "@/stores/updates";
import { EyeComfortControls } from "@/components/layout/EyeComfort";
import { refreshLibrary, useLibrary } from "@/stores/library";
import { enqueuePdfProcessing } from "@/services/pdfProcessing";
import { refreshOcrModelStatus, useOcr } from "@/services/ocr";
import { downloadLanguagePack, refreshLanguages, useLanguages } from "@/stores/languages";
import { readingTextStyle, useGlobalTypography, useReadingPalette } from "@/features/reading/engines/common";
import { READING_LINE_LENGTHS, READING_THEME_OPTIONS, READING_WIDTH_OPTIONS } from "@/features/reading/typography";
import { Button, Input, Kbd, SegmentedControl, Progress, Slider, Spinner, Switch } from "@/components/ui";
import { importHighlights } from "@/features/annotations/import";
import { highlightsToMarkdown, notesToMarkdown } from "@/features/annotations/export";
import { cn, formatBytes } from "@/utils";
import { Picker } from "@/components/ui/Picker";
import { rearmReaderTour, replayLibraryTour } from "@/features/tour/useTour";
import { openWhatsNew } from "@/features/whatsNew/WhatsNew";
import { openFeedback } from "@/features/feedback/store";
import { SETTINGS_SEARCH as S, matchesSetting, searchSetting, settingsSearchTerms, type SearchSetting } from "./search";

const SECTIONS = [
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "reading", label: "Reading", icon: BookOpen },
  { id: "library", label: "Library", icon: Library },
  { id: "data", label: "Data & backup", icon: Database },
  { id: "shortcuts", label: "Keyboard shortcuts", icon: Keyboard },
  { id: "updates", label: "Updates", icon: RefreshCw },
  { id: "help", label: "Help", icon: CircleQuestionMark },
] as const;

const SearchTerms = createContext<readonly string[]>([]);
const showWithResults = "hidden has-[[data-settings-result]]:block";

type SettingContent = {
  setting: SearchSetting;
  label?: string;
  description?: string;
  children: React.ReactNode;
};

function SettingResult({ setting, label, description, children, className }: SettingContent & { className?: string }) {
  const terms = useContext(SearchTerms);
  const matches = matchesSetting(setting, terms, [label, description]);
  return (
    <div
      hidden={!matches}
      data-settings-result={terms.length > 0 && matches ? setting.id : undefined}
      className={cn(className, !matches && "hidden")}
    >
      {children}
    </div>
  );
}

function Row({ setting, label = setting.label, description = setting.description, children }: SettingContent) {
  return (
    <SettingResult
      setting={setting}
      label={label}
      description={description}
      className="flex flex-col items-start gap-3 border-b border-border py-4 last:border-0 sm:flex-row sm:items-center sm:justify-between sm:gap-8"
    >
      <div className="min-w-0">
        <div className="text-[14px] font-medium">{label}</div>
        {description && <div className="mt-0.5 text-[13px] text-muted">{description}</div>}
      </div>
      {/* p-1/-m-1: 4px of room so focus outlines and rings aren't clipped by the scroller; 12px on phones for a switch's touch area. */}
      <div className="-m-1 max-w-full shrink-0 overflow-x-auto p-1 max-md:-m-3 max-md:max-w-[calc(100%+1.5rem)] max-md:p-3">{children}</div>
    </SettingResult>
  );
}

function SettingBlock({ setting, children }: SettingContent) {
  return (
    <SettingResult setting={setting} className="border-b border-border py-4 last:border-0">
      <div className="text-[14px] font-medium">{setting.label}</div>
      {setting.description && <div className="mt-0.5 text-[13px] text-muted">{setting.description}</div>}
      {children}
    </SettingResult>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  const searching = useContext(SearchTerms).length > 0;
  const Heading = searching ? "h3" : "h2";
  return (
    <section className={cn("mb-8", searching && showWithResults)}>
      {(!searching || !SECTIONS.some((section) => section.label === title)) && (
        <Heading className="mb-1 font-serif text-[19px] font-medium">{title}</Heading>
      )}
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
    <button
      type="button"
      onClick={onSelect}
      className={cn("group flex flex-col gap-1.5 rounded-lg text-start", selected ? "text-fg" : "text-muted hover:text-fg")}
      aria-pressed={selected}
    >
      <span
        className={cn(
          "relative block h-[4.25rem] w-[6.5rem] overflow-hidden rounded-lg border-2 transition motion-reduce:transition-none",
          selected ? "border-accent" : "border-border group-hover:border-border-strong",
        )}
        style={{ background: p.bg }}
      >
        <span className="absolute inset-y-0 start-0 w-6" style={{ background: p.surface, borderInlineEnd: `1px solid ${p.border}` }} />
        <span
          className="absolute start-8 end-2.5 top-2.5 h-9 rounded-md"
          style={{ background: p.surface, border: `1px solid ${p.border}` }}
        />
        <span className="absolute start-10 top-4 h-1.5 w-10 rounded-full" style={{ background: p.fg }} />
        <span className="absolute start-10 top-7 h-1 w-14 rounded-full opacity-50" style={{ background: p.fg }} />
        <span className="absolute bottom-2 start-8 h-2 w-8 rounded-full bg-accent" />
        {selected && (
          <span className="absolute end-1.5 bottom-1.5 grid size-4 place-items-center rounded-full bg-accent">
            <Check className="size-2.5 text-accent-fg" />
          </span>
        )}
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
      <Row setting={S.theme}>
        <SegmentedControl
          value={v["appearance.theme"]}
          onChange={(x) => set("appearance.theme", x)}
          options={[
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
            { value: "system", label: "System" },
          ]}
        />
      </Row>
      <Row setting={S.direction}>
        <Picker
          title={S.direction.label}
          className="w-40"
          value={v["appearance.direction"]}
          onChange={(direction) => set("appearance.direction", direction)}
          options={[
            { id: "auto", label: "Auto" },
            { id: "ltr", label: "Left to right" },
            { id: "rtl", label: "Right to left" },
          ]}
        />
      </Row>
      <SettingBlock setting={S.lightPalette}>
        <div className="mt-3 flex flex-wrap gap-4 max-md:gap-x-1.5">
          {LIGHT_PALETTES.map((p) => (
            <PaletteCard
              key={p.id}
              p={p}
              selected={v["appearance.lightPalette"] === p.id}
              onSelect={() => set("appearance.lightPalette", p.id)}
            />
          ))}
        </div>
      </SettingBlock>
      <SettingBlock setting={S.darkPalette}>
        <div className="mt-3 flex flex-wrap gap-4 max-md:gap-x-1.5">
          {DARK_PALETTES.map((p) => (
            <PaletteCard
              key={p.id}
              p={p}
              selected={v["appearance.darkPalette"] === p.id}
              onSelect={() => set("appearance.darkPalette", p.id)}
            />
          ))}
        </div>
      </SettingBlock>
      <Row setting={S.accent}>
        {/* Leave room for the focus outline even when the buttons wrap. */}
        <div className="flex flex-wrap gap-2 px-1.5 py-1">
          {ACCENTS.map((a) => {
            const selected = v["appearance.accent"] === a.id;
            return (
              <button
                key={a.id}
                type="button"
                title={a.label}
                aria-label={a.label}
                aria-pressed={selected}
                onClick={() => set("appearance.accent", a.id)}
                className="grid size-7 shrink-0 place-items-center rounded-full max-md:size-[44px] max-md:min-h-11 max-md:min-w-11"
              >
                <span
                  aria-hidden
                  className={cn(
                    "grid size-7 place-items-center rounded-full ring-offset-2 ring-offset-surface",
                    selected && "ring-2 ring-fg/40",
                  )}
                  style={{ background: a.color }}
                >
                  {selected && <Check className="size-3.5 text-white" />}
                </span>
              </button>
            );
          })}
        </div>
      </Row>
      <Row setting={S.density}>
        <SegmentedControl
          value={v["appearance.density"]}
          onChange={(x) => set("appearance.density", x)}
          options={[
            { value: "comfortable", label: "Comfortable" },
            { value: "compact", label: "Compact" },
          ]}
        />
      </Row>
      <Row setting={S.uiFont}>
        <SegmentedControl
          value={v["appearance.uiFont"]}
          onChange={(x) => set("appearance.uiFont", x)}
          options={[
            { value: "inter", label: "Inter" },
            { value: "system", label: "System" },
          ]}
        />
      </Row>
      <Row setting={S.textSize}>
        <Picker
          title={S.textSize.label}
          className="w-40"
          value={v["appearance.textSize"]}
          onChange={(size) => set("appearance.textSize", size)}
          options={[
            { id: "small", label: "Small" },
            { id: "default", label: "Default" },
            { id: "large", label: "Large" },
            { id: "larger", label: "Larger" },
          ]}
        />
      </Row>
      <Row setting={S.name}>
        <Input
          dir="auto"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => set("profile.name", name.trim())}
          placeholder="Optional"
          className="w-52"
        />
      </Row>
    </Group>
  );
}

function Reading() {
  const v = useSettings((s) => s.values);
  const set = useSettings((s) => s.set);
  const typography = useGlobalTypography();
  const palette = useReadingPalette(typography.theme);
  const searching = useContext(SearchTerms).length > 0;
  return (
    <>
      <Group title="Reader controls">
        <Row setting={S.pageTurn}>
          <SegmentedControl
            value={v["reading.pageTurn"]}
            onChange={(x) => set("reading.pageTurn", x)}
            options={[
              { value: "slide", label: "Slide" },
              { value: "fade", label: "Fade" },
              { value: "none", label: "None" },
            ]}
          />
        </Row>
        <Row setting={S.autoHideChrome}>
          <Switch
            checked={v["reading.autoHideChrome"]}
            onChange={(x) => set("reading.autoHideChrome", x)}
            label="Auto-hide reader controls"
          />
        </Row>
      </Group>
      {isAndroidApp() && (
        <Group title="Android">
          <Row setting={S.keepScreenOn}>
            <Switch checked={v["reading.keepScreenOn"]} onChange={(x) => set("reading.keepScreenOn", x)} label="Keep screen on" />
          </Row>
          <Row setting={S.volumeKeys}>
            <Switch checked={v["reading.volumeKeys"]} onChange={(x) => set("reading.volumeKeys", x)} label="Volume buttons turn pages" />
          </Row>
        </Group>
      )}
      <Group title="PDF">
        <Row setting={S.pdfZoom}>
          <Picker
            title={S.pdfZoom.label}
            className="w-40"
            value={v["reading.pdfZoom"]}
            onChange={(zoom) => set("reading.pdfZoom", zoom)}
            options={[
              { id: "fit-width", label: "Fit width" },
              { id: "fit-page", label: "Fit page" },
              ...[0.75, 1, 1.25, 1.5, 2].map((z) => ({ id: z, label: `${z * 100}%` })),
            ]}
          />
        </Row>
        <Row setting={S.pdfLayout}>
          <SegmentedControl
            value={v["reading.pdfLayout"]}
            onChange={(x) => set("reading.pdfLayout", x)}
            options={[
              { value: "continuous", label: "Continuous" },
              { value: "single", label: "Single page" },
            ]}
          />
        </Row>
        <Row setting={S.pdfDark}>
          <Switch checked={v["reading.pdfDarkInvert"]} onChange={(x) => set("reading.pdfDarkInvert", x)} label="Dark pages" />
        </Row>
        <Row setting={S.pdfSpread}>
          <Switch checked={v["reading.pdfSpread"]} onChange={(x) => set("reading.pdfSpread", x)} label="Two-page spread" />
        </Row>
        <Row setting={S.pdfCover}>
          <Switch checked={v["reading.pdfCoverPage"]} onChange={(x) => set("reading.pdfCoverPage", x)} label="Cover page on its own" />
        </Row>
        <Row setting={S.pdfRtl}>
          <Switch checked={v["reading.pdfRightToLeft"]} onChange={(x) => set("reading.pdfRightToLeft", x)} label="Right-to-left spreads" />
        </Row>
      </Group>
      <Group title="Typography">
        <Row setting={S.readingTheme}>
          <SegmentedControl
            value={v["reading.theme"]}
            onChange={(x) => set("reading.theme", x)}
            options={READING_THEME_OPTIONS}
            className="flex-wrap"
          />
        </Row>
        <Row setting={S.readingFont}>
          <Picker
            title={S.readingFont.label}
            className="w-48"
            value={v["reading.font"]}
            onChange={(font) => set("reading.font", font)}
            options={[
              { id: "literata", label: "Literata" },
              { id: "serif", label: "Source Serif" },
              { id: "sans", label: "Inter" },
              { id: "publisher", label: "Publisher default (EPUB)" },
            ]}
          />
        </Row>
        <Row setting={S.readingSize} description={`${v["reading.fontSize"]}%`}>
          <Slider
            steps
            value={v["reading.fontSize"]}
            min={70}
            max={200}
            step={5}
            onChange={(x) => set("reading.fontSize", x)}
            className="w-64 max-w-full"
            label="Font size"
          />
        </Row>
        <Row setting={S.lineSpacing} description={v["reading.lineHeight"].toFixed(2)}>
          <Slider
            steps
            value={v["reading.lineHeight"]}
            min={1.2}
            max={2.4}
            step={0.05}
            onChange={(x) => set("reading.lineHeight", x)}
            className="w-64 max-w-full"
            label="Line spacing"
          />
        </Row>
        <Row setting={S.lineLength} description={`Up to ${READING_LINE_LENGTHS[typography.width]} characters`}>
          <SegmentedControl value={v["reading.width"]} onChange={(x) => set("reading.width", x)} options={READING_WIDTH_OPTIONS} />
        </Row>
        <Row setting={S.alignment}>
          <SegmentedControl
            value={v["reading.align"]}
            onChange={(x) => set("reading.align", x)}
            options={[
              { value: "left", label: "Left" },
              { value: "justify", label: "Justified" },
            ]}
          />
        </Row>
        <Row setting={S.epubLayout}>
          <SegmentedControl
            value={v["reading.epubFlow"]}
            onChange={(x) => set("reading.epubFlow", x)}
            options={[
              { value: "paginated", label: "Paginated" },
              { value: "scrolled", label: "Continuous scroll" },
            ]}
          />
        </Row>
        <div hidden={searching} className="py-4">
          <h3 className="mb-3 text-[13px] font-medium">Reading preview</h3>
          <div className="rounded-xl border border-border px-4 py-5" style={{ background: palette.bg, color: palette.fg }}>
            <div dir="ltr" className="prose-reader reader-prose mx-auto" data-align={typography.align} style={readingTextStyle(typography)}>
              <p>
                Some books are best read slowly. A few quiet pages can make a familiar place feel different, or leave you with a question to
                carry into the next chapter.
              </p>
            </div>
          </div>
        </div>
      </Group>
    </>
  );
}

function OcrModelSettings() {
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
      <SettingResult setting={S.ocrModels} description={installed.map((pack) => pack.id).join(" ")} className="border-b border-border py-4">
        <div className="text-[14px] font-medium">{S.ocrModels.label}</div>
        {installed.length ? (
          <ul className="mt-2 space-y-2">
            {installed.map(({ id, sizeBytes, bundled }) => (
              <li key={id} className="flex items-center justify-between gap-3 text-[13px]">
                <span>
                  <span className="capitalize">{id}</span>{" "}
                  <span className="text-muted">
                    · <bdi dir="ltr">{formatBytes(sizeBytes)}</bdi>
                  </span>
                </span>
                {bundled ? (
                  <span className="shrink-0 text-[12px] text-muted">Built in</span>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={deleting || downloading}
                    aria-label={`Delete ${id} model pack`}
                    onClick={() => remove(id)}
                  >
                    Delete
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <div className="mt-0.5 text-[13px] text-muted">{S.ocrModels.description}</div>
        )}
      </SettingResult>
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
    if (
      !(await ask(`Delete the ${pack.label} language pack? You can download it again later.`, {
        title: "Delete language pack",
        danger: true,
        okLabel: "Delete",
      }))
    )
      return;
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
    <Row
      setting={searchSetting(
        "library",
        pack.id,
        pack.label,
        `language pack download offline ${pack.kind === "translation" ? "translate translation" : "define dictionary dictionaries"}`,
      )}
      description={formatBytes(pack.sizeBytes)}
    >
      {download ? (
        <div className="flex w-full min-w-0 items-center gap-3 sm:w-48">
          <Progress value={fraction} className="flex-1" />
          <span className="w-9 text-end text-[12px] tabular-nums text-muted">
            <bdi dir="ltr">{Math.round(fraction * 100)}%</bdi>
          </span>
        </div>
      ) : pack.installed ? (
        <Button size="sm" variant="ghost" disabled={deleting || busy} aria-label={`Delete ${pack.label} language pack`} onClick={remove}>
          Delete
        </Button>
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
  const searching = useContext(SearchTerms).length > 0;
  useEffect(() => {
    void refreshLanguages();
  }, []);
  if (!packs?.length) return null;
  const translation = packs.filter((pack) => pack.kind === "translation");
  const dictionaries = packs.filter((pack) => pack.kind === "dictionary");
  return (
    <Group title="Languages">
      {translation.length > 0 && (
        <div className={searching ? showWithResults : "motion-safe:animate-fade-in"}>
          <div className="border-b border-border py-4">
            <div className="text-[14px] font-medium">Translation</div>
            <div className="mt-0.5 text-[13px] text-muted">Downloaded once, then translation works offline.</div>
          </div>
          {translation.map((pack) => (
            <LanguagePackRow key={pack.id} pack={pack} />
          ))}
        </div>
      )}
      {dictionaries.length > 0 && (
        <div className={searching ? showWithResults : undefined}>
          <div className="border-b border-border py-4 text-[14px] font-medium">Dictionaries</div>
          {dictionaries.map((pack) => (
            <LanguagePackRow key={pack.id} pack={pack} />
          ))}
        </div>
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
        <Row setting={S.storage}>
          <span className="text-[12px] text-subtle">Automatic</span>
        </Row>
      ) : (
        <>
          <Row setting={S.libraryFolder} description={v["library.folder"] ?? undefined}>
            <div className="flex gap-2">
              {v["library.folder"] && (
                <Button size="sm" onClick={() => set("library.folder", null)}>
                  Clear
                </Button>
              )}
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
          <Row setting={S.copyOnImport}>
            <Switch
              checked={v["library.copyOnImport"]}
              disabled={!v["library.folder"]}
              onChange={(x) => set("library.copyOnImport", x)}
              label="Copy on import"
            />
          </Row>
        </>
      )}
      <Row setting={S.indexPdf}>
        <Switch checked={v["library.extractText"]} onChange={(x) => set("library.extractText", x)} label="Index PDF text" />
      </Row>
      <OcrModelSettings />
      <Row setting={S.duplicates}>
        <span className="text-[12px] text-subtle">Automatic</span>
      </Row>
      <Row setting={S.missingFiles}>
        <Button
          size="sm"
          disabled={checking}
          onClick={async () => {
            setChecking(true);
            try {
              const missing = await api.checkMissingFiles();
              await refreshLibrary();
              toast[missing ? "warning" : "success"](
                missing ? `${missing} file${missing === 1 ? " is" : "s are"} missing` : "All files found",
                missing ? { description: "Use “Locate file…” on those documents to relink them." } : undefined,
              );
            } finally {
              setChecking(false);
            }
          }}
        >
          {checking ? <Spinner className="size-3.5" /> : <RefreshCw />} Check now
        </Button>
      </Row>
      {pdfPending.length > 0 && (
        <Row setting={S.pendingPdf} label={`${pdfPending.length} PDF${pdfPending.length === 1 ? "" : "s"} not fully processed`}>
          <Button size="sm" onClick={() => enqueuePdfProcessing(pdfPending.map((d) => d.id))}>
            <RefreshCw /> Process now
          </Button>
        </Row>
      )}
    </Group>
  );
}

function restoreCounts({ books, highlights, notes }: { books: number; highlights: number; notes: number }) {
  return `${books} book${books === 1 ? "" : "s"}, ${highlights} highlight${highlights === 1 ? "" : "s"} and ${notes} note${notes === 1 ? "" : "s"}`;
}

function Data() {
  const [backupFolder, setBackupFolder] = useState(() => localStorage.getItem(backupFolderKey));
  const lastBackup = useSettings((s) => s.values.lastBackupAt);
  const books = useLibrary((s) => s.documents);
  const due = backupDue(books, lastBackup);
  const tags = useLibrary((s) => s.tags);
  const info = useAsync(() => api.libraryInfo(), []);
  const [busy, setBusy] = useState<string | null>(null);
  const highlightFile = useRef<HTMLInputElement>(null);
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast.error("Something went wrong", {
        description: errorMessage(e),
        action: reportAction(
          (
            {
              backup: "Could not create backup",
              restore: "Could not restore backup",
              notes: "Could not export notes",
              hl: "Could not export highlights as Markdown",
              hljson: "Could not export highlights as JSON",
              maint: "Could not run database maintenance",
            } as Partial<Record<string, string>>
          )[key] ?? "Something went wrong in Data & backup",
          e,
        ),
      });
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <Group title="Backup">
        <div className="space-y-1 p-4 text-sm">
          <p className="font-medium">
            {due && "Backup recommended. "}
            {lastBackup
              ? "Last recorded backup — " + new Date(lastBackup).toLocaleString()
              : "No backup recorded. Create one and keep it on another device."}
          </p>
          <p className="text-muted">
            Losing this device or uninstalling the app can erase your library, reading progress and highlights. Android does not back them
            up automatically. The ZIP contains library data and covers. Keep a separate copy of your original books.
          </p>
        </div>
        <Row setting={S.backup}>
          <Button
            size="sm"
            disabled={!!busy}
            onClick={() =>
              run("backup", async () => {
                const path = await save({
                  title: "Save backup",
                  defaultPath: `BookShelf-backup-${new Date().toISOString().slice(0, 10)}.zip`,
                  filters: [{ name: "Zip archive", extensions: ["zip"] }],
                });
                if (!path) return;
                const size = await saveBackup(path);
                toast.success("Backup created", {
                  description: (
                    <bdi dir="ltr">
                      {path} ({formatBytes(size)})
                    </bdi>
                  ),
                });
              })
            }
          >
            {busy === "backup" ? <Spinner className="size-3.5" /> : <Archive />} Create backup…
          </Button>
        </Row>
        {!isMobile() && (
          <div className="space-y-2 p-4 text-sm">
            <p className="font-medium">Weekly desktop backups</p>
            <p className="break-all text-muted">
              {backupFolder ?? "Off"} · BookShelf checks at startup and hourly while open. Each ZIP is kept until you remove it. Choose a
              private folder.
            </p>
            <Button
              size="sm"
              disabled={!!busy}
              onClick={() =>
                run("backup", async () => {
                  if (backupFolder) {
                    localStorage.removeItem(backupFolderKey);
                    setBackupFolder(null);
                    return;
                  }
                  const folder = await open({ directory: true, title: "Choose a private folder for weekly backups" });
                  if (typeof folder !== "string") return;
                  localStorage.setItem(backupFolderKey, folder);
                  setBackupFolder(folder);
                  await checkWeeklyBackup();
                })
              }
            >
              {backupFolder ? "Turn off weekly backups" : "Choose backup folder…"}
            </Button>
          </div>
        )}
        <Row setting={S.restore}>
          <Button
            size="sm"
            disabled={!!busy}
            onClick={() =>
              run("restore", async () => {
                const path = await open({ title: "Choose a BookShelf backup", filters: [{ name: "Zip archive", extensions: ["zip"] }] });
                if (typeof path !== "string") return;
                const preview = await api.restoreBackup(path, true);
                const ok = await ask(
                  `Replace your current library (${preview.current} book${preview.current === 1 ? "" : "s"}) with ${restoreCounts(preview)}? Your current database will be saved as library.before-restore.db. Original book files are separate.`,
                  { title: "Restore backup", danger: true, okLabel: "Restore" },
                );
                if (!ok) return;
                const result = await api.restoreBackup(path, false, preview.databaseHash);
                const missing = result.failedCovers;
                const relink = result.needsRelink
                  ? ` ${result.needsRelink === 1 ? "One file path now belongs to a different book." : `${result.needsRelink} file paths now belong to different books.`} Reimport the original files to reconnect them to your library.`
                  : "";
                await ask(
                  `Restored ${restoreCounts(result)}. Previous database saved as library.before-restore.db.${relink}${missing.length ? " Covers that could not be restored include " + missing.join(", ") + "." : ""}`,
                  {
                    title: relink
                      ? "Library restored with missing books"
                      : missing.length
                        ? "Library restored with missing covers"
                        : "Backup restored",
                    okLabel: "Reload",
                    cancelLabel: "Close",
                  },
                );
                window.location.reload();
              })
            }
          >
            {busy === "restore" ? <Spinner className="size-3.5" /> : <Upload />} Restore…
          </Button>
        </Row>
      </Group>
      <Group title="Import highlights">
        <div className="p-4">
          <p className="text-[13px]">Choose a BookShelf JSON export. Older files need the original library IDs.</p>
          <input
            ref={highlightFile}
            type="file"
            accept=".json,application/json"
            aria-label="BookShelf JSON export"
            disabled={!!busy}
            tabIndex={-1}
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              void run("importHighlights", async () => {
                const r = await importHighlights(await file.text(), books);
                await useLibrary.getState().loadAll();
                await ask(`${r.merged} added, ${r.duplicates} duplicates, ${r.skipped.length} skipped. ${r.skipped.join(" · ")}`, {
                  title: "Highlight import",
                  okLabel: "Done",
                });
              });
            }}
          />
          <Button variant="secondary" className="mt-2" disabled={!!busy} onClick={() => highlightFile.current?.click()}>
            <Upload /> Choose file…
          </Button>
        </div>
      </Group>
      <Group title="Export">
        <Row setting={S.exportNotes}>
          <Button
            size="sm"
            disabled={!!busy}
            onClick={() =>
              run("notes", async () => {
                const notes = await api.listNotes();
                const path = await save({
                  title: "Export notes",
                  defaultPath: "BookShelf-notes.md",
                  filters: [{ name: "Markdown", extensions: ["md"] }],
                });
                if (!path) return;
                await api.writeExport(path, notesToMarkdown(notes, tags));
                toast.success(`Exported ${notes.length} notes`);
              })
            }
          >
            <Download /> Export…
          </Button>
        </Row>
        <Row setting={S.exportHighlights}>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={!!busy}
              onClick={() =>
                run("hl", async () => {
                  const hl = await api.listHighlights();
                  const path = await save({
                    title: "Export highlights",
                    defaultPath: "BookShelf-highlights.md",
                    filters: [{ name: "Markdown", extensions: ["md"] }],
                  });
                  if (!path) return;
                  await api.writeExport(path, highlightsToMarkdown(hl));
                  toast.success(`Exported ${hl.length} highlights`);
                })
              }
            >
              <Download /> Markdown…
            </Button>
            <Button
              size="sm"
              disabled={!!busy}
              onClick={() =>
                run("hljson", async () => {
                  const hl = await api.listHighlights();
                  const path = await save({
                    title: "Export highlights",
                    defaultPath: "BookShelf-highlights.json",
                    filters: [{ name: "JSON", extensions: ["json"] }],
                  });
                  if (!path) return;
                  const portable = hl.map((h) => ({ ...h, contentHash: useLibrary.getState().byId[h.documentId]?.contentHash }));
                  await api.writeExport(path, JSON.stringify(portable, null, 2));
                  toast.success(`Exported ${hl.length} highlights`);
                })
              }
            >
              JSON…
            </Button>
          </div>
        </Row>
      </Group>
      <Group title="Maintenance">
        <Row setting={S.maintenance}>
          <Button
            size="sm"
            disabled={!!busy}
            onClick={() =>
              run("maint", async () => {
                const r = await api.runMaintenance();
                toast.success(r.integrity === "ok" ? "Database is healthy" : `Integrity check: ${r.integrity}`, {
                  description: (
                    <>
                      <bdi dir="ltr">{formatBytes(r.sizeBefore)}</bdi> <span className="inline-block rtl:-scale-x-100">→</span>{" "}
                      <bdi dir="ltr">{formatBytes(r.sizeAfter)}</bdi> · {r.orphanCoversRemoved} unused covers removed
                      {r.orphanFilesRemoved ? ` · ${r.orphanFilesRemoved} unused stored files removed` : ""}
                    </>
                  ),
                });
                info.reload();
              })
            }
          >
            {busy === "maint" ? <Spinner className="size-3.5" /> : <Wrench />} Run now
          </Button>
        </Row>
        {info.data && (
          <SettingResult setting={S.dataFolder} description={info.data.dataDir} className="space-y-1 py-4 text-[12px] text-muted">
            <div>
              Data folder:{" "}
              <bdi dir="ltr" className="selectable text-fg">
                {info.data.dataDir}
              </bdi>
            </div>
            <div>
              Database: <bdi dir="ltr">{formatBytes(info.data.databaseSize)}</bdi> · Covers:{" "}
              <bdi dir="ltr">{formatBytes(info.data.coversSize)}</bdi> · Schema <bdi dir="ltr">v{info.data.schemaVersion}</bdi>
            </div>
          </SettingResult>
        )}
      </Group>
    </>
  );
}

const SHORTCUT_SETTINGS: Record<string, SearchSetting> = {
  search: searchSetting("shortcuts", "search", "Open search", "global find command palette"),
  import: searchSetting("shortcuts", "import", "Import documents", "add books files"),
  toggleSidebar: searchSetting("shortcuts", "toggle-sidebar", "Toggle sidebar", "show hide navigation"),
  toggleTheme: searchSetting("shortcuts", "toggle-theme", "Toggle light / dark", "theme appearance night"),
  toggleEyeComfort: searchSetting("shortcuts", "toggle-eye-comfort", "Toggle eye comfort", "warmth dim blue light"),
  readerLeftPanel: searchSetting("shortcuts", "reader-contents", "Reader: contents panel", "outline chapters bookmarks"),
  readerRightPanel: searchSetting("shortcuts", "reader-highlights", "Reader: highlights panel", "annotations notes info"),
  readerFind: searchSetting("shortcuts", "reader-find", "Reader: find in document", "search book text"),
  readerBookmark: searchSetting("shortcuts", "reader-bookmark", "Reader: bookmark page", "save place marker"),
  readerFullscreen: searchSetting("shortcuts", "reader-fullscreen", "Reader: full screen", "fullscreen immersive presentation"),
  zoomIn: searchSetting("shortcuts", "zoom-in", "Reader: zoom in", "pdf magnify larger"),
  zoomOut: searchSetting("shortcuts", "zoom-out", "Reader: zoom out", "pdf shrink smaller"),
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
    <button
      dir="ltr"
      onClick={() => setRecording(true)}
      className={cn(
        "flex h-8 min-w-36 items-center justify-center gap-1 rounded-md border px-3 text-[12px]",
        recording ? "border-accent bg-accent-soft text-accent" : "border-border bg-surface-2 hover:border-border-strong",
      )}
    >
      {recording
        ? "Press keys… (Esc to cancel)"
        : formatShortcut(value)
            .split("+")
            .map((k, i) => <Kbd key={i}>{k}</Kbd>)}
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
      {Object.keys(DEFAULT_SHORTCUTS).map((k) => {
        const binding = shortcuts[k] ?? DEFAULT_SHORTCUTS[k];
        const setting = SHORTCUT_SETTINGS[k] ?? searchSetting("shortcuts", k, k, "");
        return (
          <Row key={k} setting={{ ...setting, keywords: `${setting.keywords} keyboard shortcuts ${binding}` }}>
            <ShortcutRecorder value={binding} onChange={(v) => set("shortcuts", { ...shortcuts, [k]: v })} />
          </Row>
        );
      })}
      {PDF_SHORTCUTS.map(({ label, keys }) => (
        <Row key={label} setting={searchSetting("shortcuts", label, label, `keyboard shortcuts ${keys.join(" ")}`)}>
          <div className="flex flex-wrap justify-end gap-1">
            {keys.map((key) => (
              <Kbd key={key}>{formatShortcut(key)}</Kbd>
            ))}
          </div>
        </Row>
      ))}
      <SettingResult setting={S.resetShortcuts} className="flex items-center justify-between py-4 text-[13px] text-muted">
        <span>{S.resetShortcuts.description}</span>
        <Button size="sm" variant="ghost" onClick={() => set("shortcuts", DEFAULT_SHORTCUTS)}>
          <RotateCcw /> Reset to defaults
        </Button>
      </SettingResult>
    </Group>
  );
}

function Updates() {
  const checkUpdates = useSettings((s) => s.values["app.checkUpdates"]);
  const set = useSettings((s) => s.set);
  const release = useUpdates((s) => (s.available ? s.latest : null));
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
    case "preparing":
      status = "Preparing update…";
      break;
    case "downloading":
      status = installation.percentage === null ? "Downloading…" : `Downloading ${installation.percentage}%`;
      break;
    case "installing":
      status = "Installing update…";
      break;
    case "restart":
      status = "Restart to finish";
      break;
    case "restarting":
      status = "Restarting…";
      break;
    default:
      if (checking) status = "Checking for updates…";
      else if (release) status = `Version ${release.version} is available`;
      else if (checkError) status = "Could not check for updates";
      else status = upToDate ? "Up to date" : "Update status unknown";
  }

  const lastChecked = checkedAt === null ? "" : `Last successful check ${new Date(checkedAt).toLocaleString()}`;
  const description =
    [release && checkError ? `Could not check for updates. ${checkError}` : checkError, lastChecked].filter(Boolean).join(" · ") ||
    undefined;

  return (
    <Group title="Updates">
      <Row setting={S.autoUpdate}>
        <Switch checked={checkUpdates} onChange={(value) => set("app.checkUpdates", value)} label="Automatically check for updates" />
      </Row>
      <Row setting={S.version}>
        <div className="flex items-center gap-2">
          <span className="text-[13px] text-muted">{currentVersion ?? "Unavailable"}</span>
          <Button size="sm" variant="ghost" className="max-md:min-h-11" onClick={() => void openWhatsNew()}>
            See what's new
          </Button>
        </div>
      </Row>
      <Row setting={S.checkUpdates} label={status} description={description}>
        {installation?.phase === "restart" ? (
          <Button size="sm" onClick={() => void restartToFinishUpdate()}>
            Restart
          </Button>
        ) : (
          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
            {release && (
              <Button size="sm" variant="ghost" onClick={() => void openReleasePage(release.url)}>
                What's new
              </Button>
            )}
            {release && selfUpdate && (
              <Button size="sm" disabled={checking || installation !== null} onClick={() => installUpdate(release)}>
                {installation ? <Spinner className="size-3.5" /> : <Download />} Install update
              </Button>
            )}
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
      <Row setting={S.libraryTour}>
        <Button size="sm" onClick={replayLibraryTour}>
          Show the tour again
        </Button>
      </Row>
      <Row setting={S.readerTour}>
        <Button
          size="sm"
          onClick={() => {
            rearmReaderTour();
            toast("The reader tour will play the next time you open a book.");
          }}
        >
          Show the reader tour again
        </Button>
      </Row>
      <div className="p-4 text-sm">
        <p className="mb-2 text-muted">Diagnostics include recent errors and may contain file names or paths. Review before sharing.</p>
        <Button
          size="sm"
          onClick={async () => {
            try {
              const path = await save({ defaultPath: "BookShelf-diagnostics.zip", filters: [{ name: "ZIP", extensions: ["zip"] }] });
              if (path) {
                await api.saveDiagnostics(path);
                toast.success("Diagnostics saved");
              }
            } catch (e) {
              toast.error(errorMessage(e));
            }
          }}
        >
          Save diagnostic file
        </Button>
      </div>
      <Row setting={S.feedback}>
        <Button size="sm" onClick={() => openFeedback()}>
          Send feedback
        </Button>
      </Row>
    </Group>
  );
}

function AppearanceSection() {
  return (
    <>
      <Appearance />
      <Group title="Eye comfort">
        <SettingResult setting={S.eyeComfort} className="py-4">
          <EyeComfortControls />
        </SettingResult>
      </Group>
    </>
  );
}

function LibrarySection() {
  return (
    <>
      <LibrarySettings />
      <LanguagesSettings />
    </>
  );
}

const SECTION_CONTENT = {
  appearance: AppearanceSection,
  reading: Reading,
  library: LibrarySection,
  data: Data,
  shortcuts: Shortcuts,
  updates: Updates,
  help: Help,
};

const APP_SHORTCUTS = ["search", "import", "toggleSidebar", "toggleTheme", "toggleEyeComfort"];

export function SettingsPage() {
  useBreadcrumbs([{ label: "Settings" }]);
  const location = useLocation();
  const [section, setSection] = useState<(typeof SECTIONS)[number]["id"]>(location.state?.section === "data" ? "data" : "appearance");
  const [query, setQuery] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const shortcuts = useSettings((s) => s.values.shortcuts);
  const terms = settingsSearchTerms(query);
  const searching = terms.length > 0;

  function clearSearch() {
    setQuery("");
    searchInput.current?.focus();
  }

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !matchesShortcut(event, "Ctrl+F")) return;
      if (APP_SHORTCUTS.some((action) => matchesShortcut(event, shortcuts[action] ?? DEFAULT_SHORTCUTS[action]))) return;
      if (document.querySelector('[role="dialog"][data-state="open"]')) return;
      event.preventDefault();
      searchInput.current?.focus();
    };
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, [shortcuts]);

  return (
    <div
      className="mx-auto max-w-5xl px-4 py-7 md:px-8"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || !query) return;
        event.preventDefault();
        clearSearch();
      }}
    >
      <h1 className="mb-5 font-serif text-[28px] font-medium">Settings</h1>
      <div role="search" aria-label="Settings" className="relative mb-4 md:max-w-sm">
        <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
        <Input
          ref={searchInput}
          type="search"
          aria-label="Search settings"
          placeholder="Search settings"
          className="w-full ps-9 max-md:min-h-11 max-md:min-h-[max(44px,2.75rem)]"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-4 md:flex-row md:gap-10">
        {!searching && (
          <nav aria-label="Settings sections" className="h-fit shrink-0 md:sticky md:top-7 md:w-48">
            <Picker sectionNav title="Settings section" value={section} options={SECTIONS} onChange={setSection} />
            <ul className="-m-1 hidden p-1 md:block md:space-y-0.5">
              {SECTIONS.map((s) => (
                <li key={s.id}>
                  <button
                    onClick={() => setSection(s.id)}
                    aria-current={section === s.id ? "true" : undefined}
                    className={cn(
                      "flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium",
                      section === s.id ? "bg-surface text-fg shadow-sm ring-1 ring-border" : "text-muted hover:bg-bg-subtle hover:text-fg",
                    )}
                  >
                    <s.icon className={cn("size-4", section === s.id ? "text-accent" : "text-subtle")} /> {s.label}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <SearchTerms.Provider value={terms}>
          <div className="min-w-0 flex-1 [&:has([data-settings-result])>[data-empty-search]]:hidden">
            {SECTIONS.filter((s) => searching || s.id === section).map(({ id, label }) => {
              const Content = SECTION_CONTENT[id];
              return (
                <div key={id} className={searching ? showWithResults : undefined}>
                  {searching && <h2 className="mb-2 font-serif text-[19px] font-medium">{label}</h2>}
                  <Content />
                </div>
              );
            })}
            {searching && (
              <div data-empty-search className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface p-4">
                <p role="status" className="min-w-0 break-words text-sm text-muted">
                  No settings match "{query.trim()}"
                </p>
                <Button size="sm" className="max-md:min-h-11 max-md:min-h-[max(44px,2.75rem)]" onClick={clearSearch}>
                  Clear search
                </Button>
              </div>
            )}
          </div>
        </SearchTerms.Provider>
      </div>
    </div>
  );
}
