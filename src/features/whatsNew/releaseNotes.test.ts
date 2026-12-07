import { describe, expect, it } from "vitest";
import { notesToShow, notesUpTo, type ReleaseNotes } from "./releaseNotes";

const notes: ReleaseNotes[] = [
  { version: "0.6.0", highlights: [] },
  { version: "0.5.0", highlights: [] },
  { version: "0.4.0", highlights: [] },
];
const versions = (list: ReleaseNotes[]) => list.map((n) => n.version);

describe("notesToShow", () => {
  it("shows nothing on a fresh install", () => {
    expect(notesToShow("", "0.5.0", 0, notes)).toEqual([]);
  });

  it("shows this version to people upgrading from before the window existed", () => {
    expect(versions(notesToShow("", "0.5.0", 12, notes))).toEqual(["0.5.0"]);
  });

  it("shows every release since the last one seen, newest first", () => {
    expect(versions(notesToShow("0.3.1", "0.5.0", 3, notes))).toEqual(["0.5.0", "0.4.0"]);
    expect(versions(notesToShow("0.4.0", "0.6.0", 3, notes))).toEqual(["0.6.0", "0.5.0"]);
  });

  it("shows nothing for the same version or a downgrade", () => {
    expect(notesToShow("0.5.0", "0.5.0", 3, notes)).toEqual([]);
    expect(notesToShow("0.6.0", "0.5.0", 3, notes)).toEqual([]);
  });

  it("treats an unreadable saved version like none", () => {
    expect(versions(notesToShow("garbage", "0.5.0", 3, notes))).toEqual(["0.5.0"]);
    expect(notesToShow("0.4.0", "dev", 3, notes)).toEqual([]);
  });
});

describe("notesUpTo", () => {
  it("lists releases up to the running version", () => {
    expect(versions(notesUpTo("0.5.0", notes))).toEqual(["0.5.0", "0.4.0"]);
    expect(versions(notesUpTo(null, notes))).toEqual(["0.6.0", "0.5.0", "0.4.0"]);
  });
});
