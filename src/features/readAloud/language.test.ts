import { describe, expect, it } from "vitest";
import { matchesSpeechLanguage, pickSpeechLanguage, pickSpeechVoice, speechLanguageKey } from "./language";

describe("pickSpeechLanguage", () => {
  it("uses document metadata and retains a regional voice preference", () => {
    expect(pickSpeechLanguage("Bonjour", "fr_CA")).toBe("fr-CA");
    expect(pickSpeechLanguage("Berlin", "German")).toBe("de");
    expect(pickSpeechLanguage("Hola", "es-ES")).toBe("es-ES");
  });

  it("uses Arabic for Arabic text and guesses Latin languages without metadata", () => {
    expect(pickSpeechLanguage("هل تقرأ هذا الكتاب؟", "en-US")).toBe("ar");
    expect(pickSpeechLanguage("Le chat est sur la table.")).toBe("fr");
    expect(pickSpeechLanguage("Das ist der Hund.")).toBe("de");
    expect(pickSpeechLanguage("Is this the book?", null)).toBe("en");
  });

  it("keeps metadata for punctuation-only text and canonicalizes ISO 639 aliases", () => {
    expect(pickSpeechLanguage("،؛؟١٢٣ًَ", "en-US")).toBe("en-US");
    expect(pickSpeechLanguage("Berlin", "ger")).toBe("de");
    expect(pickSpeechLanguage("Bonjour", "fre")).toBe("fr");
    expect(pickSpeechLanguage("كِتاب،", "ara")).toBe("ar");
  });
});

describe("pickSpeechVoice", () => {
  const english = { id: "english", lang: "en-GB", name: "English", default: true };
  const french = { id: "french", lang: "fr-FR", name: "French", default: true };
  const canadianFrench = { id: "canadian", lang: "fr_CA", name: "Canadian French" };
  const arabic = { id: "arabic", lang: "ar-EG", name: "Arabic" };
  const voices = [english, french, canadianFrench, arabic];

  it("uses the saved matching voice, exact locale, and language default in order", () => {
    expect(pickSpeechVoice(voices, "fr-CA", french.id)).toBe(french);
    expect(pickSpeechVoice(voices, "fr-CA")).toBe(canadianFrench);
    expect(pickSpeechVoice(voices, " FR_ca ")).toBe(canadianFrench);
    expect(pickSpeechVoice(voices, "fr")).toBe(french);
    expect(pickSpeechVoice(voices, "ar", english.id)).toBe(arabic);
    expect(speechLanguageKey("fr-CA")).toBe("fr");
    expect(matchesSpeechLanguage(canadianFrench, "fr-CA")).toBe(true);
  });

  it("uses saved alternate voices and then the system default when the language is missing", () => {
    expect(pickSpeechVoice(voices, "de", french.id)).toBe(french);
    expect(pickSpeechVoice(voices, "de", "removed")).toBe(english);
    expect(pickSpeechVoice([arabic], "de")).toBe(arabic);
    expect(pickSpeechVoice([], "de")).toBeUndefined();
  });
});
