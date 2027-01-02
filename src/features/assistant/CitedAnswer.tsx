import { useState } from "react";
import { ArrowUpRight, BookOpen } from "lucide-react";
import { Disclosure } from "@/components/ui";
import { cn } from "@/utils";
import { CitationBadge } from "./citations";
import { highlightTextParts } from "./text";
import type { AssistantBullet, AssistantCitation } from "./types";

function HighlightedExcerpt({ text, terms }: { text: string; terms?: string[] }) {
  const parts = terms?.length ? highlightTextParts(text, terms) : [{ text, hit: false }];
  return (
    <bdi dir="auto">
      {parts.map((part, i) =>
        part.hit ? (
          <mark key={i} className="rounded-sm bg-accent-soft px-0.5 font-medium text-fg">
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </bdi>
  );
}

/**
 * Cited answer block with bidirectional hover/focus linking between inline citation chips
 * and the expandable Sources shelf (inspired by AffectUI's CitedAnswer pattern).
 */
export function CitedAnswer({
  lead,
  bullets,
  citations,
  leadCitation,
  showBookInSources,
  onJump,
}: {
  lead: string;
  bullets?: AssistantBullet[];
  citations: AssistantCitation[];
  leadCitation?: number;
  showBookInSources: boolean;
  onJump: (citation: AssistantCitation) => void;
}) {
  const [activeCitation, setActiveCitation] = useState<number | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(citations.length <= 2 && citations.length > 0);
  const byNum = new Map(citations.map((c) => [c.n, c]));
  const leadCite = leadCitation ? byNum.get(leadCitation) : undefined;

  return (
    <div className="space-y-2.5">
      <p
        className={cn(
          "rounded-lg text-sm leading-relaxed text-fg transition-colors",
          leadCite && activeCitation === leadCite.n && "bg-accent-soft/70",
        )}
      >
        <HighlightedExcerpt text={lead} terms={leadCite?.matchedTerms} />
        {leadCite && (
          <span className="ms-1.5 inline-block">
            <CitationBadge
              citation={leadCite}
              active={activeCitation === leadCite.n}
              showBook={showBookInSources}
              onHover={setActiveCitation}
              onClick={() => onJump(leadCite)}
            />
          </span>
        )}
      </p>

      {bullets && bullets.length > 0 && (
        <ul className="space-y-1.5">
          {bullets.map((bullet, i) => {
            const cite = bullet.citation ? byNum.get(bullet.citation) : undefined;
            const linked = cite && activeCitation === cite.n;
            return (
              <li
                key={i}
                className={cn(
                  "flex items-start gap-2 rounded-lg py-1 text-sm leading-relaxed text-fg transition-colors",
                  linked && "bg-accent-soft/70",
                )}
              >
                <span aria-hidden="true" className="mt-2 size-1.5 shrink-0 rounded-full bg-accent/65" />
                <span className="min-w-0 flex-1">
                  <HighlightedExcerpt text={bullet.text} terms={cite?.matchedTerms} />
                  {cite && (
                    <span className="ms-1.5 inline-block">
                      <CitationBadge
                        citation={cite}
                        active={Boolean(linked)}
                        showBook={showBookInSources}
                        onHover={setActiveCitation}
                        onClick={() => onJump(cite)}
                      />
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {citations.length > 0 && (
        <div className="rounded-xl border border-border bg-surface-2/50 px-2.5 py-2">
          <Disclosure
            open={sourcesOpen}
            onOpenChange={setSourcesOpen}
            headerClassName="min-h-0 py-0.5 text-[12px] font-medium text-muted hover:text-fg"
            title={
              <span className="inline-flex items-center gap-1.5">
                <BookOpen className="size-3.5 text-subtle" aria-hidden="true" />
                <span>Sources ({citations.length})</span>
              </span>
            }
          >
            <ul className="mt-2 space-y-1.5">
              {citations.map((c) => {
                const linked = activeCitation === c.n;
                return (
                  <li key={c.n}>
                    <button
                      type="button"
                      data-source-card={c.n}
                      onMouseEnter={() => setActiveCitation(c.n)}
                      onMouseLeave={() => setActiveCitation(null)}
                      onFocus={() => setActiveCitation(c.n)}
                      onBlur={() => setActiveCitation(null)}
                      onClick={() => onJump(c)}
                      className={cn(
                        "group block w-full rounded-lg border p-2.5 text-start transition-[background-color,border-color,transform] active:scale-[0.99]",
                        linked
                          ? "border-accent/60 bg-accent-soft/60 shadow-sm"
                          : "border-border/80 bg-surface hover:border-border-strong hover:bg-surface-2",
                      )}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
                        <span className="flex min-w-0 items-center gap-1.5 font-medium text-fg">
                          <span
                            className={cn(
                              "inline-grid size-4 shrink-0 place-items-center rounded-full text-[10px] tabular-nums",
                              linked ? "bg-accent text-accent-fg" : "bg-accent-soft text-accent",
                            )}
                          >
                            {c.n}
                          </span>
                          <span className="truncate">
                            <bdi dir="auto">{showBookInSources ? `${c.documentTitle} · ${c.label}` : c.label}</bdi>
                          </span>
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-0.5 text-accent opacity-80 group-hover:opacity-100">
                          Open
                          <ArrowUpRight className="size-3 rtl:-scale-x-100" aria-hidden="true" />
                        </span>
                      </div>
                      <p className="line-clamp-3 font-reading text-[12px] leading-relaxed text-muted">
                        <HighlightedExcerpt text={c.excerpt} terms={c.matchedTerms} />
                      </p>
                    </button>
                  </li>
                );
              })}
            </ul>
          </Disclosure>
        </div>
      )}
    </div>
  );
}
