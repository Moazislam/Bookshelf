import { segmentSentences } from "@/features/readAloud/sentences";
import type { DocumentTextChunk, PassageHit } from "@/types";
import type { QuestionCue } from "./types";

export const ENGLISH_STOP_WORDS = new Set([
  "a",
  "about",
  "above",
  "across",
  "after",
  "again",
  "against",
  "all",
  "along",
  "also",
  "am",
  "an",
  "and",
  "any",
  "are",
  "around",
  "as",
  "at",
  "away",
  "back",
  "be",
  "because",
  "been",
  "before",
  "behind",
  "being",
  "below",
  "beside",
  "between",
  "beyond",
  "both",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "doing",
  "down",
  "during",
  "each",
  "few",
  "for",
  "from",
  "further",
  "had",
  "has",
  "have",
  "having",
  "he",
  "her",
  "here",
  "hers",
  "herself",
  "him",
  "himself",
  "his",
  "how",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "itself",
  "just",
  "may",
  "me",
  "might",
  "more",
  "most",
  "must",
  "my",
  "myself",
  "near",
  "no",
  "nor",
  "not",
  "now",
  "of",
  "off",
  "on",
  "once",
  "only",
  "or",
  "other",
  "our",
  "ours",
  "ourselves",
  "out",
  "over",
  "own",
  "same",
  "shall",
  "she",
  "should",
  "so",
  "some",
  "such",
  "than",
  "that",
  "the",
  "their",
  "theirs",
  "them",
  "themselves",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "to",
  "too",
  "toward",
  "towards",
  "under",
  "until",
  "up",
  "upon",
  "very",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "while",
  "who",
  "whom",
  "whose",
  "why",
  "will",
  "with",
  "within",
  "without",
  "would",
  "you",
  "your",
  "yours",
  "yourself",
  "yourselves",
]);

const QUERY_FILLER_WORDS = new Set([
  "book",
  "chapter",
  "document",
  "explain",
  "find",
  "give",
  "happen",
  "happened",
  "happens",
  "mention",
  "mentioned",
  "mentions",
  "page",
  "pages",
  "passage",
  "please",
  "say",
  "says",
  "section",
  "show",
  "tell",
  "text",
]);

const WORD_RE = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;
const LETTER_RE = /\p{L}/gu;
const LATIN_RE = /\p{Script=Latin}/gu;

export function tokenize(text: string): string[] {
  const matches = text.match(WORD_RE);
  return matches ? matches.map((w) => w.toLowerCase()) : [];
}

/** Deterministic lightweight English suffix normalizer with strict length guards. */
export function stemEnglish(word: string): string {
  const w = word.toLowerCase().replace(/^['’-]+|['’-]+$/g, "");
  if (w.length <= 3 || !/^[a-z]+$/.test(w)) return w;
  if (w.endsWith("ies") && w.length > 4) return w.slice(0, -3) + "y";
  if (w.endsWith("sses") && w.length > 5) return w.slice(0, -2);
  if (w.endsWith("ing") && w.length > 5) {
    const base = w.slice(0, -3);
    return base.length >= 3 && base[base.length - 1] === base[base.length - 2] ? base.slice(0, -1) : base;
  }
  if (w.endsWith("ied") && w.length > 4) return w.slice(0, -3) + "y";
  if (w.endsWith("ed") && w.length > 4) {
    const base = w.slice(0, -2);
    return base.length >= 3 && base[base.length - 1] === base[base.length - 2] ? base.slice(0, -1) : base;
  }
  if (w.endsWith("ly") && w.length > 5) return w.slice(0, -2);
  if (w.endsWith("ment") && w.length > 6) return w.slice(0, -4);
  if (w.endsWith("ness") && w.length > 6) return w.slice(0, -4);
  if (w.endsWith("es") && w.length > 4 && /(?:s|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us") && !w.endsWith("is") && w.length > 3) return w.slice(0, -1);
  return w;
}

export function contentTokens(text: string, stripQueryFillers = false): string[] {
  return filterTokens(tokenize(text), stripQueryFillers);
}

function filterTokens(tokens: string[], stripQueryFillers = false) {
  return tokens
    .filter((t) => {
      if (t.length < 2) return false;
      if (/^\d+$/.test(t)) return true;
      if (ENGLISH_STOP_WORDS.has(t)) return false;
      if (stripQueryFillers && QUERY_FILLER_WORDS.has(t)) return false;
      return true;
    })
    .map(stemEnglish);
}

export function countSyllables(word: string): number {
  const clean = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!clean) return 0;
  if (clean.length <= 3) return 1;
  let trimmed = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "");
  trimmed = trimmed.replace(/^y/, "");
  const groups = trimmed.match(/[aeiouy]{1,2}/g);
  const count = groups ? groups.length : 1;
  return Math.max(1, count);
}

