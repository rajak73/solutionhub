// Browser helper for the JSON API. Every response is { ok: true, ... } or { code, error, fields? }.

export type ApiResult<T = Record<string, unknown>> =
  | ({ ok: true; status: number } & T)
  | { ok: false; status: number; code: string; error: string; fields?: Record<string, string | string[]>; captcha?: boolean };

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
    };
  } catch {
    return { ok: false, status: 0, code: "NETWORK", error: "Can't reach the server. Check your connection and try again." };
  }
}
