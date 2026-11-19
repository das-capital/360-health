"use client";

import { useEffect } from "react";
import { describePending } from "@/lib/exercises/outbox";
import { discardFirst, syncNow, useOffline } from "@/lib/exercises/offline";
import { OFFLINE_PAGES, registerServiceWorker } from "@/lib/service-worker";

/**
 * On every screen: keeps the offline copy of the app up to date, keeps sending
 * waiting Exercises changes, and shows a small line while any are waiting.
 */
export function OfflineSupport() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    registerServiceWorker()
      .then(() => navigator.serviceWorker.ready)
      .then((registration) => registration.active?.postMessage({ type: "warm", pages: OFFLINE_PAGES }))
      .catch(() => {
        // No offline copy this time; the app still works online.
      });
  }, []);

  const { outbox, syncing, syncError } = useOffline();
  if (outbox.length === 0) return null;

  return (
    <div className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-10 px-4 pb-2">
      <div
        className={`mx-auto flex max-w-md items-center gap-3 rounded-xl border px-3 py-2 text-sm ${
          syncError ? "border-red-500/50 bg-neutral-900 text-red-200" : "border-neutral-700 bg-neutral-900 text-neutral-300"
        }`}
        role="status"
      >
        <span className="flex-1">
          {syncError
            ? `Couldn't save an exercise entry online: ${syncError}`
            : `${describePending(outbox)} saved on this phone, ${syncing ? "sending…" : "will send when online"}`}
        </span>
        {syncError ? (
          <>
            <button type="button" className="h-9 px-1 text-emerald-400" onClick={() => void syncNow()}>
              Retry
            </button>
            <button
              type="button"
              className="h-9 px-1 text-red-300"
              onClick={() => {
                if (window.confirm("Throw away this entry? It was never saved online.")) discardFirst();
              }}
            >
              Discard
            </button>
          </>
        ) : (
          !syncing && (
            <button type="button" className="h-9 px-1 text-emerald-400" onClick={() => void syncNow()}>
              Send now
            </button>
          )
        )}
      </div>
    </div>
  );
}
