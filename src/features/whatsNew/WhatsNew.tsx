import { useEffect } from "react";
import { Heart } from "lucide-react";
import { create } from "zustand";
import { Button, Dialog, DialogContent, DialogFooter } from "@/components/ui";
import { getCurrentVersion, openReleasePage } from "@/services/updates";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";
import { useTour } from "@/features/tour/useTour";
import { notesToShow, notesUpTo, type ReleaseNotes } from "./releaseNotes";

const RELEASE_URL = "https://github.com/Moazislam/Bookshelf/releases/tag/v";

const useWhatsNew = create<{ notes: ReleaseNotes[] | null }>(() => ({ notes: null }));

/** Open the window by hand, from Settings > Updates. */
export async function openWhatsNew() {
  const current = await getCurrentVersion().catch(() => null);
  useWhatsNew.setState({ notes: notesUpTo(current) });
}

let evaluated = false;

async function evaluateStartup(documentCount: number) {
  if (evaluated) return;
  evaluated = true;
  const current = await getCurrentVersion().catch(() => null);
  if (!current) return;
  const settings = useSettings.getState();
  const lastSeen = settings.values["app.lastSeenVersion"];
  if (lastSeen === current) return;
  // The first-run welcome card has the screen to itself.
  const tour = useTour.getState();
  if (tour.welcome || tour.run) return;
  const notes = notesToShow(lastSeen, current, documentCount);
  settings.set("app.lastSeenVersion", current);
  if (notes.length) useWhatsNew.setState({ notes });
}

export function WhatsNew({ pathname }: { pathname: string }) {
  const notes = useWhatsNew((s) => s.notes);
  const settingsLoaded = useSettings((s) => s.loaded);
  const libraryLoaded = useLibrary((s) => s.loaded);
  const onReader = pathname.startsWith("/read/");

  useEffect(() => {
    // Wait for the library so a failed load isn't mistaken for a fresh install. Never interrupt reading.
    if (!settingsLoaded || !libraryLoaded || onReader || useLibrary.getState().loadFailed) return;
    // Let the tour decide about its welcome card first.
    const timer = setTimeout(() => void evaluateStartup(useLibrary.getState().documents.length), 300);
    return () => clearTimeout(timer);
  }, [settingsLoaded, libraryLoaded, onReader]);

  const latest = notes?.[0];
  const close = () => useWhatsNew.setState({ notes: null });

  return (
    <Dialog
      open={!!latest}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {latest && (
        <DialogContent
          title={`What's new in BookShelf ${latest.version}`}
          description={
            notes.length > 1
              ? `Also includes ${notes
                  .slice(1)
                  .map((n) => n.version)
                  .join(", ")}.`
              : undefined
          }
        >
          <div className="space-y-6">
            {notes.map((release, i) => (
              <section key={release.version} aria-label={`Version ${release.version}`}>
                {i > 0 && <h3 className="mb-3 text-[12px] font-medium text-muted">Version {release.version}</h3>}
                <ul className="space-y-3.5">
                  {release.highlights.map((h) => (
                    <li key={h.title} className="flex gap-3">
                      <span aria-hidden="true" className="mt-[7px] size-1.5 shrink-0 rounded-full bg-accent" />
                      <div>
                        <p className="text-[13.5px] font-medium text-fg">{h.title}</p>
                        <p className="mt-0.5 text-[13px] leading-relaxed text-muted">{h.body}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
          {latest.dedication && (
            <p
              className="mt-6 flex flex-col items-center gap-2 border-t border-border px-4 pt-5 text-center font-serif text-[14px] leading-relaxed text-fg"
              dir="auto"
            >
              <Heart aria-hidden="true" className="size-4 shrink-0 fill-danger text-danger" />
              <span className="text-balance whitespace-pre-line">{latest.dedication}</span>
            </p>
          )}
          <DialogFooter className="items-center">
            <Button
              variant="ghost"
              size="sm"
              className="me-auto max-md:min-h-11"
              onClick={() => void openReleasePage(RELEASE_URL + latest.version)}
            >
              Full release notes
            </Button>
            <Button variant="primary" className="max-md:min-h-11" onClick={close} autoFocus>
              Got it
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
