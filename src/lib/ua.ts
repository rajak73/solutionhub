// "Chrome on Windows", "Safari on iPad", ... (display only)
export function describeUserAgent(ua: string | null | undefined): string {
  const s = ua ?? "";
  if (!s) return "Unknown browser";
  const browser = /Edg\//.test(s)
    ? "Edge"
    : /OPR\/|Opera/.test(s)
      ? "Opera"
      : /Firefox\/|FxiOS/.test(s)
        ? "Firefox"
        : /Chrome\/|CriOS\//.test(s)
          ? "Chrome"
          : /Safari\//.test(s)
            ? "Safari"
            : "Browser";
  const os = /iPad/.test(s)
    ? "iPad"
    : /iPhone/.test(s)
      ? "iPhone"
      : /Android/.test(s)
        ? "Android"
        : /Windows/.test(s)
          ? "Windows"
          : /Mac OS X|Macintosh/.test(s)
            ? "Mac"
            : /Linux/.test(s)
              ? "Linux"
              : "unknown OS";
  return `${browser} on ${os}`;
}
