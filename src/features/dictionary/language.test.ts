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
