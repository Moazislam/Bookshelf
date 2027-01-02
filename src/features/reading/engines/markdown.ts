import { marked } from "marked";
import DOMPurify from "dompurify";

/** Reader carets and assistant citations both count UTF-16 units in this rendered text. */
export function renderMarkdown(source: string) {
  return DOMPurify.sanitize(marked.parse(source, { async: false, gfm: true }));
}
