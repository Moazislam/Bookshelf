import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";

export function Section({
  title,
  to,
  children,
  action,
}: {
  title: string;
  to?: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <section className="md:motion-safe:animate-slide-up">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="font-serif text-[19px] font-medium">{title}</h2>
        {action ??
          (to && (
            <Link
              to={to}
              aria-label={to === "/reading" ? "See all books in your reading list" : `See all ${title.toLowerCase()}`}
              className="flex shrink-0 items-center gap-1 text-[13px] text-muted hover:text-fg max-md:min-h-11"
            >
              See all <ArrowRight className="size-3.5 rtl:-scale-x-100" aria-hidden="true" />
            </Link>
          ))}
      </div>
      {children}
    </section>
  );
}
