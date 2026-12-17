import { useSearchParams } from "react-router-dom";
import { Highlighter, StickyNote } from "lucide-react";
import { SegmentedControl } from "@/components/ui";

export function NotesTabs() {
  const [params, setParams] = useSearchParams();
  return (
    <SegmentedControl
      className="max-md:min-w-0 max-md:flex-1 max-md:[&_button]:flex-auto max-md:[&_button]:px-1 max-md:[&_svg]:hidden"
      value={params.get("view") === "highlights" ? "highlights" : "notes"}
      onChange={(v) => setParams(v === "highlights" ? { view: v } : {})}
      options={[
        {
          value: "notes",
          label: (
            <>
              <StickyNote /> Notes
            </>
          ),
        },
        {
          value: "highlights",
          label: (
            <>
              <Highlighter /> Highlights
            </>
          ),
        },
      ]}
    />
  );
}
