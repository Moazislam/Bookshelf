import { FORMAT_LABEL } from "@/utils";
import type { DocFormat } from "@/types";

const FORMATS: Record<string, DocFormat> = {
  pdf: "pdf",
  epub: "epub",
  txt: "txt",
  text: "txt",
  md: "md",
  markdown: "md",
  cbz: "cbz",
  docx: "docx",
  pptx: "pptx",
};

/** Split a Windows or POSIX path for display. `format` is null for folders and unrecognised files. */
export function describeImportPath(path: string) {
  const trimmed = path.replace(/[\\/]+$/, "");
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const name = trimmed.slice(cut + 1) || path;
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  const format = Object.hasOwn(FORMATS, extension) ? FORMAT_LABEL[FORMATS[extension]] : null;
  return { name, location: cut > 0 ? trimmed.slice(0, cut) : "", format };
}
