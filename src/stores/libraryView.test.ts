// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { api } from "@/services/api";
import { useSettings } from "./settings";

vi.mock("@/services/api", () => ({ api: { getSettings: vi.fn() }, isMobile: () => false }));

it.each([
  [undefined, undefined, "grid", "grid"],
  ["invalid", "list", "grid", "grid"],
  ["grid", "list", "grid", "grid"],
  ["list", undefined, "list", "list"],
  ["list", "grid", "list", "list"],
  ["list", "invalid", "list", "list"],
  ["shelf", undefined, "shelf", "grid"],
  ["shelf", "invalid", "shelf", "grid"],
  ["shelf", "list", "shelf", "list"],
])("loads view %s and layout %s as %s and %s", async (view, layout, expectedView, expectedLayout) => {
  window.matchMedia = vi.fn(() => new EventTarget() as MediaQueryList);
  vi.mocked(api.getSettings).mockResolvedValue({ "library.view": view, "library.layout": layout });
  await useSettings.getState().load();
  expect(useSettings.getState().values).toMatchObject({ "library.view": expectedView, "library.layout": expectedLayout });
});
