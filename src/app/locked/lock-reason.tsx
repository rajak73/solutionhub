"use client";

import { useSyncExternalStore } from "react";
import { recallLock, type LockInfo } from "@/lib/api-client";

const noop = () => () => {};

/** Owner decision: tell a locked user what happened (device type and time, never IPs). */
export function LockReason() {
  const raw = useSyncExternalStore(noop, () => sessionStorage.getItem("sdal_lock_info"), () => null);
  if (!raw) return null;
  const lock: LockInfo | null = recallLock();
  if (!lock) return null;

  const when = lock.at
    ? new Date(lock.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : null;
  return (
    <div role="status" className="mt-6 rounded-2xl border-2 border-pink/40 bg-pink-soft p-5 text-left text-[15px]">
      <p className="font-semibold">What happened</p>
      {lock.reason === "BANNED" ? (
        <p className="mt-1">This account has been disabled by an admin.</p>
      ) : (
        <p className="mt-1">
          Someone logged in to this account from a new device
          {lock.device && (
            <>
              : <strong>{lock.device}</strong>
            </>
          )}
          {when && (
            <>
              {" "}
              on <strong>{when}</strong>
            </>
          )}
          .
        </p>
      )}
    </div>
  );
}
