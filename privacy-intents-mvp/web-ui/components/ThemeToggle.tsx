"use client";

import { Moon, Monitor, Sun } from "lucide-react";
import { useTheme } from "@/lib/theme";

const OPTIONS: { value: "light" | "dark" | "system"; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const current = OPTIONS.find((option) => option.value === theme) ?? OPTIONS[1];
  const Icon = current.icon;

  return (
    <button
      type="button"
      onClick={() => {
        const idx = OPTIONS.findIndex((option) => option.value === theme);
        setTheme(OPTIONS[(idx + 1) % OPTIONS.length].value);
      }}
      aria-label={`Theme: ${current.label}. Click to cycle.`}
      title={`Theme: ${current.label} — click to cycle`}
      className="icon-btn focus-ring h-9 w-9 shrink-0"
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
    </button>
  );
}