export interface ReadabilityResult {
  fleschEase: number;
  gradeLevel: number;
  label: string;
}

export function computeReadability(text: string): ReadabilityResult {
  const words = tokenize(text).filter((w) => /[a-z]/i.test(w));
  const sentences = segmentSentences(text, "en");
  const wordCount = Math.max(1, words.length);
  const sentenceCount = Math.max(1, sentences.length);
  let syllables = 0;
  for (const w of words) syllables += Math.max(1, countSyllables(w));

  const wordsPerSentence = wordCount / sentenceCount;
  const syllablesPerWord = syllables / wordCount;
  const rawEase = 206.835 - 1.015 * wordsPerSentence - 84.6 * syllablesPerWord;
  const fleschEase = Math.round(Math.max(0, Math.min(100, rawEase)));
  const rawGrade = 0.39 * wordsPerSentence + 11.8 * syllablesPerWord - 15.59;
  const gradeLevel = Number(Math.max(1, Math.min(18, rawGrade)).toFixed(1));

  let band = "Standard";
  if (gradeLevel <= 6) band = "Easy";
  else if (gradeLevel <= 8.5) band = "Plain";
  else if (gradeLevel <= 11.5) band = "Standard";
  else if (gradeLevel <= 14.5) band = "College";
  else band = "Academic";

  return { fleschEase, gradeLevel, label: `${band} · Grade ${Math.round(gradeLevel)}` };
}

export function extractKeywords(text: string, limit = 8): string[] {
  const matches = text.match(WORD_RE) ?? [];
  const counts = new Map<string, { count: number; display: string; proper: number }>();
  for (const raw of matches) {
    const clean = raw.replace(/^['’-]+|['’-]+$/g, "");
    const lower = clean.toLowerCase();
    if (lower.length < 3 || /^\d+$/.test(lower) || ENGLISH_STOP_WORDS.has(lower)) continue;
    const stem = stemEnglish(lower);
    const entry = counts.get(stem);
    const isProper = /^[A-Z][a-z]/.test(clean) ? 1 : 0;
    if (entry) {
      entry.count += 1;
      entry.proper += isProper;
      if (clean.length < entry.display.length && !isProper) entry.display = clean.toLowerCase();
      if (entry.proper >= entry.count / 2 && isProper) entry.display = clean;
    } else {
      counts.set(stem, { count: 1, display: isProper ? clean : lower, proper: isProper });
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1].count - a[1].count || b[1].display.length - a[1].display.length || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([, v]) => v.display);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const item of a) {
    if (b.has(item)) inter++;
  }
  return inter / (a.size + b.size - inter);
}

