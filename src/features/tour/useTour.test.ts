import { describe, expect, it, vi } from "vitest";
import { useSettings } from "@/stores/settings";
import { advance, readerTourDue, settingsAfter, startupDecision, useTour, type TourRun } from "./useTour";
import type { TourStep } from "./steps";

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  api: { setSetting: vi.fn(() => Promise.resolve()) },
}));

const steps = ["a", "b", "c"].map((id) => ({ id, title: id, body: id })) as TourStep[];
const run = (index: number, kind: TourRun["kind"] = "library"): TourRun => ({ kind, steps, index });

describe("advance", () => {
  it("moves forward and back", () => {
    expect(advance(run(0), "next").run?.index).toBe(1);
    expect(advance(run(2), "back").run?.index).toBe(1);
  });
  it("finishing the last step is done", () => {
    expect(advance(run(2), "next")).toEqual({ run: null, outcome: "done" });
  });
  it("back on step 1 closes the tour as skipped", () => {
    expect(advance(run(0), "back")).toEqual({ run: null, outcome: "skipped" });
  });
  it("skip ends the tour as skipped from any step", () => {
    expect(advance(run(1), "skip")).toEqual({ run: null, outcome: "skipped" });
  });
});

describe("settingsAfter", () => {
  it("records the library tour outcome", () => {
    expect(settingsAfter("library", "done")).toEqual({ "app.tourState": "done" });
    expect(settingsAfter("library", "skipped")).toEqual({ "app.tourState": "skipped" });
  });
  it("only marks the reader tour as seen, whatever the outcome", () => {
    expect(settingsAfter("reader", "skipped")).toEqual({ "app.readerTourSeen": true });
    expect(settingsAfter("reader", "done")).toEqual({ "app.readerTourSeen": true });
  });
});

describe("startupDecision", () => {
  it("welcomes a new user with an empty library", () => {
    expect(startupDecision("new", 0)).toBe("welcome");
  });
  it("silently skips for existing users", () => {
    expect(startupDecision("new", 12)).toBe("skip-silently");
  });
  it("never shows the card again once decided", () => {
    expect(startupDecision("skipped", 0)).toBe("none");
    expect(startupDecision("done", 0)).toBe("none");
  });
});

describe("readerTourDue", () => {
  it("runs once, and only after the library tour was accepted", () => {
    expect(readerTourDue("done", false)).toBe(true);
    expect(readerTourDue("done", true)).toBe(false);
    expect(readerTourDue("skipped", false)).toBe(false);
    expect(readerTourDue("new", false)).toBe(false);
  });
});

describe("welcome card", () => {
  const state = () => useSettings.getState().values;
  const fresh = () => {
    useSettings.setState(({ values }) => ({ values: { ...values, "app.tourState": "new", "app.readerTourSeen": false } }));
    useTour.setState({ welcome: true, run: null });
  };

  it("opening the sample closes the card and arms the reader tour", () => {
    fresh();
    useTour.getState().sampleOpened();
    expect(useTour.getState().welcome).toBe(false);
    expect(readerTourDue(state()["app.tourState"], state()["app.readerTourSeen"])).toBe(true);
    expect(startupDecision(state()["app.tourState"], 0)).toBe("none");
  });

  it("skipping the card leaves the reader tour off", () => {
    fresh();
    useTour.getState().dismissWelcome();
    expect(readerTourDue(state()["app.tourState"], state()["app.readerTourSeen"])).toBe(false);
  });
});
