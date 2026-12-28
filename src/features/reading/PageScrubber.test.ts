import { describe, expect, it } from "vitest";
import { chapterPageTicks } from "./PageScrubber";
import type { TocItem } from "./store";

function chapter(locator: string | null, children: TocItem[] = []): TocItem {
  return { label: "", locator, children };
}

describe("chapterPageTicks", () => {
  it("uses page starts on the progress bar and aligns the first and last pages with the scrubber", () => {
    expect(chapterPageTicks([chapter("1"), chapter("2"), chapter("5")], 5)).toEqual([
      { page: 1, progress: 0, scrubber: 0 },
      { page: 2, progress: 0.2, scrubber: 0.25 },
      { page: 5, progress: 0.8, scrubber: 1 },
    ]);
  });

  it("keeps valid nested targets and skips duplicates and unresolved destinations", () => {
    expect(
      chapterPageTicks(
        [chapter("4", [chapter(null, [chapter("2")]), chapter("4")]), chapter("0"), chapter("6"), chapter("2.5"), chapter("chapter.xhtml")],
        5,
      ).map(({ page }) => page),
    ).toEqual([2, 4]);
  });

  it("handles a one-page document", () => {
    expect(chapterPageTicks([chapter("1")], 1)).toEqual([{ page: 1, progress: 0, scrubber: 0 }]);
  });
});
