import { describe, expect, it } from "vitest";
import { pickFrom, pickTo } from "./detectLanguage";

describe("pickFrom", () => {
  const german = "Das ist nicht der Weg, und wir sind zu spät.";
  it("prefers the reader's choice for the book", () => {
    expect(pickFrom({ saved: "fr", metadata: "de", text: german })).toBe("fr");
    expect(pickFrom({ saved: "de", metadata: null, text: "The cat sat on the mat." })).toBe("de");
  });

  it("follows the text when it is in another script than the saved choice", () => {
    expect(pickFrom({ saved: "de", metadata: "de", text: "مرحبا بالعالم" })).toBe("ar");
    expect(pickFrom({ saved: "ar", text: german })).toBe("de");
  });

  it("uses the metadata when the script agrees", () => {
    expect(pickFrom({ metadata: "de-AT", text: "Berlin" })).toBe("de");
    expect(pickFrom({ metadata: "en", text: german })).toBe("en");
  });

  it("falls back to the text when the metadata is missing, unknown or in another script", () => {
    expect(pickFrom({ metadata: null, text: german })).toBe("de");
    expect(pickFrom({ saved: "xx", metadata: "es", text: german })).toBe("de");
    expect(pickFrom({ metadata: "en", text: "مرحبا بالعالم" })).toBe("ar");
    expect(pickFrom({ metadata: "ar", text: german })).toBe("de");
    expect(pickFrom({ metadata: null, text: "Berlin" })).toBe("en");
  });
});

describe("pickTo", () => {
  it("translates into English, or from English into the last target", () => {
    expect(pickTo("de")).toBe("en");
    expect(pickTo("en", undefined, "ar")).toBe("ar");
    expect(pickTo("en")).toBe("de");
    expect(pickTo("de", "fr")).toBe("fr");
    expect(pickTo("fr", "fr")).toBe("en");
  });
});
