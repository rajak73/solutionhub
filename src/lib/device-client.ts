// Browser-only helpers for device binding. Nothing here is trusted on its own:
// the server makes every decision (BRD 8).

const DB_NAME = "sdal";
const STORE = "kv";
const TOKEN_KEY = "deviceToken";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** FR-11: IndexedDB copy of the device token, used to restore the cookie if only the cookie is lost. */
export async function readStoredDeviceToken(): Promise<string> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const req = db.transaction(STORE).objectStore(STORE).get(TOKEN_KEY);
      req.onsuccess = () => resolve(typeof req.result === "string" ? req.result : "");
      req.onerror = () => resolve("");
    });
  } catch {
    return ""; // private mode or storage blocked
  }
}

export async function storeDeviceToken(token: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(token, TOKEN_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Storage unavailable: the HttpOnly cookie still works on its own.
  }
}

function canvasSignal(): string {
  try {
    const c = document.createElement("canvas");
    c.width = 220;
    c.height = 40;
    const ctx = c.getContext("2d");
    if (!ctx) return "";
    ctx.textBaseline = "top";
    ctx.font = "16px Arial";
    ctx.fillStyle = "#f60";
    ctx.fillRect(0, 0, 100, 20);
    ctx.fillStyle = "#069";
    ctx.fillText("Golden solution ✓ 42", 2, 4);
    return c.toDataURL();
  } catch {
    return "";
  }
}

function webglSignal(): string {
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    if (!gl) return "";
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    return ext
      ? `${gl.getParameter(ext.UNMASKED_VENDOR_WEBGL)}|${gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)}`
      : String(gl.getParameter(gl.RENDERER));
  } catch {
    return "";
  }
}

/** Definitions §5: hash of stable browser signals. A second check only, never used alone. */
export async function collectFingerprint(): Promise<string> {
  const signals = [
    navigator.userAgent,
    navigator.platform,
    `${screen.width}x${screen.height}x${screen.colorDepth}`,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    navigator.language,
    String(navigator.hardwareConcurrency ?? ""),
    canvasSignal(),
    webglSignal(),
  ].join("||");
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(signals));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Adds the device signals to an auth form submission. */
export async function withDeviceSignals(formData: FormData): Promise<FormData> {
  const [fingerprint, deviceToken] = await Promise.all([
    collectFingerprint().catch(() => ""),
    readStoredDeviceToken(),
  ]);
  formData.set("fingerprint", fingerprint);
  formData.set("deviceToken", deviceToken);
  return formData;
}
