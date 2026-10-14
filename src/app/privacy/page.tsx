import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { config } from "@/lib/config";
import { SITE_NAME } from "@/lib/site";

export const metadata: Metadata = { title: "Privacy notice" };

// NFR-09: explains device fingerprinting and IP checks (Digital Personal Data Protection Act, 2023).
export default function PrivacyPage() {
  return (
    <article className="mx-auto w-full max-w-2xl px-4 py-14 sm:px-6">
      <h1 className="text-3xl font-bold tracking-tight">Privacy notice</h1>
      <p className="mt-3 text-muted">How {SITE_NAME} protects accounts from sharing, and what data that uses.</p>

      <Section title="One account, one device">
        Each account can be used from one browser only. The browser you use to set your password becomes your registered
        device. Logging in from any other browser, device or private window locks the account until an admin reviews
        it.
      </Section>

      <Section title="What we collect for this">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong>A device token</strong>: a random value saved in your browser (a cookie and the browser&apos;s
            local storage). We store only a scrambled (hashed) version of it.
          </li>
          <li>
            <strong>A browser fingerprint</strong>: a hash of browser details such as browser version, screen size,
            time zone and language. We store only the hash, never the details themselves.
          </li>
          <li>
            <strong>Your IP address and approximate location</strong> (city, country) when you request access, log in or
            browse while logged in.
          </li>
        </ul>
      </Section>

      <Section title="Network checks">
        To stop account sharing, logins from VPNs, proxies, Tor and data-centre networks are not allowed. We check
        your IP address with an IP-intelligence service and our own lists before checking your password.
      </Section>

      <Suspense fallback={null}>
        <AiProviders />
      </Suspense>

      <Section title="How long we keep it">
        Security records (logins, locks and admin actions) are kept for 12 months and then deleted. Your device
        record is kept while your account exists, or until an admin resets it.
      </Section>

      <Section title="Your rights">
        You can ask to see, correct or delete your data, or ask for your device to be reset, by contacting support.
      </Section>
    </article>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="mt-2 leading-relaxed text-foreground/80">{children}</div>
    </section>
  );
}

// NFR-15 (DPDP Act): name the AI providers that receive expert input. Read at request time.
async function AiProviders() {
  await connection();
  const review = config.ai.reviewProvider === "anthropic" ? "Anthropic" : config.ai.reviewProvider;
  return (
    <Section title="AI providers in the task workspace">
      <p>
        When you work on a task, the Task ID and the template&apos;s instructions are sent to <strong>Anthropic</strong> (Claude) to
        produce a draft. When you submit a response, your response and the draft are sent to <strong>{review}</strong> for review.
      </p>
      <p className="mt-2">
        We use paid API plans only. Under those terms, the providers do not use your submitted data to train their models. We send
        only what the task needs; your private notes are never sent. Drafts, responses and reviews are kept in your task history.
      </p>
    </Section>
  );
}

