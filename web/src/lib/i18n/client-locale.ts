/**
 * Which language is this browser reading? Client-side twin of proxy.ts
 * detectLocale(): the `blockid_locale` cookie, else the `/vi` prefix.
 *
 * G42-E adds one step the proxy does not need: a visitor who opened a `/vi`
 * page keeps Vietnamese for the rest of the tab. /analyze, /tbr/demo and
 * /signup have no `/vi` mirror, so a reload there, or the return from Stripe,
 * used to drop them into English half-way through. The English home (`/`)
 * ends it — it is what the footer's "English" link opens — and an explicit
 * EN / VI choice (the cookie) always wins.
 */
import { DEFAULT_LOCALE, LOCALE_COOKIE, isLocale, localeFromPath, type Locale } from "./locales";

const TAB_KEY = "blockid_tab_locale";

/** Pure; exported for tests. `remember` is what the tab should store next (null = forget). */
export function resolveClientLocale(s: { cookie: string | null; pathname: string; remembered: string | null }): { locale: Locale; remember: Locale | null } {
  const byPath = localeFromPath(s.pathname).locale;
  const kept = s.remembered && isLocale(s.remembered) && s.pathname !== "/" ? s.remembered : null;
  const remember = byPath !== DEFAULT_LOCALE ? byPath : kept;
  if (s.cookie && isLocale(s.cookie)) return { locale: s.cookie, remember: null };
  return { locale: remember ?? DEFAULT_LOCALE, remember };
}

export function detectClientLocale(): Locale {
  if (typeof document === "undefined") return DEFAULT_LOCALE;
  const cookie =
    document.cookie
      .split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${LOCALE_COOKIE}=`))
      ?.slice(LOCALE_COOKIE.length + 1) ?? null;
  let remembered: string | null = null;
  try {
    remembered = window.sessionStorage.getItem(TAB_KEY);
  } catch {
    /* storage blocked — cookie and path still decide */
  }
  const next = resolveClientLocale({ cookie, pathname: window.location.pathname, remembered });
  if (next.remember !== remembered) {
    try {
      if (next.remember) window.sessionStorage.setItem(TAB_KEY, next.remember);
      else window.sessionStorage.removeItem(TAB_KEY);
    } catch {
      /* storage blocked */
    }
  }
  return next.locale;
}
