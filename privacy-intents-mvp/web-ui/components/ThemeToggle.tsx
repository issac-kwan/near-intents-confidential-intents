"use client";

import { Moon, Monitor, Sun } from "lucide-react";
import { useTheme } from "@/lib/theme";

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();

  const options: { value: "light" | "dark" | "system"; label: string; icon: typeof Sun }[] = [
    { value: "light", label: "Light", icon: Sun },
    { value: "dark", label: "Dark", icon: Moon },
    { value: "system", label: "System", icon: Monitor },
  ];

  const current = options.find((o) => o.value === theme) ?? options[1];

  return (
    <div className="relative inline-flex" role="group" aria-label="Color theme">
      <button
        type="button"
        onClick={() => {
          const idx = options.findIndex((o) => o.value === theme);
          setTheme(options[(idx + 1) % options.length].value);
        }}
        aria-label={`Theme: ${current.label}. Click to cycle.`}
        aria-haspopup="listbox"
        aria-expanded="false"
        className="focus-ring inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.025] text-zinc-500 transition-colors hover:border-cyan-400/30 hover:text-cyan-200"
      >
        {current.icon && <current.icon className="h-4 w-4" aria-hidden="true" />}
      </button>
    </div>
  );
}