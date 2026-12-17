// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { firstVisibleCharacter } from "./epubPosition";

function at(node: Node, offset: number) {
  const range = document.createRange();
  range.setStart(node, offset);
  return range;
}

describe("firstVisibleCharacter", () => {
  it("skips the space that ends a line", () => {
    document.body.innerHTML = "<p>four times five is twelve, and four times six</p>";
    const text = document.querySelector("p")!.firstChild!;
    const start = text.textContent!.indexOf(" and");
    const found = firstVisibleCharacter(at(text, start))!;
    expect(found.toString()).toBe("a");
    expect(found.startOffset).toBe(start + 1);
  });

  it("continues into the next text node when the rest of this one is blank", () => {
    document.body.innerHTML = "<p>end of a line   </p>\n  <p>Next paragraph</p>";
    const text = document.querySelector("p")!.firstChild!;
    expect(firstVisibleCharacter(at(text, "end of a line".length))!.toString()).toBe("N");
  });

  it("starts inside an element boundary", () => {
    document.body.innerHTML = "<div><p> Alice</p></div>";
    const div = document.querySelector("div")!;
    expect(firstVisibleCharacter(at(div, 0))!.toString()).toBe("A");
  });

  it("returns null when nothing visible follows", () => {
    document.body.innerHTML = "<p>The end.</p><p>   </p>";
    const blank = document.querySelectorAll("p")[1].firstChild!;
    expect(firstVisibleCharacter(at(blank, 0))).toBeNull();
  });
});
