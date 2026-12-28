import { BookOpen, Upload } from "lucide-react";
import { Button, Progress, Spinner } from "@/components/ui";
import { pickAndImportFiles, SUPPORTED_FORMATS_TEXT } from "@/features/documents/importer";
import { isMobile } from "@/services/api";
import { useLibrary } from "@/stores/library";
import { useUI } from "@/stores/ui";

export function FirstBookCard({ welcome = false }: { welcome?: boolean }) {
  const task = useUI((s) => Object.values(s.tasks).find((t) => t.kind === "import" && t.status === "running"));
  const failed = useLibrary((s) => s.loadFailed);
  const reload = useLibrary((s) => s.loadAll);

  return (
    <section className="mx-auto max-w-2xl rounded-xl border border-border bg-surface px-5 py-8 text-center shadow-sm md:p-10">
      {task || failed ? (
        <div className="mx-auto grid size-14 place-items-center rounded-xl bg-accent-soft text-accent" aria-hidden>
          {task ? <Spinner /> : <BookOpen className="size-6" />}
        </div>
      ) : (
        <svg viewBox="0 0 240 116" aria-hidden="true" className="mx-auto w-52 max-w-full motion-safe:animate-slide-up">
          <path d="M39 100V85a81 81 0 0 1 162 0v15" fill="var(--accent-soft)" />
          <circle cx="159" cy="36" r="17" fill="#e7ad62" />
          <ellipse cx="117" cy="101" rx="98" ry="5" fill="var(--fg)" opacity=".09" />
          <g strokeLinecap="round" strokeLinejoin="round">
            <path d="M40 98h161" stroke="var(--fg-muted)" strokeWidth="2" />
            <rect x="69" y="30" width="20" height="67" rx="3" fill="#38615d" />
            <rect x="90" y="19" width="24" height="78" rx="3" fill="var(--accent)" />
            <rect x="115" y="41" width="16" height="56" rx="2" fill="#dea15e" />
            <path d="M74 39h10m-10 45h10m-10 4h10m12-59h12m-12 4h12m-12 52h12m12-35h6" stroke="#fff2d5" strokeWidth="2" />
            <path d="M102 44l4 7-4 7-4-7z" fill="#fff2d5" />
            <g transform="rotate(-18 169 95)">
              <rect x="151" y="38" width="19" height="59" rx="2" fill="#525475" />
              <path d="M155 48h11m-11 35h11m-11 4h11" stroke="#fff2d5" strokeWidth="2" />
            </g>
            <path d="M54 96Q52 77 43 65m11 23q3-14 9-18" stroke="#52816c" fill="none" strokeWidth="2" />
            <path d="M51 80Q35 77 35 60q16 5 16 20M56 83q-3-17 10-20-1 16-10 20" fill="#52816c" />
          </g>
        </svg>
      )}
      <div role="status" aria-atomic="true">
        {task && (
          <div className="mx-auto mt-5 max-w-sm motion-safe:animate-fade-in">
            <h2 className="font-serif text-[19px] font-medium">{task.label}</h2>
            {task.detail && (
              <p className="mt-2 break-words text-sm text-muted">
                <bdi dir="auto">{task.detail}</bdi>
              </p>
            )}
            {task.progress !== null && <Progress className="mt-4" value={task.progress} />}
          </div>
        )}
      </div>
      {!task &&
        (failed ? (
          <>
            <h2 role="alert" className="mt-5 font-serif text-[19px] font-medium">
              Could not load your library
            </h2>
            <Button className="mt-4" onClick={() => void reload()}>
              Try again
            </Button>
          </>
        ) : (
          <>
            <h2 className="mt-5 font-serif text-[19px] font-medium">Add your first book</h2>
            {welcome && <p className="mt-2 text-sm">Keep your books, reading progress and highlights together.</p>}
            <p className="mx-auto mt-2 max-w-sm text-sm text-muted">{SUPPORTED_FORMATS_TEXT}</p>
            <Button
              data-tour="add"
              variant="primary"
              size="lg"
              className="mt-6 rounded-full px-7 md:hidden"
              onClick={() => void pickAndImportFiles()}
            >
              <Upload /> Add books
            </Button>
            <p className="mt-4 text-[13px] text-muted">
              {isMobile() ? "Or choose Open with → BookShelf in your Files app." : "You can also drop files or folders here."}
            </p>
          </>
        ))}
    </section>
  );
}
