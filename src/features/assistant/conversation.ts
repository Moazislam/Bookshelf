import type { Document } from "@/types";
import { classifyIntent, matchBookInQuery, normalizeTitle } from "./answer";
import type { AssistantScope, AssistantTurn } from "./types";

const greetings =
  /^(?:hi|hello|hey|thanks|thank you|help|what am i reading|what can you do|(?:show |list |find )?(?:my )?(?:highlights?|notes?|bookmarks?))[?.! ]*$/i;
const refinement =
  /^(?:please )?(?:(?:make|keep) (?:it|that|this) |(?:give me |show me )?)?(?:shorter|shorten (?:it|that)|brief(?:er)?|more detail(?:ed)?|longer|expand (?:it|that)|(?:in )?[1-8] (?:points?|bullets?|sentences?))(?: please)?[?.! ]*$/i;
const schedule =
  /\b(?:in \d+ (?:days?|weeks?)|(?:by|before) (?:\d{4}-\d\d-\d\d|(?:mon|tues|wednes|thurs|fri|satur|sun)day|[a-z]+ \d{1,2})|\d+\s*(?:wpm|pph|words? (?:per|a) minute|(?:pages?|mins?|minutes?|hours?|hrs?)\s*(?:per|a|\/)\s*(?:day|hour|hr)))\b/i;
const continuation =
  /^(?:and |but |what about |how about |what if |how (?:long|far)|who wrote |why\b|when\b|where\b|define |recap\b)|\b(?:it|its|this book|that book|same book|he|she|they|him|her|them|there)\b/i;

/** Resolve only the preceding turn, never a different picker scope or a removed book. */
export function resolveRequest(
  raw: string,
  scope: AssistantScope,
  documents: Document[],
  byId: Record<string, Document>,
  nowMs: number,
  last?: AssistantTurn,
) {
  const q = raw.trim().replace(/\s+/g, " ");
  const selected = scope.doc ?? null;
  const previous = last?.context?.selectedId === (selected?.id ?? null) ? last : undefined;
  const prior = previous?.context?.request;
  const priorBook = previous?.documentId ? byId[previous.documentId] : undefined;
  const named = selected || greetings.test(q) || /^\/?define\b/i.test(q) ? null : matchBookInQuery(q, documents);
  let targetDoc = selected ?? named;
  const ctx = { hasActiveBook: scope.kind === "book", bookMatch: named ?? selected, nowMs };
  let intent = classifyIntent(q, ctx);
  const titleOnly =
    named &&
    (normalizeTitle(q) === normalizeTitle(named.title) ||
      previous?.response.actions?.some((a) => a.kind === "run_prompt" && a.prompt === q));
  const sameBook = !named || named.id === previous?.documentId;
  const isPlan = schedule.test(q) && (prior?.kind === "reading_time" || /^(?:what if |and |at |in \d|by |how about )/i.test(q));
  const more = /^(?:(?:show|tell|give) (?:me )?)?more(?: passages| results| examples| details)?[?.! ]*$/i.test(q);
  const isRevision = prior?.kind === "summarize" && (refinement.test(q) || more);
  const needsBook =
    intent.kind === "reading_time" ||
    intent.kind === "summarize" ||
    intent.kind === "analyze" ||
    (intent.kind === "chat" && intent.topic === "details");

  if (!targetDoc && priorBook && (needsBook || isPlan || isRevision || continuation.test(q))) {
    targetDoc = priorBook;
  }

  if (
    prior &&
    titleOnly &&
    !previous?.documentId &&
    (prior.kind === "reading_time" || prior.kind === "analyze" || prior.kind === "summarize")
  ) {
    // "Finish in 7 days" → "Which book?" → "Harbor Ledger"
    intent = { ...prior, bookQuery: named.title };
  } else if (isRevision && sameBook) {
    const count = /([1-8]) (?:points?|bullets?|sentences?)/i.exec(q);
    const length = previous?.response.citations.length || prior.maxPoints || 5;
    intent = {
      ...prior,
      maxPoints: count ? Number(count[1]) : /longer|more|expand/i.test(q) ? Math.min(8, length + 3) : Math.max(1, Math.floor(length / 2)),
    };
  } else if (isPlan) {
    const next = intent.kind === "reading_time" ? intent : classifyIntent("/time " + q, ctx);
    if (next.kind === "reading_time") {
      if (prior?.kind === "reading_time" && sameBook && !/\b(?:book|chapter)\b/i.test(q)) {
        next.target = prior.target;
        if (!next.customWpm && !next.customPph) {
          next.customWpm = prior.customWpm;
          next.customPph = prior.customPph;
        }
        if (!next.targetDays && !next.targetDateMs && !next.minutesPerDay && !next.pagesPerDay) {
          next.targetDays = prior.targetDays;
          next.targetDateMs = prior.targetDateMs;
          next.minutesPerDay = prior.minutesPerDay;
          next.pagesPerDay = prior.pagesPerDay;
        }
      }
      intent = next;
    }
  } else if (
    prior?.kind === "highlights_notes" &&
    prior.filter === "highlights" &&
    /^(?:(?:only|just|and|what about) )?(?:the )?(yellow|green|blue|purple|red)(?: ones)?[?.!]*$/i.test(q)
  ) {
    intent = { ...prior, color: q.match(/yellow|green|blue|purple|red/i)![0].toLowerCase() };
    targetDoc = selected ?? priorBook ?? null;
  } else if (more && prior?.kind === "qa" && previous?.response.morePassages?.length) {
    const remaining = previous.response.morePassages.filter((c) => (selected ? c.documentId === selected.id : !!byId[c.documentId]));
    if (remaining.length) return { intent: prior, targetDoc: selected ?? (prior.bookQuery ? (priorBook ?? null) : null), remaining };
    intent = { kind: "chat", topic: "clarify" };
  } else if (intent.kind === "qa") {
    const subject = !previous?.documentId || selected || priorBook ? previous?.response.citations[0]?.matchedTerms?.slice(0, 3) : undefined;
    if (sameBook && subject?.length && /\b(?:he|she|they|him|her|them|it|there)\b|^(?:why|where|when)\??$/i.test(q)) {
      intent.query += " " + subject.join(" ");
    } else if (
      more ||
      refinement.test(q) ||
      /^(?:tell me more|more|why|what about (?:it|that)|summarize what|what|how|where|when)[?!. ]*$/i.test(q)
    ) {
      intent = { kind: "chat", topic: "clarify" };
    }
  }

  if (intent.kind === "chat" && intent.topic === "reading") targetDoc = null;
  // Reuse only small numeric inputs. A moved reader, changed index or new book requires fresh evidence.
  const calc = previous?.response.readingCalc;
  const reuse =
    isPlan &&
    targetDoc?.textIndexed &&
    targetDoc.id === previous?.documentId &&
    targetDoc.updatedAt === previous.context?.updatedAt &&
    calc?.target === "book" &&
    calc.totalWords > 0 &&
    intent.kind === "reading_time" &&
    intent.target === "book" &&
    calc.pageCount === targetDoc.pageCount &&
    calc.progress === (scope.kind === "book" ? (scope.location?.progress ?? targetDoc.progress) : targetDoc.progress);
  return { intent, targetDoc, cachedPace: reuse ? calc : undefined };
}
