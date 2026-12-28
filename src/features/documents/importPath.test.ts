import { expect, it } from "vitest";
import { describeImportPath } from "./importPath";
import { SUPPORTED_EXTENSIONS } from "./importer";

it("puts the file name first for Windows and POSIX paths", () => {
  expect(describeImportPath("C:\\Books\\كتاب جديد.PDF")).toEqual({ name: "كتاب جديد.PDF", location: "C:\\Books", format: "PDF" });
  expect(describeImportPath("/home/me/notes.markdown")).toEqual({ name: "notes.markdown", location: "/home/me", format: "Markdown" });
});

it("handles folders, drive roots and unknown types without guessing a format", () => {
  expect(describeImportPath("C:/Library/Books/")).toEqual({ name: "Books", location: "C:/Library", format: null });
  expect(describeImportPath("D:\\")).toEqual({ name: "D:", location: "", format: null });
  expect(describeImportPath("C:/x/photo.jpg").format).toBeNull();
  expect(describeImportPath("C:/x/.epub").format).toBeNull();
});

it("knows every extension the importer accepts", () => {
  for (const extension of SUPPORTED_EXTENSIONS) expect(describeImportPath(`C:/x/book.${extension}`).format).not.toBeNull();
});
