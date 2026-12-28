export interface ReadAloudSentence {
  text: string;
  /** UTF-16 offsets into the source text, before whitespace is collapsed for speech. */
  start: number;
  end: number;
}

const PARAGRAPH_BREAK = /(?:\r\n|\r(?!\n)|\n)[^\S\r\n]*(?:\r\n|\r|\n)|\u2029/g;
const SENTENCE_END = /[.!?…؟۔。！？]+[\p{Pe}\p{Pf}"']*(?=\s|$)|[.!?…]*[؟۔。！？][.!?…؟۔。！？]*[\p{Pe}\p{Pf}"']*/gu;
const ABBREVIATION =
  /(?:^|\s)(?:Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|Mme|Mlle|Nr|Abb|bzw|usw|etc|e\.g|i\.e|z\.\s*B|d\.\s*h|u\.\s*a|p\.\s*ex|[zdup]|\p{Lu})\.$/u;
export const hasSpeechText = (text: string) => /[\p{L}\p{N}]/u.test(text);

function sentenceSegmenter(language?: string): Intl.Segmenter | undefined {
  if (typeof Intl.Segmenter !== "function") return undefined;
  try {
    return new Intl.Segmenter(language, { granularity: "sentence" });
  } catch {
    return undefined;
  }
}

function* sentenceEnds(paragraph: string, segmenter?: Intl.Segmenter): Iterable<number> {
  if (segmenter) {
    for (const { index, segment } of segmenter.segment(paragraph)) yield index + segment.length;
    return;
  }
  for (const match of paragraph.matchAll(SENTENCE_END)) yield match.index + match[0].length;
  yield paragraph.length;
}

export function segmentSentences(text: string, language?: string): ReadAloudSentence[] {
  const segmenter = sentenceSegmenter(language);
  const sentences: ReadAloudSentence[] = [];
  let paragraphStart = 0;

  const segmentParagraph = (paragraphEnd: number) => {
    // Keep soft line wraps inside sentences while preserving offsets for the reader highlight.
    const paragraph = text.slice(paragraphStart, paragraphEnd).replace(/[\r\n\u2028]/g, " ");
    let start = 0;
    for (const end of sentenceEnds(paragraph, segmenter)) {
      const fragment = paragraph.slice(start, end);
      const trimmed = fragment.trim();
      if (end < paragraph.length && ABBREVIATION.test(trimmed)) continue;
      if (hasSpeechText(trimmed)) {
        const offset = paragraphStart + start + fragment.length - fragment.trimStart().length;
        sentences.push({ text: trimmed.replace(/\s+/gu, " "), start: offset, end: offset + trimmed.length });
      }
      start = end;
    }
  };

  for (const separator of text.matchAll(PARAGRAPH_BREAK)) {
    segmentParagraph(separator.index);
    paragraphStart = separator.index + separator[0].length;
  }
  segmentParagraph(text.length);
  return sentences;
}
