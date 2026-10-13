import type { BlockList } from "node:net";
export const CLIENT_IP_HEADER: string;
export const FORWARDING_HEADERS: string[];
export function normalizeIp(raw: unknown): string;
export function parseTrustedProxies(list: unknown): BlockList | null;
export function resolveClientIp(opts: {
  remoteAddress: string | undefined;
  headers: Record<string, string | string[] | undefined>;
  trustedHeader: string;
  trustedProxies: BlockList | null;
}): string;
