"use client";

import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from "react";

export type Theme = "light" | "dark" | "system";

interface ThemeContextValue {
  theme: Theme;
  resolvedTheme: "light" | "dark";
  setTheme: (theme: Theme) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function isTheme(value: string | null): value is Theme {
  return value === "light" || value === "dark" || value === "system";
}

function getStoredTheme(fallback: Theme): Theme {
  if (typeof window === "undefined") return fallback;
  const stored = window.localStorage.getItem("theme");
  return isTheme(stored) ? stored : fallback;
}

function getResolvedTheme(theme: Theme): "light" | "dark" {
  if (theme === "system") {
    if (typeof window === "undefined") return "dark";
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return theme;
}

function applyTheme(resolved: "light" | "dark") {
  const root = document.documentElement;
  root.setAttribute("data-theme", resolved);
  root.classList.remove("light", "dark");
  root.classList.add(resolved);
}

export function ThemeProvider({ children, defaultTheme = "dark" }: { children: ReactNode; defaultTheme?: Theme }) {
  // Always start from the fallback so SSR and the first client render agree;
  // the pre-paint script in layout.tsx already applied the stored theme.
  const [theme, setThemeState] = useState<Theme>(defaultTheme);
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() => getResolvedTheme(defaultTheme));

  const setTheme = useCallback((newTheme: Theme) => {
    setThemeState(newTheme);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem("theme", newTheme);
      } catch {
        // storage may be unavailable (private mode); theming still works
      }
    }
  }, []);

  // Adopt a stored preference after mount (no hydration mismatch).
  useEffect(() => {
    const stored = getStoredTheme(defaultTheme);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time hydration of the persisted preference
    if (stored !== defaultTheme) setThemeState(stored);
  }, [defaultTheme]);

  // Keep the DOM in sync with the selected theme.
  useEffect(() => {
    const resolved = getResolvedTheme(theme);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- keep resolvedTheme in sync with the DOM attribute
    setResolvedTheme(resolved);
    applyTheme(resolved);
  }, [theme]);

  // Follow OS changes while "system" is selected.
  useEffect(() => {
    if (theme !== "system") return;

    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = (e: MediaQueryListEvent) => {
      const resolved = e.matches ? "dark" : "light";
      setResolvedTheme(resolved);
      applyTheme(resolved);
    };

    mediaQuery.addEventListener("change", handleChange);
    return () => mediaQuery.removeEventListener("change", handleChange);
  }, [theme]);

  return (
    <ThemeContext.Provider value={{ theme, resolvedTheme, setTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return context;
}
