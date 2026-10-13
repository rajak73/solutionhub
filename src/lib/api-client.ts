// Browser helper for the JSON API. Every response is { ok: true, ... } or { code, error, fields? }.

export type ApiResult<T = Record<string, unknown>> =
  | ({ ok: true; status: number } & T)
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
      fields?: Record<string, string | string[]>;
      captcha?: boolean;
      lock?: LockInfo;
    };

/** What a locked account may see about its lock (owner decision: shown). */
export type LockInfo = { reason: "SECOND_DEVICE" | "BANNED"; device?: string; at?: string };
const LOCK_KEY = "sdal_lock_info";

/** Kept for the /locked page in this tab only (not in the URL). */
export function rememberLock(lock: LockInfo | undefined) {
  try {
    if (lock) sessionStorage.setItem(LOCK_KEY, JSON.stringify(lock));
    else sessionStorage.removeItem(LOCK_KEY);
  } catch {}
}
export function recallLock(): LockInfo | null {
  try {
    return JSON.parse(sessionStorage.getItem(LOCK_KEY) ?? "null");
  } catch {
    return null;
  }
}

export async function postJson<T = Record<string, unknown>>(url: string, body: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return { ...(data as T), ok: true, status: res.status };
    return {
      ok: false,
      status: res.status,
      code: String(data.code ?? "ERROR"),
      error: String(data.error ?? "Something went wrong. Please try again."),
      fields: data.fields as Record<string, string | string[]> | undefined,
      captcha: data.captcha === true,
      lock: data.lock as LockInfo | undefined,
    };
  } catch {
    return { ok: false, status: 0, code: "NETWORK", error: "Can't reach the server. Check your connection and try again." };
  }
}