function isNoisySentence(sentence: string, wordCount: number): boolean {
  if (wordCount < 6 || wordCount > 90) return true;
  if (/\.{4,}|_{4,}|-{4,}/.test(sentence)) return true;
  if (/^https?:\/\//i.test(sentence)) return true;
  const letters = (sentence.match(LETTER_RE) ?? []).length;
  if (letters < sentence.length * 0.45) return true;
  // Reject mostly ALL-CAPS running headers
  const upper = (sentence.match(/[A-Z]/g) ?? []).length;
  if (letters > 12 && upper / letters > 0.85) return true;
  return false;
}

export interface ExtractedSummaryPoint {
  text: string;
  locator: string;
  label: string | null;
  chunkIndex: number;
  sentenceIndex: number;
  score: number;
}

export function summarizeExtractive(
  chunks: DocumentTextChunk[],
  opts: { maxSentences?: number; titleHint?: string } = {},
): ExtractedSummaryPoint[] {
  const maxSentences = opts.maxSentences ?? 5;
  const titleTerms = new Set(opts.titleHint ? contentTokens(opts.titleHint) : []);

  interface Candidate {
    text: string;
    locator: string;
    label: string | null;
    chunkIndex: number;
    sentenceIndex: number;
    tokens: string[];
    tokenSet: Set<string>;
    wordCount: number;
    score: number;
  }

  const candidates: Candidate[] = [];
  const df = new Map<string, number>();

  chunks.forEach((chunk, chunkIndex) => {
    const sentences = segmentSentences(chunk.text, "en");
    sentences.forEach((s, sentenceIndex) => {
      const cleaned = s.text.trim();
      const words = tokenize(cleaned);
      if (isNoisySentence(cleaned, words.length)) return;
      const tokens = filterTokens(words);
      if (tokens.length < 3) return;
      const tokenSet = new Set(tokens);
      for (const term of tokenSet) df.set(term, (df.get(term) ?? 0) + 1);
      candidates.push({
        text: cleaned,
        locator: chunk.locator,
        label: chunk.label,
        chunkIndex,
        sentenceIndex,
        tokens,
        tokenSet,
        wordCount: words.length,
        score: 0,
      });
    });
  });

  // Fallback if every sentence was short (e.g., slide deck or poem)
  if (!candidates.length) {
    chunks.forEach((chunk, chunkIndex) => {
      const sentences = segmentSentences(chunk.text, "en");
      sentences.forEach((s, sentenceIndex) => {
        const cleaned = s.text.trim();
        const tokens = contentTokens(cleaned);
        if (cleaned.length < 18 || !tokens.length) return;
        const tokenSet = new Set(tokens);
        for (const term of tokenSet) df.set(term, (df.get(term) ?? 0) + 1);
        candidates.push({
          text: cleaned,
          locator: chunk.locator,
          label: chunk.label,
          chunkIndex,
          sentenceIndex,
          tokens,
          tokenSet,
          wordCount: tokenize(cleaned).length,
          score: 0,
        });
      });
    });
  }

  if (!candidates.length) return [];

  const n = candidates.length;
  for (const c of candidates) {
    let tfidfSum = 0;
    for (const t of c.tokens) {
      const idf = Math.log((n + 1) / ((df.get(t) ?? 0) + 1)) + 1;
      tfidfSum += idf;
    }
    // Length-normalized importance
    const base = tfidfSum / Math.sqrt(c.tokens.length);
    // Lead sentences at the start of a section carry strong topic signal
    const leadBoost = c.sentenceIndex === 0 ? 0.35 : c.sentenceIndex === 1 ? 0.18 : 0;
    // Title / chapter heading alignment
    let titleOverlap = 0;
    if (titleTerms.size) {
      let hits = 0;
      for (const t of titleTerms) {
        if (c.tokenSet.has(t)) hits++;
      }
      titleOverlap = (hits / titleTerms.size) * 0.4;
    }
    // Length sweet-spot peaks between 12 and 30 words
    const idealDist = Math.abs(c.wordCount - 20) / 25;
    const lengthFactor = Math.max(0.55, 1.15 - idealDist * 0.35);
    c.score = (base + leadBoost + titleOverlap) * lengthFactor;
  }

  const maxScore = candidates.reduce((max, c) => Math.max(c.score, max), 1);
  for (const c of candidates) c.score /= maxScore;

  // MMR greedy selection for diversity
  const selected: Candidate[] = [];
  const used = new Set<number>();
  const lambda = 0.75;
  // Update each candidate only against the newest pick. Earlier pairwise scores do not change.
  const similarity = new Float64Array(candidates.length);

  while (selected.length < maxSentences && selected.length < candidates.length) {
    let bestIdx = -1;
    let bestMmr = -Infinity;
    for (let i = 0; i < candidates.length; i++) {
      if (used.has(i)) continue;
      const cand = candidates[i];
      const newest = selected.at(-1);
      if (newest) similarity[i] = Math.max(similarity[i], jaccard(cand.tokenSet, newest.tokenSet));
      const maxSim = similarity[i];
      if (maxSim > 0.55) {
        used.add(i);
        continue;
      }
      const mmr = lambda * cand.score - (1 - lambda) * maxSim;
      if (mmr > bestMmr) {
        bestMmr = mmr;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;
    used.add(bestIdx);
    selected.push(candidates[bestIdx]);
  }

  // Restore chronological reading order
  return selected
    .sort((a, b) => a.chunkIndex - b.chunkIndex || a.sentenceIndex - b.sentenceIndex)
    .map(({ text, locator, label, chunkIndex, sentenceIndex, score }) => ({
      text,
      locator,
      label,
      chunkIndex,
      sentenceIndex,
      score,
    }));
}

export interface RankedPassage {
  documentId: string;
  documentTitle: string;
  format: PassageHit["format"];
  locator: string;
  label: string | null;
  excerpt: string;
  matchedTerms: string[];
  score: number;
}

const DATE_CUE_RE =
  /\b(?:\d{4}|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|(?:january|february|march|april|may|june|july|august|september|october|november|december)|century|year|years|day|days|morning|night|winter|summer|spring|autumn)\b/i;
const NUMBER_CUE_RE = /\b(?:\d[\d,.]*|hundred|thousand|million|billion|dozen|percent|%)\b/i;
const WHERE_CUE_RE = /\b(?:in|at|near|on|from|toward|towards|across|beyond)\s+[A-Z][a-z]{2,}\b/;
const WHO_CUE_RE = /(?:\s|^["“]?)[A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?\b/;

function matchesQuestionCue(cue: QuestionCue | undefined, text: string): boolean {
  if (!cue) return false;
  switch (cue) {
    case "when":
      return DATE_CUE_RE.test(text);
    case "how_many":
      return NUMBER_CUE_RE.test(text);
    case "where":
      return WHERE_CUE_RE.test(text);
    case "who": {
      // Check mid-sentence proper nouns so the first capitalized word doesn't always match
      const afterStart = text.slice(Math.min(text.length, 6));
      return WHO_CUE_RE.test(afterStart);
    }
    case "why":
      return /\b(?:because|since|therefore|so that|in order to|reason|caused|due to)\b/i.test(text);
    default:
      return false;
  }
}

const pastVerbs = new Map(
  Object.entries({
    heard: "hear",
    saw: "see",
    went: "go",
    gone: "go",
    found: "find",
    told: "tell",
    said: "say",
    gave: "give",
    left: "leave",
    wrote: "write",
    written: "write",
    took: "take",
    brought: "bring",
    met: "meet",
    began: "begin",
    came: "come",
    knew: "know",
  }),
);
function questionStem(word: string) {
  return pastVerbs.get(word) ?? stemEnglish(word);
}

export function scoreQuestionPassages(
  query: string,
  questionCue: QuestionCue | undefined,
  hits: PassageHit[],
  maxResults = 4,
): RankedPassage[] {
  if (!hits.length) return [];
  const rawQueryTokens = tokenize(query).filter((t) => t.length >= 2 && !ENGLISH_STOP_WORDS.has(t) && !QUERY_FILLER_WORDS.has(t));
  const fallbackRaw = rawQueryTokens.length ? rawQueryTokens : tokenize(query).filter((t) => t.length >= 2);
  const queryStems = [...new Set(fallbackRaw.map(questionStem))];
  if (!queryStems.length) return [];
  const queryStemSet = new Set(queryStems);
  const phrase = fallbackRaw.length >= 2 ? fallbackRaw.join(" ") : null;

  // Normalize FTS5 bm25 scores (more negative = better) into [0, 1]
  const scores = hits.map((h) => h.score);
  const bestBm25 = Math.min(...scores);
  const worstBm25 = Math.max(...scores);
  const bm25Span = Math.max(0.0001, worstBm25 - bestBm25);

  interface WindowCandidate {
    hit: PassageHit;
    excerpt: string;
    tokenSet: Set<string>;
    matchedTerms: string[];
    coverage: number;
    score: number;
  }

  const candidates: WindowCandidate[] = [];
  const df = new Map<string, number>();

  for (const hit of hits) {
    const sentences = segmentSentences(hit.text, "en");
    const list = sentences.length ? sentences.map((s) => s.text.trim()).filter(Boolean) : [hit.text.slice(0, 420).trim()];
    const bm25Norm = hits.length === 1 ? 1 : (worstBm25 - hit.score) / bm25Span;

    for (let i = 0; i < list.length; i++) {
      const s1 = list[i];
      const next = list[i + 1];
      // Combine with adjacent sentence when short to provide grounded context
      const excerpt = next && s1.length < 64 && s1.length + next.length <= 360 ? `${s1} ${next}` : s1.slice(0, 420);
      const rawWords = tokenize(excerpt);
      const stems = rawWords.map(questionStem);

      const matchedStems = new Set<string>();
      const matchedSurface = new Set<string>();
      const positions: number[] = [];

      stems.forEach((st, idx) => {
        if (queryStemSet.has(st)) {
          matchedStems.add(st);
          matchedSurface.add(rawWords[idx]);
          positions.push(idx);
        }
      });
      if (!matchedStems.size) continue;

      for (const st of matchedStems) df.set(st, (df.get(st) ?? 0) + 1);

      const coverage = matchedStems.size / queryStems.length;
      const lowerExcerpt = excerpt.toLowerCase();
      const phraseBonus = phrase && lowerExcerpt.includes(phrase) ? 2.6 : 0;
      const span = positions.length >= 2 ? positions[positions.length - 1] - positions[0] + 1 : 1;
      const proximity = positions.length >= 2 ? Math.min(1, matchedStems.size / span) : 0.4;
      const cueBonus = matchesQuestionCue(questionCue, excerpt) ? 0.75 : 0;
      const lengthPenalty = excerpt.length < 28 ? -0.5 : 0;

      candidates.push({
        hit,
        excerpt,
        tokenSet: new Set(stems),
        matchedTerms: [...matchedSurface],
        coverage,
        score: coverage * 3.2 + phraseBonus + proximity * 0.9 + cueBonus + bm25Norm * 0.8 + lengthPenalty,
      });
    }
  }

  // Add mild IDF tie-breaker for rarer matched query terms
  const totalCand = Math.max(1, candidates.length);
  for (const c of candidates) {
    let rarity = 0;
    for (const term of c.matchedTerms) {
      const st = questionStem(term);
      rarity += Math.log((totalCand + 1) / ((df.get(st) ?? 0) + 1));
    }
    c.score += Math.min(1.5, rarity * 0.25);
  }

  candidates.sort((a, b) => b.score - a.score);

  const picked: RankedPassage[] = [];
  const pickedSets: Set<string>[] = [];
  const perLocatorCount = new Map<string, number>();

  const fullMatch = candidates.some((c) => c.coverage === 1);
  for (const c of candidates) {
    if (picked.length >= maxResults) break;
    // When an exact answer exists, avoid padding it with unrelated mentions of just the name.
    if (fullMatch && c.coverage <= 0.5) continue;
    if (
      picked.some(
        (p) =>
          p.documentId === c.hit.documentId &&
          p.locator === c.hit.locator &&
          (p.excerpt.includes(c.excerpt) || c.excerpt.includes(p.excerpt)),
      )
    )
      continue;
    const locKey = `${c.hit.documentId}::${c.hit.locator}`;
    if ((perLocatorCount.get(locKey) ?? 0) >= 2) continue;
    if (pickedSets.some((s) => jaccard(s, c.tokenSet) > 0.6)) continue;

    pickedSets.push(c.tokenSet);
    perLocatorCount.set(locKey, (perLocatorCount.get(locKey) ?? 0) + 1);
    picked.push({
      documentId: c.hit.documentId,
      documentTitle: c.hit.documentTitle,
      format: c.hit.format,
      locator: c.hit.locator,
      label: c.hit.label,
      excerpt: c.excerpt,
      matchedTerms: c.matchedTerms,
      score: c.score,
    });
  }

  return picked;
}

export function isLikelyNonEnglish(text: string, docLanguage?: string | null): boolean {
  const lang = docLanguage?.trim().toLowerCase();
  if (lang && !lang.startsWith("en") && /^[a-z]{2,3}(?:[-_][a-z0-9]+)*$/.test(lang)) return true;
  const letters = (text.match(LETTER_RE) ?? []).length;
  if (letters < 8) return false;
  const latin = (text.match(LATIN_RE) ?? []).length;
  return latin / letters < 0.7;
}

/** Split text into plain/highlighted segments for safe React rendering (no HTML injection). */
export function highlightTextParts(text: string, terms: string[]): { text: string; hit: boolean }[] {
  const clean = [...new Set(terms.map((t) => t.trim()).filter((t) => t.length >= 2))].sort((a, b) => b.length - a.length);
  if (!clean.length) return [{ text, hit: false }];
  const escaped = clean.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`\\b(${escaped.join("|")})\\b`, "gi");
  const out: { text: string; hit: boolean }[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    if (match.index > last) out.push({ text: text.slice(last, match.index), hit: false });
    out.push({ text: match[0], hit: true });
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false });
  return out;
}
