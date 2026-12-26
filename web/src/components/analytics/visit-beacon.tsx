"use client";

// First-party page views and engagement (G42-A). Renders nothing, sets no
// cookie, and runs after hydration, so it cannot affect LCP or a static page.
// Mounted once in app/layout.tsx.

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { SETTLE_MS, VisitTracker, refHostOf, sendVisit } from "@/lib/analytics/visit-beacon";

function scrollPct(): number {
  const { scrollHeight } = document.documentElement;
  return scrollHeight > 0 ? ((window.scrollY + window.innerHeight) / scrollHeight) * 100 : 100;
}

/** Where the visitor came from — only on the first page of a load. */
function landing(): Record<string, unknown> {
  const q = new URLSearchParams(window.location.search);
  return {
    r: refHostOf(document.referrer),
    us: q.get("utm_source")?.slice(0, 200),
    um: q.get("utm_medium")?.slice(0, 200),
    uc: q.get("utm_campaign")?.slice(0, 200),
  };
}

export function VisitBeacon(): null {
  const pathname = usePathname();
  const tracker = useRef<VisitTracker | null>(null);
  const lastPath = useRef<string | null>(null);

  useEffect(() => {
    const t = (tracker.current ??= new VisitTracker({
      now: () => performance.now(),
      visible: () => document.visibilityState === "visible",
      scrollPct,
      send: sendVisit,
    }));
    const onVisibility = () => t.visibility();
    const onHide = () => t.flush();
    const onScroll = () => t.scrolled();
    // Back / forward out of the browser's page cache is a new view.
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) t.view(window.location.pathname);
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", onShow);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", onShow);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  useEffect(() => {
    if (!pathname || lastPath.current === pathname) return;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const send = () => {
      const first = lastPath.current === null;
      lastPath.current = pathname;
      tracker.current?.view(window.location.pathname, first ? landing() : {});
      // A short page is read to the end without a scroll event.
      settle = setTimeout(() => tracker.current?.scrolled(), SETTLE_MS + 50);
    };
    // A page the browser rendered ahead of time has not been seen yet.
    if ((document as Document & { prerendering?: boolean }).prerendering) {
      document.addEventListener("prerenderingchange", send, { once: true });
      return () => {
        document.removeEventListener("prerenderingchange", send);
        clearTimeout(settle);
      };
    }
    send();
    return () => clearTimeout(settle);
  }, [pathname]);

  return null;
}
