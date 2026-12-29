"use client";

import { createContext, useContext, useEffect, useState, useCallback, ReactNode } from "react";

export type Theme = "light" | "dark" | "system";

interface ThemeContextValue {
  theme: Theme;
  resolvedTheme: "light" | "dark";
  setTheme: (theme: Theme) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function getInitialTheme(): Theme {
  if (typeof window === "undefined") return "system";
  return (localStorage.getItem("theme") as Theme | null) ?? "system";
}

function getResolvedTheme(theme: Theme): "light" | "dark" {
  if (theme === "system") {
    if (typeof window === "undefined") return "dark";
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return theme;
}

export function ThemeProvider({ children, defaultTheme = "system" }: { children: ReactNode; defaultTheme?: Theme }) {
  const [theme, setThemeState] = useState<Theme>(() => getInitialTheme());
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() => getResolvedTheme(theme));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- reserved for future SSR hydration
  const _defaultTheme = defaultTheme;

  const setTheme = useCallback((newTheme: Theme) => {
    setThemeState(newTheme);
    if (typeof window !== "undefined") {
      localStorage.setItem("theme", newTheme);
    }
  }, []);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- intended: sync DOM + state on theme change
  // eslint-disable-next-line react-hooks/set-state-in-effect -- required: keep resolvedTheme in sync for consumers
  useEffect(() => {
    const root = document.documentElement;
    const resolved = getResolvedTheme(theme);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- required: keep resolvedTheme in sync for consumers
    setResolvedTheme(resolved);
    root.setAttribute("data-theme", resolved);
    root.classList.remove("light", "dark");
    root.classList.add(resolved);
  }, [theme]);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- required: keep resolvedTheme in sync for consumers
  useEffect(() => {
    if (theme !== "system") return;

    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = (e: MediaQueryListEvent) => {
      const resolved = e.matches ? "dark" : "light";
      // eslint-disable-next-line react-hooks/set-state-in-effect -- required: keep resolvedTheme in sync for consumers
      setResolvedTheme(resolved);
      const root = document.documentElement;
      root.setAttribute("data-theme", resolved);
      root.classList.remove("light", "dark");
      root.classList.add(resolved);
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