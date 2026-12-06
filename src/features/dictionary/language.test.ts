import { describe, expect, it } from "vitest";
import { pickDictionaryLanguage, singleWord } from "./language";

describe("pickDictionaryLanguage", () => {
  it("follows the book language", () => {
    expect(pickDictionaryLanguage("de", "Häuser")).toBe("de");
    expect(pickDictionaryLanguage("fr-CA", "l'eau")).toBe("fr");
    expect(pickDictionaryLanguage("deu", "Haus")).toBe("de");
    expect(pickDictionaryLanguage("EN_us", "house")).toBe("en");
  });
  it("falls back to Arabic script, then English", () => {
    expect(pickDictionaryLanguage(null, "كتاب")).toBe("ar");
    expect(pickDictionaryLanguage("en", "والكتاب")).toBe("ar");
    expect(pickDictionaryLanguage("es", "casa")).toBe("en");
    expect(pickDictionaryLanguage(null, "house")).toBe("en");
    expect(pickDictionaryLanguage("ar", "house")).toBe("en");
  });

  it("uses tag aliases and retains English as the default for Latin words with Arabic metadata", () => {
    expect(pickDictionaryLanguage("ger", "Haus")).toBe("de");
    expect(pickDictionaryLanguage("fre", "chat")).toBe("fr");
    expect(pickDictionaryLanguage("ara", "house")).toBe("en");
  });

  it("requires an Arabic-script letter to choose the Arabic dictionary", () => {
    expect(pickDictionaryLanguage("de", "Hallo،")).toBe("de");
    expect(pickDictionaryLanguage(null, "word١")).toBe("en");
    expect(pickDictionaryLanguage("fr", "؛؟ًَ")).toBe("fr");
    expect(pickDictionaryLanguage("en", "كِتاب،")).toBe("ar");
  });
});

describe("singleWord", () => {
  it("accepts one word and rejects phrases", () => {
    expect(singleWord(" houses, ")).toBe("houses,");
    expect(singleWord("l'eau")).toBe("l'eau");
    expect(singleWord("two words")).toBeNull();
    expect(singleWord("123")).toBeNull();
    expect(singleWord("")).toBeNull();
  });
});
