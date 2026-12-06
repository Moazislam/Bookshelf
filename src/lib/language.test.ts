import { describe, expect, it } from "vitest";
import { canonicalMetadataTag, countArabicLetters, guessLanguage, languageFromMetadata, languageFromTag } from "./language";

describe("languageFromTag", () => {
  it("reads regional tags and ISO 639 code aliases", () => {
    expect(languageFromTag("en-US")).toBe("en");
    expect(languageFromTag("ger")).toBe("de");
    expect(languageFromTag("fre")).toBe("fr");
    expect(languageFromTag("ara")).toBe("ar");
  });

  it("rejects language names and lists", () => {
    expect(languageFromTag("German")).toBeNull();
    expect(languageFromTag("de; fr")).toBeNull();
  });
});

describe("languageFromMetadata", () => {
  it("reads tags, ISO 639-2 codes and names", () => {
    expect(languageFromMetadata("de-DE")).toBe("de");
    expect(languageFromMetadata("en-US")).toBe("en");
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

describe("canonicalMetadataTag", () => {
  it("retains regions and canonicalizes language aliases", () => {
    expect(canonicalMetadataTag("en-US")).toBe("en-US");
    expect(canonicalMetadataTag(" fr_CA, en-US")).toBe("fr-CA");
    expect(canonicalMetadataTag("ger")).toBe("de");
    expect(canonicalMetadataTag("fre")).toBe("fr");
    expect(canonicalMetadataTag("ara")).toBe("ar");
  });

  it("skips names, invalid locales and undetermined language tags", () => {
    expect(canonicalMetadataTag("German")).toBeUndefined();
    expect(canonicalMetadataTag("en-123456789")).toBeUndefined();
    expect(canonicalMetadataTag("und-US")).toBeUndefined();
  });
});

describe("countArabicLetters", () => {
  it("counts Arabic letters alongside Latin text and ignores punctuation, digits and marks", () => {
    expect(countArabicLetters("abc كِتاب، ١٢٣")).toBe(4);
    expect(countArabicLetters("،؛؟١٢٣ًَ")).toBe(0);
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

  it("uses the Latin guess when Arabic letters do not dominate", () => {
    expect(guessLanguage("the كَ")).toBe("en");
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
