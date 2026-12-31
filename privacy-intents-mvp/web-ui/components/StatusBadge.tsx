import type { ReactNode } from "react";
import { cx } from "@/lib/cn";
import type { Tone } from "@/lib/tone";

export type { Tone };

const TONE_CLASSES: Record<Tone, string> = {
  emerald: "border-success/30 bg-success/10 text-success",
  amber: "border-warning/30 bg-warning/10 text-warning",
  rose: "border-danger/30 bg-danger/10 text-danger",
  cyan: "border-accent/30 bg-accent/10 text-accent",
  indigo: "border-info/30 bg-info/10 text-info",
  violet: "border-info/30 bg-info/10 text-info",
  zinc: "border-default bg-elevated text-secondary",
};

const DOT_CLASSES: Record<Tone, string> = {
  emerald: "bg-success",
  amber: "bg-warning",
  rose: "bg-danger",
  cyan: "bg-accent",
  indigo: "bg-info",
  violet: "bg-info",
  zinc: "bg-muted",
};

export function StatusBadge({
  tone,
  children,
  icon,
  dot = false,
  pulse = false,
  className,
  title,
}: {
  tone: Tone;
  children: ReactNode;
  icon?: ReactNode;
  dot?: boolean;
  pulse?: boolean;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cx(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] whitespace-nowrap tabular-nums",
        TONE_CLASSES[tone],
        className,
      )}
    >
      {dot ? (
        <span
          aria-hidden="true"
          className={cx(
            "h-1.5 w-1.5 shrink-0 rounded-full",
            DOT_CLASSES[tone],
            pulse && "animate-soft-pulse",
          )}
        />
      ) : null}
      {icon}
      {children}
    </span>
  );
}
