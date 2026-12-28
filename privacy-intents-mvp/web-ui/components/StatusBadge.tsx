import type { ReactNode } from "react";
import { cx } from "@/lib/cn";
import type { Tone } from "@/lib/tone";

export type { Tone };

const TONE_CLASSES: Record<Tone, string> = {
  emerald:
    "border-emerald-400/25 bg-emerald-500/10 text-emerald-300",
  amber: "border-amber-400/25 bg-amber-500/10 text-amber-300",
  rose: "border-rose-400/25 bg-rose-500/10 text-rose-300",
  cyan: "border-cyan-400/25 bg-cyan-500/10 text-cyan-300",
  indigo: "border-indigo-400/25 bg-indigo-500/10 text-indigo-300",
  zinc: "border-white/10 bg-white/[0.04] text-zinc-400",
};

const DOT_CLASSES: Record<Tone, string> = {
  emerald: "bg-emerald-400",
  amber: "bg-amber-400",
  rose: "bg-rose-400",
  cyan: "bg-cyan-400",
  indigo: "bg-indigo-400",
  zinc: "bg-zinc-500",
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
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] whitespace-nowrap",
        TONE_CLASSES[tone],
        className,
      )}
    >
      {dot ? (
        <span
          aria-hidden="true"
          className={cx(
            "h-1.5 w-1.5 rounded-full",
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
