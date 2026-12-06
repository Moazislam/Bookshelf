import { describe, expect, it } from "vitest";
import { guessLanguage, languageFromMetadata, pickFrom, pickTo } from "./detectLanguage";

describe("languageFromMetadata", () => {
  it("reads tags, ISO 639-2 codes and names", () => {
    expect(languageFromMetadata("de-DE")).toBe("de");
    expect(languageFromMetadata("en_US")).toBe("en");
    expect(languageFromMetadata("fre")).toBe("fr");
    expect(languageFromMetadata("ger")).toBe("de");
    expect(languageFromMetadata("ara")).toBe("ar");
    expect(languageFromMetadata("Français")).toBe("fr");
    expect(languageFromMetadata(" German; English")).toBe("de");
    expect(languageFromMetadata("العربية")).toBe("ar");
  });

  it("returns null for other or missing languages", () => {
    expect(languageFromMetadata("es")).toBeNull();
    expect(languageFromMetadata("und")).toBeNull();
    expect(languageFromMetadata("")).toBeNull();
    expect(languageFromMetadata(null)).toBeNull();
  });
});

describe("guessLanguage", () => {
  it("recognises Arabic script", () => {
    expect(guessLanguage("كان يا ما كان في قديم الزمان")).toBe("ar");
  });

  it("ignores Arabic punctuation, digits and marks when guessing the script", () => {
    expect(guessLanguage("،؛؟١٢٣ًَ")).toBeNull();
    expect(guessLanguage("the؛؟،١٢٣٤ًَ")).toBe("en");
    expect(guessLanguage("كِتاب، ١٢٣")).toBe("ar");
  });

  it("tells English, German and French apart by stop words", () => {
    expect(guessLanguage("The cat sat on the mat and it was happy with the world.")).toBe("en");
    expect(guessLanguage("Der Hund ist nicht mit dem Ball auf der Straße gewesen.")).toBe("de");
    expect(guessLanguage("Le chat est sur la table et il ne veut pas descendre.")).toBe("fr");
    expect(guessLanguage("L'homme qu'il a vu était grand.")).toBe("fr");
  });

  it("gives up without a clear signal", () => {
    expect(guessLanguage("Berlin")).toBeNull();
    expect(guessLanguage("12345 — 678")).toBeNull();
  });
});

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
