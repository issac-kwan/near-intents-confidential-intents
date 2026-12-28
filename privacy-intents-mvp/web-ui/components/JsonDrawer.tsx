"use client";

import { useId, useState } from "react";
import { Braces, ChevronDown } from "lucide-react";
import { JsonViewer } from "@/components/JsonViewer";
import { cx } from "@/lib/cn";

export function JsonDrawer({
  value,
  label = "Inspect payload",
}: {
  value: unknown;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();

  return (
    <div className="mt-3 border-t border-white/[0.06] pt-3">
      <button
        type="button"
        onClick={() => setOpen((previous) => !previous)}
        aria-expanded={open}
        aria-controls={panelId}
        className="focus-ring flex w-full items-center justify-between gap-2 rounded-md px-1 py-1 text-left text-[11px] font-medium text-zinc-400 transition-colors hover:text-zinc-200"
      >
        <span className="inline-flex items-center gap-1.5">
          <Braces className="h-3.5 w-3.5 text-cyan-400/80" aria-hidden="true" />
          {open ? "Hide JSON" : label}
        </span>
        <ChevronDown
          className={cx(
            "h-3.5 w-3.5 transition-transform duration-200",
            open && "rotate-180",
          )}
          aria-hidden="true"
        />
      </button>
      {open ? (
        <div id={panelId} className="mt-2">
          <JsonViewer value={value} />
        </div>
      ) : null}
    </div>
  );
}
