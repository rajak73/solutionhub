"use client";

import { useEffect, useRef } from "react";

export type CaptchaConfig = { provider: "turnstile" | "mock"; siteKey: string };

// Must match MOCK_CAPTCHA_TOKEN on the server.
const MOCK_TOKEN = "mock-captcha-ok";

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: { sitekey: string; callback: (t: string) => void; "expired-callback": () => void }) => string;
      remove: (id: string) => void;
    };
  }
}

/** CAPTCHA widget (FR-50, FR-61). Calls onToken with a token, or "" when it expires/unchecks. */
export function Captcha({ config, onToken }: { config: CaptchaConfig; onToken: (token: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (config.provider !== "turnstile" || !ref.current) return;
    const el = ref.current;
    let widgetId: string | undefined;
    const render = () => {
      if (window.turnstile && !widgetId) {
        widgetId = window.turnstile.render(el, {
          sitekey: config.siteKey,
          callback: onToken,
          "expired-callback": () => onToken(""),
        });
      }
    };
    if (window.turnstile) render();
    else {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.onload = render;
      document.head.appendChild(script);
    }
    return () => {
      if (widgetId) window.turnstile?.remove(widgetId);
    };
  }, [config.provider, config.siteKey, onToken]);

  if (config.provider === "turnstile") return <div ref={ref} className="min-h-[65px]" />;

  // Dev/test stand-in: a plain checkbox.
  return (
    <label className="flex w-fit cursor-pointer items-center gap-3 rounded-lg border border-border bg-background px-4 py-3 text-sm">
      <input type="checkbox" className="size-5" onChange={(e) => onToken(e.target.checked ? MOCK_TOKEN : "")} />
      I&apos;m not a robot
      <span className="ml-2 rounded bg-subtle px-1.5 py-0.5 text-[10px] font-semibold text-muted">TEST CAPTCHA</span>
    </label>
  );
}
