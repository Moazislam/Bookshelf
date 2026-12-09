import { openFeedback } from "./store";
import { errorMessage } from "@/services/api";

/** A sonner toast action that opens feedback with the failure described. */
export function reportAction(what: string, error?: unknown): { label: string; onClick: () => void } {
  const lines = [what];
  if (error !== undefined) {
    const details = Array.from(errorMessage(error).trim());
    const summary = details.slice(0, 500).join("");
    lines.push(`Error: ${summary}${details.length > 500 ? "…" : ""}`);
  }
  lines.push("", "What I was doing: ");
  const message = lines.join("\n");

  return { label: "Report", onClick: () => openFeedback({ kind: "problem", message }) };
}
