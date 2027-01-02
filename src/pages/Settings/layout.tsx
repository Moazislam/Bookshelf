import { createContext, useContext } from "react";
import { cn } from "@/utils";
import { matchesSetting, type SearchSetting } from "./search";

export const SearchTerms = createContext<readonly string[]>([]);
export const SectionLabels = createContext<readonly string[]>([]);
export const showWithResults = "hidden has-[[data-settings-result]]:block";

export type SettingContent = {
  setting: SearchSetting;
  label?: string;
  description?: string;
  children: React.ReactNode;
};

export function SettingResult({ setting, label, description, children, className }: SettingContent & { className?: string }) {
  const terms = useContext(SearchTerms);
  const matches = matchesSetting(setting, terms, [label, description]);
  return (
    <div
      hidden={!matches}
      data-settings-result={terms.length > 0 && matches ? setting.id : undefined}
      className={cn(className, !matches && "hidden")}
    >
      {children}
    </div>
  );
}

export function Row({ setting, label = setting.label, description = setting.description, children }: SettingContent) {
  return (
    <SettingResult
      setting={setting}
      label={label}
      description={description}
      className="flex flex-col items-start gap-3 border-b border-border py-4 last:border-0 sm:flex-row sm:items-center sm:justify-between sm:gap-8"
    >
      <div className="min-w-0">
        <div className="text-[14px] font-medium">{label}</div>
        {description && <div className="mt-0.5 text-[13px] text-muted">{description}</div>}
      </div>
      {/* p-1/-m-1: 4px of room so focus outlines and rings aren't clipped by the scroller; 12px on phones for a switch's touch area. */}
      <div className="-m-1 max-w-full shrink-0 overflow-x-auto p-1 max-md:-m-3 max-md:max-w-[calc(100%+1.5rem)] max-md:p-3">{children}</div>
    </SettingResult>
  );
}

export function SettingBlock({ setting, children }: SettingContent) {
  return (
    <SettingResult setting={setting} className="border-b border-border py-4 last:border-0">
      <div className="text-[14px] font-medium">{setting.label}</div>
      {setting.description && <div className="mt-0.5 text-[13px] text-muted">{setting.description}</div>}
      {children}
    </SettingResult>
  );
}

export function Group({ title, children }: { title: string; children: React.ReactNode }) {
  const searching = useContext(SearchTerms).length > 0;
  const labels = useContext(SectionLabels);
  const Heading = searching ? "h3" : "h2";
  return (
    <section className={cn("mb-8", searching && showWithResults)}>
      {(!searching || !labels.includes(title)) && <Heading className="mb-1 font-serif text-[19px] font-medium">{title}</Heading>}
      <div className="rounded-xl border border-border bg-surface px-5 shadow-sm">{children}</div>
    </section>
  );
}
