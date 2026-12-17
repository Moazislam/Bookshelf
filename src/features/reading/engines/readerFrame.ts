import type { PendingSelection } from "../store";

export interface ReaderFrameDoubleClick {
  x: number;
  y: number;
  selection: PendingSelection;
}

export function parentFrameRect(rect: DOMRect, doc: Document) {
  const frame = doc.defaultView?.frameElement?.getBoundingClientRect();
  return frame ? new DOMRect(rect.left + frame.left, rect.top + frame.top, rect.width, rect.height) : rect;
}

/** Copy only the bundled reading fonts, resolving URLs against their app stylesheet. */
export function readingFontFaceCss() {
  const out: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of Array.from(rules)) {
      if (
        rule.type === CSSRule.FONT_FACE_RULE &&
        /Literata|Source Serif|Inter/.test((rule as CSSFontFaceRule).style.getPropertyValue("font-family"))
      ) {
        const base = sheet.href ?? location.href;
        out.push(rule.cssText.replace(/url\((['"]?)([^'")]+)\1\)/g, (_m, _q, url) => `url("${new URL(url, base).href}")`));
      }
    }
  }
  return out.join("\n");
}
