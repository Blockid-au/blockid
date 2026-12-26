"use client";

// In-product notice of Privacy Policy v2.7 for signed-in people (Privacy
// clause 10: at least 14 days before it takes effect). Mounted by the (app)
// layout. Closing it hides the card in this browser; it records no consent
// and no acknowledgement. The text names the date, so it holds on both sides.

import { useEffect, useState } from "react";
import Link from "next/link";
import { X } from "lucide-react";
import { FLOATING_SLOT, FloatingSlot } from "@/components/ui/floating-stack";
import { PRIVACY_V2_7_DATE_EN, PRIVACY_V2_7_DATE_VI, PRIVACY_V2_7_EFFECTIVE_AT } from "@/lib/legal/privacy-effective";
import { useLocale } from "@/lib/use-locale";

export const NOTICE_KEY = "blockid_privacy_v2_7_notice";
/** Kept up for 30 days after the date, for people who were away. */
export const NOTICE_ENDS_MS = Date.parse(PRIVACY_V2_7_EFFECTIVE_AT) + 30 * 24 * 60 * 60_000;

export const NOTICE_COPY = {
  en: {
    title: `Privacy Policy changes on ${PRIVACY_V2_7_DATE_EN}`,
    body: "From that day we keep a record of what you submit, link visits to your account, and can recognise your browser if you accept analytics cookies.",
    link: "See what changes",
    close: "Close privacy notice",
  },
  vi: {
    title: `Chính sách quyền riêng tư thay đổi từ ${PRIVACY_V2_7_DATE_VI}`,
    body: "Từ ngày đó, chúng tôi lưu lại nội dung bạn gửi, gắn lượt truy cập với tài khoản của bạn và có thể nhận ra trình duyệt của bạn nếu bạn chấp nhận cookie phân tích.",
    link: "Xem nội dung thay đổi",
    close: "Đóng thông báo quyền riêng tư",
  },
} as const;

export function shouldShowNotice(stored: string | null, now: number): boolean {
  return stored === null && now < NOTICE_ENDS_MS;
}

export function PrivacyUpdateNotice() {
  const [locale] = useLocale();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(NOTICE_KEY);
    } catch {
      /* storage blocked: show it again rather than never */
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is only readable after hydration
    setOpen(shouldShowNotice(stored, Date.now()));
  }, []);

  if (!open) return null;
  const t = NOTICE_COPY[locale];
  const close = () => {
    setOpen(false);
    try {
      window.localStorage.setItem(NOTICE_KEY, "closed");
    } catch {
      /* it will show again next time */
    }
  };

  return (
    <FloatingSlot order={FLOATING_SLOT.privacyNotice} testId="privacy-update-notice">
      <section aria-label={t.title} className="flex w-80 max-w-full items-start gap-2 rounded-xl border border-line bg-surface p-3 text-left shadow-lg">
        <div className="min-w-0 flex-1 text-xs leading-5 text-secondary">
          <p className="text-sm font-semibold text-primary">{t.title}</p>
          <p className="mt-1">{t.body}</p>
          <Link
            href="/legal/privacy#v2-7"
            prefetch={false}
            className="mt-1 inline-flex min-h-11 items-center font-medium text-action underline underline-offset-2"
          >
            {t.link}
          </Link>
        </div>
        <button
          type="button"
          onClick={close}
          aria-label={t.close}
          className="-mr-2 -mt-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-secondary hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </section>
    </FloatingSlot>
  );
}
