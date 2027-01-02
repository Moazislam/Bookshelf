import type { Document } from "@/types";
import { formatDuration, STATUS_LABEL } from "@/utils";
import { analyzePassageMetrics, calculateReadingTime, formatCitationLabel, formatReadingTimeExport } from "./calculators";
import { contentTokens, extractKeywords, isLikelyNonEnglish, scoreQuestionPassages, summarizeExtractive, tokenize } from "./text";
import type {
  AssistantAction,
  AssistantBullet,
  AssistantCitation,
  AssistantEvidence,
  AssistantIntent,
  AssistantMetric,
  AssistantResponse,
  QuestionCue,
  ReadingTimeCalcContext,
  SelectionAnalysis,
  SlashCommand,
  SummarizeTarget,
} from "./types";

export const SLASH_COMMANDS: SlashCommand[] = [
  {
    command: "/summarize",
    label: "Summarize",
    description: "Extractive key sentences from the current chapter or book",
    insert: "/summarize ",
  },
  {
    command: "/recap",
    label: "Recap so far",
    description: "Key points up to your current or last saved reading position",
    insert: "/recap",
    submitImmediately: true,
  },
  {
    command: "/time",
    label: "Reading time",
    description: "Time left, WPM speed calculator, or daily pace for a deadline",
    insert: "/time ",
  },
  {
    command: "/stats",
    label: "Word count & readability",
    description: "Word count, Flesch-Kincaid grade level, and top keywords",
    insert: "/stats",
    submitImmediately: true,
  },
  {
    command: "/define",
    label: "Define word",
    description: "Offline English dictionary lookup + in-book occurrences",
    insert: "/define ",
  },
  {
    command: "/highlights",
    label: "My highlights & notes",
    description: "Filter highlights, notes, or bookmarks with direct jump links",
    insert: "/highlights",
    submitImmediately: true,
  },
  {
    command: "/help",
    label: "Help & examples",
    description: "See what you can ask about your books",
    insert: "/help",
    submitImmediately: true,
  },
];

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function parseDeadlineDate(query: string, nowMs: number): number | undefined {
  // ISO date: by 2027-02-15
  const iso = /\b(?:by|before|until)\s+(\d{4}-\d{2}-\d{2})\b/i.exec(query);
  if (iso) {
    const parsed = Date.parse(`${iso[1]}T23:59:59`);
    if (Number.isFinite(parsed) && parsed > nowMs) return parsed;
  }
  // Named month: by May 15 / by 15 May / by Oct 3, 2027
  const monthPattern = MONTHS.map((m) => `${m.slice(0, 3)}(?:${m.slice(3)})?`).join("|");
  const md = new RegExp(`\\b(?:by|before|until)\\s+(${monthPattern})\\s+(\\d{1,2})(?:,?\\s*(\\d{4}))?\\b`, "i").exec(query);
  if (md) {
    const monthIdx = MONTHS.findIndex((m) => m.startsWith(md[1].slice(0, 3).toLowerCase()));
    const day = Number(md[2]);
    const now = new Date(nowMs);
    let year = md[3] ? Number(md[3]) : now.getFullYear();
    let target = new Date(year, monthIdx, day, 23, 59, 59).getTime();
    if (!md[3] && target <= nowMs) {
      year += 1;
      target = new Date(year, monthIdx, day, 23, 59, 59).getTime();
    }
    if (Number.isFinite(target) && target > nowMs) return target;
  }
  // Weekday: by Friday
  const wd = new RegExp(`\\b(?:by|before|until)\\s+(${WEEKDAYS.join("|")})\\b`, "i").exec(query);
  if (wd) {
    const targetDay = WEEKDAYS.indexOf(wd[1].toLowerCase());
    const now = new Date(nowMs);
    let delta = (targetDay - now.getDay() + 7) % 7;
    if (delta === 0) delta = 7;
    return nowMs + delta * 24 * 60 * 60 * 1000;
  }
  return undefined;
}

type BookTitle = Pick<Document, "id" | "title" | "author">;

export function normalizeTitle(text: string) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// Library snapshots reuse unchanged document objects. Normalize a title only when it changes.
const titleCache = new WeakMap<BookTitle, { original: string; title: string; words: string[] }>();

export function matchBookInQuery<T extends BookTitle>(query: string, documents: T[] = []): T | null {
  const norm = normalizeTitle(query);
  if (!documents.length || !norm) return null;
  const padded = " " + norm + " ";
  const terms = new Set(norm.split(" "));
  let best: T | null = null;
  let bestScore = 0;
  for (const doc of documents) {
    let entry = titleCache.get(doc);
    if (entry?.original !== doc.title) {
      const title = normalizeTitle(doc.title);
      entry = { original: doc.title, title, words: title.split(" ").filter((w) => w.length >= 4) };
      titleCache.set(doc, entry);
    }
    const { title, words } = entry;
    if (!title) continue;
    if (title === norm) return doc;
    const exact = padded.includes(" " + title + " ");
    if (!exact && !(words.length >= 2 && words.every((w) => terms.has(w)))) continue;
    if (title.length < 3 && !/^(?:summari[sz]e|recap|analyze|finish|who wrote)\b/i.test(query)) continue;
    const score = exact ? title.length + norm.length : words.join(" ").length;
    if (score > bestScore) {
      best = doc;
      bestScore = score;
    }
  }
  return best;
}

function detectQuestionCue(query: string): QuestionCue | undefined {
  const q = query.trim().toLowerCase();
  if (/^who\b|\bwho (?:is|was|are|were|did)\b/.test(q)) return "who";
  if (/^when\b|\bwhat (?:year|date|time)\b/.test(q)) return "when";
  if (/^where\b|\bwhich place\b/.test(q)) return "where";
  if (/^how (?:many|much)\b/.test(q)) return "how_many";
  if (/^why\b/.test(q)) return "why";
  if (/^what\b/.test(q)) return "what";
  return undefined;
}

