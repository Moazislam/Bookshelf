import { beforeEach, describe, expect, it, vi } from "vitest";
import { reportAction } from "./report";
import { openFeedback } from "./store";

vi.mock("./store", () => ({ openFeedback: vi.fn() }));

describe("reportAction", () => {
  beforeEach(() => {
    vi.mocked(openFeedback).mockClear();
  });

  it("opens problem feedback with a trimmed Error message when clicked", () => {
    const action = reportAction("Import failed", new Error("  File unavailable\n"));

    expect(action.label).toBe("Report");
    expect(openFeedback).not.toHaveBeenCalled();
    action.onClick();
    expect(openFeedback).toHaveBeenCalledWith({
      kind: "problem",
      message: "Import failed\nError: File unavailable\n\nWhat I was doing: ",
    });
  });

  it("includes a trimmed string error", () => {
    reportAction("Could not save highlight", "  Database busy  ").onClick();

    expect(openFeedback).toHaveBeenCalledWith({
      kind: "problem",
      message: "Could not save highlight\nError: Database busy\n\nWhat I was doing: ",
    });
  });

  it("omits the error line when no error is given", () => {
    reportAction("Could not print PDF").onClick();

    expect(openFeedback).toHaveBeenCalledWith({
      kind: "problem",
      message: "Could not print PDF\n\nWhat I was doing: ",
    });
  });

  it("keeps the first 500 characters of a long error and appends an ellipsis", () => {
    reportAction("Import failed", "a".repeat(2_000)).onClick();

    expect(openFeedback).toHaveBeenCalledWith({
      kind: "problem",
      message: `Import failed\nError: ${"a".repeat(500)}…\n\nWhat I was doing: `,
    });
  });
});
