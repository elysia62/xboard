import { useEffect, useState } from "react";
import { userControlPaths } from "./user-icons";

const themeKey = "xboard:theme";
type Theme = "light" | "dark";
let selectedTheme: Theme | null = null;

function savedTheme(): Theme | null {
  try {
    const value = localStorage.getItem(themeKey);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

function preferredTheme(): Theme {
  return (
    selectedTheme ??
    savedTheme() ??
    (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
  );
}

/** Apply before React mounts so both entry points and their loading states use the right palette. */
export function initializeAppearance(application: "user" | "admin") {
  document.documentElement.dataset.ui = application;
  document.documentElement.dataset.theme = preferredTheme();
}

export function ThemeSwitch({ user = false }: { user?: boolean } = {}) {
  const [theme, setTheme] = useState(preferredTheme);
  useEffect(() => {
    const apply = () => {
      const next = preferredTheme();
      setTheme(next);
      document.documentElement.dataset.theme = next;
    };
    const media = matchMedia("(prefers-color-scheme: dark)");
    const onStorage = (event: StorageEvent) => {
      if (event.key !== themeKey && event.key !== null) return;
      selectedTheme = null;
      apply();
    };
    window.addEventListener("storage", onStorage);
    media.addEventListener("change", apply);
    return () => {
      window.removeEventListener("storage", onStorage);
      media.removeEventListener("change", apply);
    };
  }, []);
  const label = theme === "dark" ? "切换浅色模式" : "切换深色模式";
  return (
    <button
      type="button"
      className="icon-button theme-switch"
      aria-label={label}
      title={label}
      onClick={() => {
        const next = theme === "dark" ? "light" : "dark";
        selectedTheme = next;
        setTheme(next);
        document.documentElement.dataset.theme = next;
        try {
          localStorage.setItem(themeKey, next);
        } catch {
          /* Still usable without storage. */
        }
      }}
    >
      {user ? (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <path
            d={theme === "dark" ? userControlPaths.moon : userControlPaths.sun}
          />
        </svg>
      ) : (
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          {theme === "dark" ? (
            <>
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
            </>
          ) : (
            <path d="M21 13a9 9 0 1 1-10-10 7 7 0 0 0 10 10Z" />
          )}
        </svg>
      )}
    </button>
  );
}