export function classifyIntent(
  rawQuery: string,
  ctx: { hasActiveBook: boolean; documents?: BookTitle[]; bookMatch?: BookTitle | null; nowMs?: number },
): AssistantIntent {
  const original = rawQuery
    .trim()
    .replace(/^(?:please\s+)?(?:(?:can|could|would) you (?:please )?|please )/i, "")
    .replace(/^help me (?:to )?/i, "");
  const nowMs = ctx.nowMs ?? Date.now();
  const bookMatch = ctx.bookMatch !== undefined ? ctx.bookMatch : !ctx.hasActiveBook ? matchBookInQuery(original, ctx.documents) : null;
  const bookQuery = bookMatch?.title;
  // A title like "Notes on Architecture" should not trigger an annotation search.
  const start = bookQuery
    ? original.search(new RegExp("(?<![\\p{L}\\p{N}])" + bookQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\p{L}\\p{N}])", "iu"))
    : -1;
  const trimmed =
    start < 0 || !bookQuery
      ? original
      : (original.slice(0, start) + " " + original.slice(start + bookQuery.length))
          .replace(/\b(?:in|of|for|from|on)\s*([?!.]?)$/, "$1")
          .replace(/\s+([?!.])/g, "$1")
          .replace(/\s+/g, " ")
          .trim();
  const lower = trimmed.toLowerCase();
  const asksForPage = /\b(?:page|slide)\b/.test(lower);
  const asksForChapter = /\b(?:chapter|section)\b/.test(lower);

  if (bookQuery && /^[?.!]*$/.test(trimmed)) return { kind: "chat", topic: "details" };
  if (/^(?:hi|hello|hey|good (?:morning|afternoon|evening))(?: there| bookshelf| assistant)?[!?. ]*$/i.test(trimmed))
    return { kind: "chat", topic: "hello" };
  if (/^(?:thanks(?: a lot)?|thank you(?: so much)?|thx)[!?. ]*$/i.test(trimmed)) return { kind: "chat", topic: "thanks" };
  if (
    /^(?:what am i reading|what books am i reading|(?:show (?:me )?)?(?:my )?(?:current reads|reading list|currently reading)|continue reading)[?!. ]*$/i.test(
      trimmed,
    )
  )
    return { kind: "chat", topic: "reading" };
  if (
    /^(?:who (?:wrote|is the author(?: of)?)|(?:what(?:'s| is) )?(?:my )?(?:progress|book details|author)|how far (?:am i|have i read)|where did i (?:stop|leave off)|how many pages(?: are (?:there )?in)?)(?: (?:in |of )?(?:it|this|that|the)(?: book)?)?[?!. ]*$/i.test(
      trimmed,
    )
  )
    return { kind: "chat", topic: "details" };

  // 1. Help / capabilities
  if (
    !trimmed ||
    /^\/?help\b/i.test(trimmed) ||
    trimmed === "?" ||
    /^(?:what can you do|commands|examples|capabilities|how do(?:es)? (?:this|the assistant|you) work)\??$/i.test(trimmed)
  ) {
    return { kind: "help" };
  }

  // 2. Define a single word
  const slashDefine = /^\/define\s+["“']?([a-zA-Z][a-zA-Z'-]{1,40})["”']?/i.exec(trimmed);
  if (slashDefine) return { kind: "define", term: slashDefine[1] };
  const defineMatch =
    /^(?:define|definition of|meaning of|what does|what is the meaning of)\s+["“']?([a-zA-Z][a-zA-Z'-]{1,40})["”']?(?:\s+mean)?\??$/i.exec(
      trimmed,
    );
  if (defineMatch) return { kind: "define", term: defineMatch[1] };

  // 3. Reading time & pace calculators
  const isReadingTime =
    /^\/time\b/i.test(trimmed) ||
    /\b(?:how long(?:\s+to|\s+will (?:it|i) take|\s+left|(?=[?!. ]*$))|\d+\s*(?:mins?|minutes?|hours?|pages?)\s*(?:per|a|\/)\s*day|time left|time remaining|reading time|finish(?=\s+(?:this|the|in|by|before|it|at|reading)|[?!. ]*$)|eta|pace|pages per day|minutes per day|min\/day|wpm|words per minute|pages per hour|pph)\b/i.test(
      trimmed,
    );
  if (isReadingTime && !/\b(?:what time|when did)\b/i.test(trimmed)) {
    const target = asksForChapter ? "chapter" : "book";
    const wpmMatch = /\b(\d{2,3})\s*(?:wpm|words?\s*(?:per|a|\/)\s*min(?:ute)?)\b/i.exec(trimmed);
    const pphMatch = /\b(\d{1,3})\s*(?:pph|pages?\s*(?:per|a|\/)\s*(?:hour|hr))\b/i.exec(trimmed);
    const daysMatch = /\bin\s+(\d{1,3})\s*days?\b/i.exec(trimmed);
    const weeksMatch = /\bin\s+(\d{1,2})\s*weeks?\b/i.exec(trimmed);
    const minDayMatch = /\b(\d{1,3})\s*(?:min(?:ute)?s?|m)\s*(?:per|a|\/)\s*day\b/i.exec(trimmed);
    const hrDayMatch = /\b(\d(?:\.\d)?)\s*(?:hours?|hrs?|h)\s*(?:per|a|\/)\s*day\b/i.exec(trimmed);
    const pagesDayMatch = /\b(\d{1,3})\s*pages?\s*(?:per|a|\/)\s*day\b/i.exec(trimmed);

    const customWpm = wpmMatch ? Number(wpmMatch[1]) : undefined;
    const customPph = pphMatch ? Number(pphMatch[1]) : undefined;
    const targetDays = daysMatch ? Number(daysMatch[1]) : weeksMatch ? Number(weeksMatch[1]) * 7 : undefined;
    const targetDateMs = targetDays ? undefined : parseDeadlineDate(trimmed, nowMs);
    const minutesPerDay = minDayMatch ? Number(minDayMatch[1]) : hrDayMatch ? Math.round(Number(hrDayMatch[1]) * 60) : undefined;
    const pagesPerDay = pagesDayMatch ? Number(pagesDayMatch[1]) : undefined;

    return {
      kind: "reading_time",
      target,
      customWpm,
      customPph,
      targetDays,
      targetDateMs,
      minutesPerDay,
      pagesPerDay,
      bookQuery,
    };
  }

  // 4. Summaries & spoiler-free recaps
  if (
    /^\/(?:summarize|summarise|summary|recap)\b/i.test(trimmed) ||
    /\b(?:what(?:'s| is) (?:this |the |that )?(?:book |it )?about|summarize|summarise|summary|tldr|tl;dr|key points|key takeaways|main ideas|overview|recap|previously|so far|up to here|up to this page)\b/i.test(
      trimmed,
    )
  ) {
    let target: SummarizeTarget;
    if (/^\/recap\b|\b(?:recap|previously|so far|up to here|up to this page)\b/i.test(trimmed)) {
      target = "recap";
    } else if (/\bhighlights?\b/i.test(lower)) {
      target = "highlights";
    } else if (/\bnotes?\b/i.test(lower)) {
      target = "notes";
    } else if (asksForPage) {
      target = "page";
    } else if (asksForChapter) {
      target = "chapter";
    } else if (/\b(?:book|document|whole|entire)\b/i.test(lower) || !ctx.hasActiveBook) {
      target = "book";
    } else {
      target = "chapter";
    }
    const countMatch = /\b([1-8])\s*(?:points?|bullets?|sentences?)\b/i.exec(trimmed);
    return { kind: "summarize", target, maxPoints: countMatch ? Number(countMatch[1]) : undefined, bookQuery };
  }

  // 5. Passage / book statistics & readability analysis
  if (
    /^\/stats\b/i.test(trimmed) ||
    /\b(?:word count|how many words|readability|grade level|flesch|keywords|top terms|key terms|text stats|analyze|analyse)\b/i.test(
      trimmed,
    )
  ) {
    const target = asksForPage ? "page" : asksForChapter ? "chapter" : "book";
    return { kind: "analyze", target, bookQuery };
  }

  // 6. Highlights, notes & bookmarks lookup
  if (
    /^\/highlights\b/i.test(trimmed) ||
    /\b(?:my |show |list |find )?(?:(yellow|green|blue|purple|red)\s+)?(highlights?|notes?|bookmarks?)\b/i.test(trimmed) ||
    /\bquotes?\s+(?:about|mentioning|with|on)\b/i.test(trimmed)
  ) {
    const colorMatch = /\b(yellow|green|blue|purple|red)\b/i.exec(lower);
    const filter = /\bbookmarks?\b/i.test(lower) ? "bookmarks" : /\bnotes?\b/i.test(lower) ? "notes" : "highlights";
    const topicMatch = /\b(?:about|mentioning|on|with|containing|for)\s+(.+?)\??$/i.exec(trimmed);
    return { kind: "highlights_notes", filter, color: colorMatch?.[1], topic: topicMatch?.[1]?.trim(), bookQuery };
  }

  // 7. Default: Grounded extractive Q&A over doc_text
  return {
    kind: "qa",
    query: trimmed,
    bookQuery,
    questionCue: detectQuestionCue(trimmed),
  };
}

function buildCopyMarkdown(title: string, lead: string, bullets: AssistantBullet[] | undefined, citations: AssistantCitation[]): string {
  const lines = [`## ${title}`, "", lead];
  if (bullets?.length) {
    lines.push("");
    for (const b of bullets) {
      const ref = b.citation ? ` [${b.citation}]` : "";
      lines.push(`- ${b.text}${ref}`);
    }
  }
  if (citations.length) {
    lines.push("", "### Sources");
    for (const c of citations) {
      lines.push(`[${c.n}] ${c.documentTitle} (${c.label}): "${c.excerpt}"`);
    }
  }
  return lines.join("\n");
}

function ocrRequiredResponse(doc: Document, rule: string): AssistantResponse {
  const lead =
    doc.format === "cbz"
      ? `“${doc.title}” is an image-only comic with no recognised text yet. Run text recognition (OCR) first so the Built-in Assistant can search and summarize it.`
      : `“${doc.title}” looks like a scanned document with no searchable text layer yet. Run text recognition (OCR) first so the Built-in Assistant can read it.`;
  return {
    intent: "qa",
    title: "Text recognition needed",
    lead,
    citations: [],
    trace: {
      rule,
      summary: "No searchable text layer",
      steps: [
        { label: "Document", detail: doc.title },
        { label: "Text source", detail: "none (scanned / image-only)" },
      ],
      elapsedMs: 0,
    },
    actions: [{ kind: "open_ocr", documentId: doc.id, label: "Recognise text (OCR)" }],
    copyText: lead,
  };
}

function noBookSelectedResponse(rule: string, documents: Document[], prompt = "Summarize"): AssistantResponse {
  const indexed = documents.filter((d) => d.textIndexed && d.textSource !== "none");
  const lead = indexed.length
    ? `Which book do you mean? Reply with its title or try “${prompt} ${indexed[0].title}”.`
    : "Add a book to your library first so the Built-in Assistant can summarize, calculate reading time, or search passages.";
  const actions: AssistantAction[] = indexed.slice(0, 2).map((d) => ({
    kind: "run_prompt",
    prompt: `${prompt} ${d.title}`,
    label: `${prompt} ${d.title}`,
  }));
  return {
    intent: "help",
    title: "Choose a book",
    lead,
    citations: [],
    actions,
    trace: {
      rule,
      summary: "Needs a target book",
      steps: [{ label: "Indexed books", detail: String(indexed.length) }],
      elapsedMs: 0,
    },
    copyText: lead,
  };
}

function scopedTextUnavailableResponse(
  intent: "summarize" | "analyze" | "reading_time",
  target: "recap" | "chapter" | "page",
  doc: Document,
  { scope, textSlice }: AssistantEvidence,
): AssistantResponse {
  const inReader = scope.kind === "book";
  const title = target === "recap" ? "Recap unavailable" : `Current ${target} unavailable`;
  const position = inReader ? "current reading position" : "last saved reading position";
  let lead: string;
  if (target === "chapter" && !inReader) {
    lead = `Open “${doc.title}” in the reader and ask about the current chapter there.`;
  } else if (textSlice === undefined || textSlice === null) {
    const retry = inReader ? "Wait for the page to load, then try again." : "Open the book and try again from the place you’ve reached.";
    lead = `BookShelf couldn’t match your ${position} in “${doc.title}” to indexed text. ${retry}`;
  } else if (!doc.textIndexed) {
    lead = `“${doc.title}” is still being indexed. Try again after text extraction finishes.`;
  } else {
    lead =
      target === "recap"
        ? `There’s no indexed text to recap up to your ${position} in “${doc.title}”. Try again further into the book.`
        : `There’s no indexed text for this ${target} of “${doc.title}”.`;
  }
  return {
    intent,
    title,
    lead,
    citations: [],
    actions: inReader ? undefined : [{ kind: "open_book", documentId: doc.id, label: `Open ${doc.title}` }],
    trace: {
      rule: target === "recap" ? "Recap so far" : "Reading Range",
      summary: "No usable text in this reading range",
      steps: [{ label: "Document", detail: doc.title }],
      elapsedMs: 0,
    },
    copyText: lead,
  };
}

/** Pure deterministic response builder — zero I/O, zero weights, 100% repeatable. */
export function answer(intent: AssistantIntent, evidence: AssistantEvidence): AssistantResponse {
  const { targetDoc, documents, scope, defaultWpm, nowMs } = evidence;
  const englishWarning =
    isLikelyNonEnglish(evidence.rawQuery, targetDoc?.language) ||
    Boolean(targetDoc?.language && !targetDoc.language.toLowerCase().startsWith("en"));

  if (intent.kind === "chat") {
    let title: string;
    let lead: string;
    const actions: AssistantAction[] = [];
    const bullets: AssistantBullet[] = [];
    switch (intent.topic) {
      case "hello":
        title = "Hello!";
        lead = targetDoc
          ? `What would you like to know about “${targetDoc.title}”?`
          : "I can find passages in your books, recap what you’ve read, or plan your reading time. What are you curious about?";
        actions.push(
          {
            kind: "run_prompt",
            prompt: targetDoc ? "Summarize this book" : "What am I reading?",
            label: targetDoc ? "Summarize this book" : "My current reads",
          },
          { kind: "run_prompt", prompt: "Help", label: "More examples" },
        );
        break;
      case "thanks":
        title = "You’re welcome!";
        lead = "Happy reading.";
        break;
      case "clarify":
        title = "What should I look up?";
        lead = "Give me a name, topic or book title so I can find a passage for you.";
        actions.push({ kind: "run_prompt", prompt: "Help", label: "See examples" });
        break;
      case "details":
        if (!targetDoc) return noBookSelectedResponse("Book details", documents, "Who wrote");
        title = targetDoc.title;
        lead = `${targetDoc.author ? "By " + targetDoc.author : "No author listed"}. You’re ${Math.round((scope.kind === "book" ? (scope.location?.progress ?? targetDoc.progress) : targetDoc.progress) * 100)}% through this book.`;
        if (targetDoc.pageCount && ["pdf", "cbz", "pptx"].includes(targetDoc.format))
          lead += ` It has ${targetDoc.pageCount} ${targetDoc.format === "pptx" ? "slides" : "pages"}.`;
        if (scope.kind === "library") actions.push({ kind: "open_book", documentId: targetDoc.id, label: "Open book" });
        break;
      case "reading": {
        const reading = documents.filter((d) => d.status === "reading").sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0));
        title = "Currently reading";
        lead = reading.length
          ? `You’re reading ${reading.length} ${reading.length === 1 ? "book" : "books"}.${reading.length > 5 ? " Here are your five most recent." : ""}`
          : "You have no books in progress yet.";
        for (const d of reading.slice(0, 5)) {
          bullets.push({ text: `${d.title}${d.author ? " by " + d.author : ""} · ${Math.round(d.progress * 100)}% read` });
        }
        if (reading.length) actions.push({ kind: "open_book", documentId: reading[0].id, label: `Continue ${reading[0].title}` });
        else actions.push({ kind: "open_search", label: "Find a book" });
        break;
      }
    }
    return {
      intent: "chat",
      title,
      lead,
      bullets,
      actions,
      citations: [],
      copyText: buildCopyMarkdown(title, lead, bullets, []),
      trace: { rule: "Conversation", summary: "On this device", steps: [], elapsedMs: 0 },
    };
  }

  // ── HELP ─────────────────────────────────────────────────────────────────
  if (intent.kind === "help") {
    const inReader = scope.kind === "book";
    const bullets: AssistantBullet[] = inReader
      ? [
          {
            text: "Ask questions about this book (e.g., “Where does the storm begin?”) — returns ranked passages with clickable page citations.",
          },
          {
            text: "Try “Summarize this chapter”, “Summarize this page”, “Recap so far”, or “Summarize this book”.",
          },
          { text: "Calculate reading pace: “How long to finish?”, “Time left at 260 wpm”, “Finish in 7 days”, or “30 minutes a day”." },
          { text: "Analyze text: “Word count and readability” or select a passage in the book and tap Inspect." },
          { text: "Look up terms & notes: “Define <word>”, “My yellow highlights”, or “My notes”." },
        ]
      : [
          { text: "Ask about a character or topic. Tap a citation to open the matching passage." },
          {
            text: "Choose a book or type its title to run “Summarize <book>”, “Word count & readability”, or “How long to finish in 10 days?”.",
          },
          {
            text: "Look up words offline with “Define <word>” (uses BookShelf's offline English dictionary when installed) plus in-book occurrences.",
          },
          { text: "Find annotations with “My highlights”, “My notes”, or “My bookmarks”." },
          { text: "Choose a book and ask for “Recap so far” to recap up to your last saved reading position." },
        ];
    const lead =
      "I use offline search and reading tools. Ask in English, then follow up with “Make it shorter”, “Who wrote it?” or “What if I read 20 minutes a day?”";
    return {
      intent: "help",
      title: "Built-in Assistant",
      lead,
      bullets,
      citations: [],
      actions: inReader
        ? [
            { kind: "run_prompt", prompt: "Summarize this chapter", label: "Summarize this chapter" },
            { kind: "run_prompt", prompt: "How long to finish?", label: "Time left" },
            { kind: "run_prompt", prompt: "Word count & readability", label: "Word count" },
          ]
        : [
            { kind: "run_prompt", prompt: "My highlights", label: "My highlights" },
            { kind: "open_search", label: "Open library search" },
          ],
      trace: {
        rule: "Help",
        summary: "Offline reading tools",
        steps: [
          { label: "Engine", detail: "Local search, summaries and calculations" },
          { label: "Scope", detail: inReader ? (targetDoc?.title ?? "Current book") : `${documents.length} books in library` },
        ],
        elapsedMs: 0,
      },
      copyText: buildCopyMarkdown("Built-in Assistant", lead, bullets, []),
    };
  }

  // ── DEFINE ───────────────────────────────────────────────────────────────
  if (intent.kind === "define") {
    const entries = evidence.dictionaryEntries ?? [];
    const passages = evidence.passages ?? [];
    const ranked = scoreQuestionPassages(intent.term, undefined, passages, 3);
    const citations: AssistantCitation[] = ranked.map((p, i) => ({
      n: i + 1,
      documentId: p.documentId,
      documentTitle: p.documentTitle,
      format: p.format,
      locator: p.locator,
      label: formatCitationLabel(p.format, p.locator, p.label),
      excerpt: p.excerpt,
      matchedTerms: p.matchedTerms,
    }));

    const bullets: AssistantBullet[] = [];
    for (const entry of entries.slice(0, 3)) {
      const header = `${entry.headword}${entry.ipa ? ` (${entry.ipa})` : ""} — ${entry.pos}: ${entry.senses[0] ?? ""}`;
      bullets.push({ text: header });
      if (entry.senses[1]) bullets.push({ text: entry.senses[1] });
    }
    for (const c of citations) {
      bullets.push({ text: `In ${c.documentTitle}: “${c.excerpt}”`, citation: c.n });
    }

    const actions: AssistantAction[] = [];
    let lead: string;
    if (entries.length) {
      lead = `${entries[0].headword} (${entries[0].pos}): ${entries[0].senses[0] ?? "Offline dictionary entry found."}`;
    } else if (evidence.dictInstalled === false) {
      lead = citations.length
        ? `The offline English dictionary pack is not installed yet, but “${intent.term}” appears ${citations.length} ${citations.length === 1 ? "time" : "times"} in your indexed text.`
        : `The offline English dictionary pack is not installed yet, and “${intent.term}” was not found in indexed text.`;
      actions.push({ kind: "open_settings", section: "library", label: "Download English dictionary" });
    } else {
      lead = citations.length
        ? `No offline dictionary entry for “${intent.term}”, but here is how it appears in the text:`
        : `No offline dictionary entry or indexed occurrences found for “${intent.term}”.`;
    }

    return {
      intent: "define",
      title: `Define “${intent.term}”`,
      lead,
      bullets,
      citations,
      actions: actions.length ? actions : undefined,
      trace: {
        rule: "Offline Dictionary",
        summary: `${entries.length} dict ${entries.length === 1 ? "entry" : "entries"} · ${citations.length} text ${citations.length === 1 ? "match" : "matches"}`,
        steps: [
          { label: "Term", detail: intent.term },
          { label: "English pack", detail: evidence.dictInstalled === false ? "Not installed" : "Checked offline SQLite pack" },
          { label: "In-text lookup", detail: `${passages.length} FTS5 chunks scanned` },
        ],
        elapsedMs: 0,
      },
      copyText: buildCopyMarkdown(`Define “${intent.term}”`, lead, bullets, citations),
      noteTitle: `Definition — ${intent.term}`,
      noteBody: buildCopyMarkdown(`Define “${intent.term}”`, lead, bullets, citations),
    };
  }

  // ── READING TIME & PACE CALCULATOR ───────────────────────────────────────
  if (intent.kind === "reading_time") {
    if (!targetDoc) return noBookSelectedResponse("Pace Calculator", documents, "How long to finish");
    const slice = evidence.textSlice;
    if (intent.target === "chapter") {
      if (targetDoc.textSource === "none") return ocrRequiredResponse(targetDoc, "Pace Calculator");
      if (!slice?.sliceWords) return scopedTextUnavailableResponse("reading_time", "chapter", targetDoc, evidence);
    }
    const progress = scope.kind === "book" ? (scope.location?.progress ?? targetDoc.progress) : targetDoc.progress;
    const calcCtx: ReadingTimeCalcContext = {
      target: intent.target,
      bookTitle: targetDoc.title,
      format: targetDoc.format,
      progress,
      pageCount: targetDoc.pageCount,
      totalWords: slice?.totalWords ?? 0,
      sliceWords: intent.target === "chapter" ? slice?.sliceWords : undefined,
      chapterTitle: evidence.chapterTitle ?? null,
      resumeDetails: evidence.resumeDetails
        ? { activeSeconds: evidence.resumeDetails.activeSeconds, pagesRead: evidence.resumeDetails.pagesRead }
        : null,
      wpm: intent.customWpm ?? defaultWpm,
      customPph: intent.customPph,
      targetDays: intent.targetDays,
      targetDateMs: intent.targetDateMs,
      minutesPerDay: intent.minutesPerDay,
      pagesPerDay: intent.pagesPerDay,
      nowMs,
    };
    const calc = calculateReadingTime(calcCtx);
    const title = intent.target === "chapter" ? "Chapter reading time" : "Reading time & pace";
    const steps = [
      { label: "Book", detail: `${targetDoc.title} (${STATUS_LABEL[targetDoc.status]})` },
      { label: "Indexed words", detail: (slice?.totalWords ?? 0).toLocaleString() },
      { label: "Speed basis", detail: calc.basis },
    ];
    if (evidence.resumeDetails?.activeSeconds) {
      steps.push({
        label: "Measured activity",
        detail: `${formatDuration(evidence.resumeDetails.activeSeconds)} across ${evidence.resumeDetails.pagesRead} pages`,
      });
    }
    const actions: AssistantAction[] = [];
    if (targetDoc.textSource === "none") {
      actions.push({ kind: "open_ocr", documentId: targetDoc.id, label: "Recognise text (OCR)" });
    } else if (scope.kind === "library") {
      actions.push({ kind: "open_book", documentId: targetDoc.id, label: `Open ${targetDoc.title}` });
    }
    return {
      intent: "reading_time",
      title,
      lead: calc.lead,
      metrics: calc.metrics,
      citations: [],
      readingCalc: calcCtx,
      actions: actions.length ? actions : undefined,
      note: !targetDoc.textIndexed && targetDoc.format === "pdf" ? "PDF text indexing is still running — word count may grow." : undefined,
      trace: {
        rule: "Pace Calculator",
        summary: `${calc.basis} · ${(slice?.totalWords ?? 0).toLocaleString()} words`,
        steps,
        elapsedMs: 0,
      },
      ...formatReadingTimeExport(title, calc),
      noteTitle: `${title} — ${targetDoc.title}`,
    };
  }

  // ── HIGHLIGHTS / NOTES / BOOKMARKS ───────────────────────────────────────
  if (
    intent.kind === "highlights_notes" ||
    (intent.kind === "summarize" && (intent.target === "highlights" || intent.target === "notes"))
  ) {
    const filter = intent.kind === "highlights_notes" ? intent.filter : intent.target === "notes" ? "notes" : "highlights";
    const color = intent.kind === "highlights_notes" ? intent.color : undefined;
    const topic = intent.kind === "highlights_notes" ? intent.topic : undefined;
    const topicStems = topic ? new Set(contentTokens(topic)) : null;

    if (filter === "bookmarks") {
      const source = targetDoc ? `“${targetDoc.title}”` : "your library";
      const topicLower = topic?.toLowerCase();
      const topicFilter = topicLower?.replace(/^["“]|["”]$/g, "") === targetDoc?.title.toLowerCase() ? undefined : topicLower;
      const bookmarks = evidence.bookmarks?.filter(
        (b) => !topicFilter || b.label.toLowerCase().includes(topicFilter) || b.description?.toLowerCase().includes(topicFilter),
      );
      const documentById = new Map(documents.map((doc) => [doc.id, doc]));
      if (targetDoc) documentById.set(targetDoc.id, targetDoc);
      const matches = (bookmarks ?? []).flatMap((bookmark) => {
        const doc = documentById.get(bookmark.documentId);
        return doc ? [{ bookmark, doc }] : [];
      });
      const citations: AssistantCitation[] = matches.slice(0, 8).map(({ bookmark, doc }, i) => {
        const label = formatCitationLabel(doc.format, bookmark.locator, bookmark.label);
        return {
          n: i + 1,
          documentId: doc.id,
          documentTitle: doc.title,
          format: doc.format,
          locator: bookmark.locator,
          label,
          excerpt: bookmark.description?.trim() || label,
        };
      });
      const bullets: AssistantBullet[] = citations.map((c) => {
        const label = targetDoc ? c.label : `${c.documentTitle} · ${c.label}`;
        return { text: c.excerpt === c.label ? label : `${label} - ${c.excerpt}`, citation: c.n };
      });
      const count = bookmarks?.length ?? 0;
      const qualifier = topicFilter ? ` matching “${topic}”` : "";
      let lead: string;
      if (!bookmarks) {
        lead = `BookShelf couldn’t load bookmarks from ${source}. Try again in a moment.`;
      } else if (count > citations.length) {
        lead = `Showing ${citations.length} of ${count} ${count === 1 ? "bookmark" : "bookmarks"} in ${source}${qualifier}.`;
      } else if (count > 0) {
        lead = `Found ${count} ${count === 1 ? "bookmark" : "bookmarks"} in ${source}${qualifier}.`;
      } else {
        lead = `No bookmarks found in ${source}${qualifier}.`;
      }
      return {
        intent: "highlights_notes",
        title: "Bookmarks",
        lead,
        bullets,
        citations,
        note: matches.length < count ? "Some bookmarks are unavailable because their book details could not be loaded." : undefined,
        trace: {
          rule: "Bookmarks",
          summary: bookmarks ? `${count} matched` : "Lookup unavailable",
          steps: [{ label: "Source", detail: targetDoc?.title ?? "Library-wide bookmarks" }],
          elapsedMs: 0,
        },
        copyText: buildCopyMarkdown("Bookmarks", lead, bullets, citations),
      };
    }

    if (filter === "notes") {
      const notes = (evidence.notes ?? []).filter((n) => {
        if (!topicStems?.size) return true;
        const hay = new Set(contentTokens(`${n.title} ${n.body}`));
        for (const t of topicStems) if (hay.has(t)) return true;
        return false;
      });
      const bullets: AssistantBullet[] = notes.slice(0, 8).map((n, i) => {
        const preview = n.body
          .replace(/[#>*_`\-[\]]/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 180);
        return { text: `${n.title || "Untitled note"}${preview ? ` — ${preview}` : ""}`, citation: i + 1 };
      });
      const citations: AssistantCitation[] = notes.slice(0, 8).map((n, i) => ({
        n: i + 1,
        documentId: n.documentId ?? "",
        documentTitle: n.documentTitle ?? "Standalone note",
        format: "md",
        locator: "",
        label: n.title || "Untitled note",
        excerpt: n.body.slice(0, 260),
        noteId: n.id,
      }));
      const lead = notes.length
        ? `Found ${notes.length} ${notes.length === 1 ? "note" : "notes"}${targetDoc ? ` linked to “${targetDoc.title}”` : ""}${topic ? ` matching “${topic}”` : ""}.`
        : `No notes found${targetDoc ? ` for “${targetDoc.title}”` : ""}${topic ? ` matching “${topic}”` : ""}.`;
      return {
        intent: "highlights_notes",
        title: "Notes summary",
        lead,
        bullets,
        citations,
        trace: {
          rule: "Notes Lookup",
          summary: `${notes.length} ${notes.length === 1 ? "note" : "notes"}`,
          steps: [
            { label: "Scope", detail: targetDoc ? targetDoc.title : "All notes" },
            ...(topic ? [{ label: "Topic filter", detail: topic }] : []),
          ],
          elapsedMs: 0,
        },
        copyText: buildCopyMarkdown("Notes summary", lead, bullets, citations),
      };
    }

    // Highlights
    const allHl = evidence.highlights ?? [];
    const matched = allHl.filter((h) => {
      if (color && h.color !== color) return false;
      if (topicStems?.size) {
        const hay = new Set(contentTokens(`${h.text} ${h.comment ?? ""}`));
        let any = false;
        for (const t of topicStems) {
          if (hay.has(t)) {
            any = true;
            break;
          }
        }
        if (!any) return false;
      }
      return true;
    });

    const colorCounts = new Map<string, number>();
    for (const h of matched) colorCounts.set(h.color, (colorCounts.get(h.color) ?? 0) + 1);
    const metrics: AssistantMetric[] = [
      { label: "Highlights", value: String(matched.length), detail: color ? `${color} filter` : undefined },
      ...[...colorCounts.entries()].slice(0, 3).map(([c, n]) => ({
        label: c.startsWith("#") ? "Custom" : c[0].toUpperCase() + c.slice(1),
        value: String(n),
      })),
    ];

    const shown = matched.slice(0, 8);
    const citations: AssistantCitation[] = shown.map((h, i) => ({
      n: i + 1,
      documentId: h.documentId,
      documentTitle: h.documentTitle,
      format: h.documentFormat,
      locator: h.locator,
      label: formatCitationLabel(h.documentFormat, h.locator, h.label),
      excerpt: h.text.slice(0, 280),
      highlightId: h.id,
    }));
    const bullets: AssistantBullet[] = shown.map((h, i) => ({
      text: `“${h.text.slice(0, 220)}${h.text.length > 220 ? "…" : ""}”${h.comment ? ` — Note: ${h.comment}` : ""}`,
      citation: i + 1,
    }));
    const lead = matched.length
      ? `Showing ${shown.length} of ${matched.length} ${color ? `${color} ` : ""}${matched.length === 1 ? "highlight" : "highlights"}${targetDoc ? ` in “${targetDoc.title}”` : ""}${topic ? ` about “${topic}”` : ""}.`
      : `No ${color ? `${color} ` : ""}highlights found${targetDoc ? ` in “${targetDoc.title}”` : ""}${topic ? ` matching “${topic}”` : ""}.`;

    return {
      intent: "highlights_notes",
      title: color ? `${color[0].toUpperCase() + color.slice(1)} highlights` : "Highlights",
      lead,
      metrics: matched.length ? metrics : undefined,
      bullets,
      citations,
      trace: {
        rule: "Highlights Lookup",
        summary: `${matched.length} matched`,
        steps: [
          { label: "Total scanned", detail: String(allHl.length) },
          ...(color ? [{ label: "Colour", detail: color }] : []),
          ...(topic ? [{ label: "Topic", detail: topic }] : []),
        ],
        elapsedMs: 0,
      },
      copyText: buildCopyMarkdown("Highlights", lead, bullets, citations),
      noteTitle: targetDoc ? `Highlights — ${targetDoc.title}` : "Highlights summary",
      noteBody: buildCopyMarkdown("Highlights", lead, bullets, citations),
    };
  }

  // ── EXTRACTIVE SUMMARY / RECAP ───────────────────────────────────────────
  if (intent.kind === "summarize") {
    if (!targetDoc) return noBookSelectedResponse("Extractive Summary", documents, intent.target === "recap" ? "Recap" : "Summarize");
    if (targetDoc.textSource === "none") return ocrRequiredResponse(targetDoc, "Extractive Summary");

    const slice = evidence.textSlice;
    const chunks = slice?.chunks ?? [];
    if ((intent.target === "recap" || intent.target === "chapter" || intent.target === "page") && !chunks.length) {
      return scopedTextUnavailableResponse("summarize", intent.target, targetDoc, evidence);
    }
    const maxPoints = intent.maxPoints ?? (intent.target === "page" ? 3 : intent.target === "book" ? 6 : 5);
    const titleHint = evidence.chapterTitle ?? targetDoc.title;
    const points = summarizeExtractive(chunks, { maxSentences: maxPoints, titleHint });
    const fullSliceText = chunks.map((c) => c.text).join("\n\n");
    const keywords = extractKeywords(fullSliceText, 6);

    const headingByTarget: Record<SummarizeTarget, string> = {
      chapter: evidence.chapterTitle ? `Chapter summary · ${evidence.chapterTitle}` : "Chapter summary",
      page: evidence.chapterTitle ? `Page summary · ${evidence.chapterTitle}` : "Current page summary",
      recap: evidence.chapterTitle ? `Recap so far · ${evidence.chapterTitle}` : "Recap so far",
      book: `Book overview · ${targetDoc.title}`,
      highlights: "Highlights summary",
      notes: "Notes summary",
    };
    const title = headingByTarget[intent.target];

    if (!points.length) {
      const lead = !targetDoc.textIndexed
        ? `“${targetDoc.title}” is still being indexed. Try again in a moment once text extraction finishes.`
        : `There isn't enough prose text in this range of “${targetDoc.title}” to extract key sentences.`;
      return {
        intent: "summarize",
        title,
        lead,
        citations: [],
        trace: {
          rule: "Extractive Summary",
          summary: `${chunks.length} chunks · 0 key sentences`,
          steps: [{ label: "Document", detail: targetDoc.title }],
          elapsedMs: 0,
        },
        copyText: lead,
      };
    }

    const citations: AssistantCitation[] = points.map((p, i) => ({
      n: i + 1,
      documentId: targetDoc.id,
      documentTitle: targetDoc.title,
      format: targetDoc.format,
      locator: p.locator,
      label: formatCitationLabel(targetDoc.format, p.locator, p.label),
      excerpt: p.text,
    }));
    const bullets: AssistantBullet[] = points.map((p, i) => ({ text: p.text, citation: i + 1 }));

    const wordsInScope = slice?.sliceWords ?? tokenize(fullSliceText).length;
    const estSec = wordsInScope > 0 ? Math.max(30, Math.round((wordsInScope / defaultWpm) * 60)) : 0;
    const metrics: AssistantMetric[] = [
      { label: "Key sentences", value: String(points.length), detail: "extractive · MMR" },
      { label: "Words analyzed", value: wordsInScope.toLocaleString() },
      ...(estSec > 0 ? [{ label: "Read time", value: formatDuration(estSec), detail: `at ${defaultWpm} WPM` }] : []),
    ];

    const position = scope.kind === "library" ? "last saved" : "current";
    const unit = targetDoc.format === "pptx" ? "slide" : targetDoc.format === "pdf" || targetDoc.format === "cbz" ? "page" : null;
    const lead =
      intent.target === "recap"
        ? unit
          ? `This recap of "${targetDoc.title}" includes the full ${unit} at your ${position} reading position.`
          : `This recap of "${targetDoc.title}" uses text before your ${position} reading position.`
        : intent.target === "book"
          ? `${targetDoc.author ? `By ${targetDoc.author} · ` : ""}${points.length} representative passages sampled across “${targetDoc.title}”:`
          : `${points.length} key sentences extracted from ${evidence.chapterTitle ? `“${evidence.chapterTitle}”` : `“${targetDoc.title}”`}:`;

    const actions: AssistantAction[] =
      scope.kind === "library" ? [{ kind: "open_book", documentId: targetDoc.id, label: `Open ${targetDoc.title}` }] : [];

    return {
      intent: "summarize",
      title,
      lead,
      bullets,
      metrics,
      citations,
      terms: keywords,
      actions: actions.length ? actions : undefined,
      englishWarning,
      note:
        intent.target === "book" && slice?.truncated
          ? `Sampled ${chunks.length} of ${slice.totalChunks} indexed sections evenly across the book.`
          : undefined,
      trace: {
        rule: intent.target === "recap" ? "Recap so far" : "Extractive Summary",
        summary: `${points.length} sentences · ${wordsInScope.toLocaleString()} words · TF-IDF + MMR`,
        steps: [
          { label: "Scope", detail: evidence.chapterTitle ?? targetDoc.title },
          { label: "Chunks read", detail: `${chunks.length} of ${slice?.totalChunks ?? chunks.length}` },
          { label: "Algorithm", detail: "TF-IDF sentence scoring + MMR redundancy suppression (λ = 0.75)" },
        ],
        elapsedMs: 0,
      },
      copyText: buildCopyMarkdown(title, lead, bullets, citations),
      noteTitle: title,
      noteBody: buildCopyMarkdown(title, lead, bullets, citations),
    };
  }

  // ── PASSAGE / BOOK ANALYSIS & READABILITY ────────────────────────────────
  if (intent.kind === "analyze") {
    if (!targetDoc) return noBookSelectedResponse("Text Analyzer", documents, "Analyze");
    if (targetDoc.textSource === "none") return ocrRequiredResponse(targetDoc, "Text Analyzer");

    const slice = evidence.textSlice;
    const chunks = slice?.chunks ?? [];
    if (intent.target !== "book" && !chunks.length) {
      return scopedTextUnavailableResponse("analyze", intent.target, targetDoc, evidence);
    }
    const text = chunks.map((c) => c.text).join("\n\n");
    const stats = analyzePassageMetrics(text, defaultWpm);
    const totalWords =
      intent.target === "book" ? Math.max(slice?.totalWords ?? 0, stats.words) : Math.max(slice?.sliceWords ?? 0, stats.words);
    const fullReadSec = totalWords > 0 ? Math.max(30, Math.round((totalWords / defaultWpm) * 60)) : 0;

    const metrics: AssistantMetric[] = [
      { label: "Words", value: totalWords.toLocaleString() },
      { label: "Read time", value: formatDuration(fullReadSec), detail: `at ${defaultWpm} WPM` },
      { label: "Readability", value: stats.readability.label, detail: `Ease ${stats.readability.fleschEase}/100` },
      { label: "Avg sentence", value: `${stats.avgSentenceWords} w`, detail: `${stats.lexicalDiversity}% unique` },
    ];
    const scopeName =
      intent.target === "book" ? `“${targetDoc.title}”` : evidence.chapterTitle ? `“${evidence.chapterTitle}”` : `this ${intent.target}`;
    const lead = `${scopeName} contains ${totalWords.toLocaleString()} words (${formatDuration(fullReadSec)} at ${defaultWpm} WPM) with ${stats.readability.label.toLowerCase()} readability.`;

    return {
      intent: "analyze",
      title: `Text analysis · ${intent.target === "book" ? targetDoc.title : (evidence.chapterTitle ?? intent.target)}`,
      lead,
      metrics,
      citations: [],
      terms: stats.keywords,
      englishWarning,
      trace: {
        rule: "Text Analyzer",
        summary: `${totalWords.toLocaleString()} words · ${stats.readability.label}`,
        steps: [
          { label: "Scope", detail: scopeName },
          { label: "Metrics", detail: "Exact word count, Flesch-Kincaid grade, lexical diversity, TF keywords" },
        ],
        elapsedMs: 0,
      },
      copyText: `${lead}\n${metrics.map((m) => `- ${m.label}: ${m.value}`).join("\n")}\nTop terms: ${stats.keywords.join(", ")}`,
      noteTitle: `Analysis — ${targetDoc.title}`,
      noteBody: `${lead}\n\n${metrics.map((m) => `- **${m.label}:** ${m.value}${m.detail ? ` (${m.detail})` : ""}`).join("\n")}\n\n**Top terms:** ${stats.keywords.join(", ")}`,
    };
  }

  // ── GROUNDED EXTRACTIVE Q&A (DEFAULT) ────────────────────────────────────
  if (targetDoc?.textSource === "none") return ocrRequiredResponse(targetDoc, "Extractive Q&A");

  const hits = evidence.passages ?? [];
  const ranked = scoreQuestionPassages(intent.query, intent.questionCue, hits, 8);
  if (!ranked.length) {
    const queryTerms = contentTokens(intent.query, true);
    const indexing = targetDoc && !targetDoc.textIndexed && targetDoc.format === "pdf";
    const lead = indexing
      ? `“${targetDoc.title}” is still being indexed for full-text search. Try again once indexing finishes.`
      : `No matching passages found${targetDoc ? ` in “${targetDoc.title}”` : " across your indexed library"} for those terms.`;
    const actions: AssistantAction[] = [];
    if (scope.kind === "book") {
      actions.push({ kind: "run_prompt", prompt: "Summarize this chapter", label: "Summarize this chapter" });
    }
    actions.push({ kind: "open_search", query: intent.query, label: "Try full library search" });
    return {
      intent: "qa",
      title: "No matching passages",
      lead,
      citations: [],
      actions,
      englishWarning,
      note: queryTerms.length
        ? `Searched keywords: ${queryTerms.slice(0, 8).join(", ")}. Try specific names, nouns, or exact phrases from the book.`
        : "Try asking with specific nouns, character names, or topics from the book.",
      trace: {
        rule: "Extractive Q&A",
        summary: `0 matches · ${hits.length} chunks scanned`,
        steps: [
          { label: "Keywords", detail: queryTerms.length ? queryTerms.join(", ") : "(none)" },
          { label: "Scope", detail: targetDoc ? targetDoc.title : `All indexed books (${documents.length})` },
        ],
        elapsedMs: 0,
      },
      copyText: lead,
    };
  }

  const citations: AssistantCitation[] = ranked.map((p, i) => ({
    n: i + 1,
    documentId: p.documentId,
    documentTitle: p.documentTitle,
    format: p.format,
    locator: p.locator,
    label: formatCitationLabel(p.format, p.locator, p.label),
    excerpt: p.excerpt,
    matchedTerms: p.matchedTerms,
  }));

  return passageAnswer(intent, citations, scope.kind === "library" && !targetDoc, targetDoc, hits.length, englishWarning);
}

export function passageAnswer(
  intent: Extract<AssistantIntent, { kind: "qa" }>,
  ranked: AssistantCitation[],
  acrossBooks: boolean,
  targetDoc: Document | null,
  hitCount: number | null,
  englishWarning?: boolean,
): AssistantResponse {
  const queryTerms = contentTokens(intent.query, true);
  const citations = ranked.slice(0, 4).map((c, i) => ({ ...c, n: i + 1 }));
  const top = citations[0];
  const rest = citations.slice(1);
  const bullets: AssistantBullet[] = rest.map((c) => ({
    text: `${acrossBooks ? `${c.documentTitle}: ` : ""}“${c.excerpt}”`,
    citation: c.n,
  }));
  const lead = `“${top.excerpt}”`;
  const title =
    hitCount === null
      ? "More matching passages"
      : acrossBooks
        ? `Best match in ${top.documentTitle} · ${top.label}`
        : `Best match in ${top.label}`;

  return {
    intent: "qa",
    title,
    lead,
    bullets: bullets.length ? bullets : undefined,
    citations,
    morePassages: ranked.length > 4 ? ranked.slice(4) : undefined,
    englishWarning,
    note:
      !targetDoc?.textIndexed && targetDoc?.format === "pdf"
        ? "PDF indexing is still running — more matches may appear shortly."
        : undefined,
    trace: {
      rule: "Extractive Q&A",
      summary: `${citations.length} grounded ${citations.length === 1 ? "passage" : "passages"} · ${hitCount === null ? "previous search" : hitCount + " FTS5 chunks"}`,
      steps: [
        { label: "Scope", detail: targetDoc ? targetDoc.title : "All indexed books" },
        { label: "Keywords", detail: queryTerms.slice(0, 8).join(", ") || intent.query },
        ...(intent.questionCue ? [{ label: "Question cue", detail: intent.questionCue.replace("_", " ") }] : []),
        { label: "Ranking", detail: "FTS5 BM25 + phrase/coverage/proximity sentence scoring" },
      ],
      elapsedMs: 0,
    },
    copyText: buildCopyMarkdown(title, `${lead} [1]`, bullets, citations),
    noteTitle: `Q: ${intent.query.slice(0, 56)}`,
    noteBody: buildCopyMarkdown(`Q: ${intent.query}`, `${lead} [1]`, bullets, citations),
  };
}

/** Synchronous deterministic passage analyzer for the Reader's Inspect selection popover. */
export function analyzeSelection(text: string, opts: { wpm: number; docTitle?: string; docLanguage?: string | null }): SelectionAnalysis {
  const clean = text.trim();
  const metrics = analyzePassageMetrics(clean, opts.wpm);
  const keySentences =
    metrics.sentences >= 3
      ? summarizeExtractive([{ locator: "selection", label: null, text: clean }], { maxSentences: 2 }).map((p) => p.text)
      : [];
  const englishWarning = isLikelyNonEnglish(clean, opts.docLanguage);
  const summaryLine = `${metrics.words} words · ${metrics.sentences} ${metrics.sentences === 1 ? "sentence" : "sentences"} · ~${metrics.readLabel} · ${metrics.readability.label}`;
  const copyLines = [summaryLine];
  if (keySentences.length) {
    copyLines.push("", "Key takeaways:", ...keySentences.map((s) => `- ${s}`));
  }
  if (metrics.keywords.length) {
    copyLines.push("", `Key terms: ${metrics.keywords.slice(0, 6).join(", ")}`);
  }
  const noteBody = `> ${clean.replace(/\n+/g, " ")}\n\n${copyLines.join("\n")}`;
  return {
    words: metrics.words,
    uniqueWords: metrics.uniqueWords,
    sentences: metrics.sentences,
    avgSentenceWords: metrics.avgSentenceWords,
    readSeconds: metrics.readSeconds,
    readLabel: metrics.readLabel,
    readabilityGrade: metrics.readability.gradeLevel,
    readabilityLabel: metrics.readability.label,
    keySentences,
    keywords: metrics.keywords.slice(0, 6),
    englishWarning,
    copyText: copyLines.join("\n"),
    noteTitle: opts.docTitle ? `Passage notes — ${opts.docTitle}` : "Passage notes",
    noteBody,
  };
}
