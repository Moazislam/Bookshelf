import { describe, expect, it } from "vitest";
import { overallTaskProgress } from "./taskProgress";

describe("overallTaskProgress", () => {
  it("averages only running tasks that report progress", () => {
    expect(
      overallTaskProgress([
        { status: "running", progress: 0 },
        { status: "running", progress: 0.8 },
        { status: "running", progress: null },
        { status: "done", progress: 1 },
        { status: "error", progress: 0.9 },
      ]),
    ).toBe(0.4);
  });

  it("is indeterminate without any reported progress", () => {
    expect(overallTaskProgress([])).toBeNull();
    expect(
      overallTaskProgress([
        { status: "running", progress: null },
        { status: "running", progress: NaN },
      ]),
    ).toBeNull();
  });

  it("keeps the ring within its track", () => {
    expect(overallTaskProgress([{ status: "running", progress: -0.1 }])).toBe(0);
    expect(overallTaskProgress([{ status: "running", progress: 1.1 }])).toBe(1);
  });
});
