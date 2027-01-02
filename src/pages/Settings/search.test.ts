import { describe, expect, it } from "vitest";
import { SETTINGS_SEARCH, matchesSetting, searchSetting, settingsSearchTerms } from "./search";

const settings = Object.values(SETTINGS_SEARCH);
const results = (query: string) => {
  const terms = settingsSearchTerms(query);
  return settings.filter((setting) => matchesSetting(setting, terms));
};

describe("Settings search", () => {
  it("ignores case, accents and extra spaces", () => {
    expect(results("  DÁTAbase   OPTÍMISE  ")).toEqual([SETTINGS_SEARCH.maintenance]);
    expect(results("acce\u0301nt")).toEqual([SETTINGS_SEARCH.accent]);
  });

  it("matches visible descriptions and hand-written synonyms", () => {
    expect(results("dashboard greeting")).toEqual([SETTINGS_SEARCH.name]);
    expect(results("dark")).toEqual(expect.arrayContaining([SETTINGS_SEARCH.theme, SETTINGS_SEARCH.darkPalette]));
    expect(results("update").map((setting) => setting.section)).toEqual(["updates", "updates", "updates"]);
    expect(results("layout direction")).toEqual([SETTINGS_SEARCH.direction]);
    expect(results("rtl")).toEqual(expect.arrayContaining([SETTINGS_SEARCH.direction, SETTINGS_SEARCH.pdfRtl]));
    expect(results("assistant")).toEqual(expect.arrayContaining([SETTINGS_SEARCH.assistantEnabled, SETTINGS_SEARCH.assistantWpm]));
    expect(results("wpm")).toEqual([SETTINGS_SEARCH.assistantWpm]);
  });

  it("returns matches across sections and requires every search term", () => {
    expect(results("font")).toEqual(expect.arrayContaining([SETTINGS_SEARCH.uiFont, SETTINGS_SEARCH.readingFont]));
    expect(results("reading font")).toEqual([SETTINGS_SEARCH.readingFont, SETTINGS_SEARCH.readingSize]);
  });

  it("handles blank queries and no matches", () => {
    expect(results("  ")).toEqual(settings);
    expect(results("missing-font-selector")).toEqual([]);
  });

  it("can match dynamic row descriptions and labels", () => {
    const terms = settingsSearchTerms("português translation");
    const language = searchSetting("library", "pt", "Português", "offline translation language pack");
    expect(matchesSetting(language, terms)).toBe(true);
    expect(matchesSetting(SETTINGS_SEARCH.checkUpdates, settingsSearchTerms("restart to finish"), ["Restart to finish"])).toBe(true);
  });
});
