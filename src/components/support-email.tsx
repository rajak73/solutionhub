import { connection } from "next/server";
import { config } from "@/lib/config";

/** The support address, read when the page is served (not baked in at build time). */
export async function SupportEmail({ subject, className }: { subject?: string; className?: string }) {
  await connection();
  const href = `mailto:${config.supportEmail}${subject ? `?subject=${encodeURIComponent(subject)}` : ""}`;
  return (
    <a href={href} className={className}>
      {config.supportEmail}
    </a>
  );
}
