"use client";

import { useSyncExternalStore } from "react";

/**
 * Exercises only syncs by itself on Wi-Fi, so a weak mobile signal in the gym
 * is never used. "Sync now" sends over any connection.
 */

type Connection = EventTarget & { type?: string };
type Browser = { connection?: Connection; userAgentData?: { mobile?: boolean }; userAgent: string };

/** True if syncing may start by itself: on Wi-Fi, or on a computer. */
export function canAutoSync(browser: Browser): boolean {
  const type = browser.connection?.type;
  if (type && type !== "unknown") return type === "wifi" || type === "ethernet";
  // The browser doesn't say. Computers don't report it, and are not on mobile
  // data; a phone waits for "Sync now" rather than guessing.
  const phone = browser.userAgentData?.mobile ?? /Android|iPhone|iPad|Mobile/i.test(browser.userAgent);
  return !phone;
}

export const autoSync = () => typeof navigator !== "undefined" && canAutoSync(navigator as Browser);

/** Calls back when the phone moves between Wi-Fi, mobile data and no connection. */
export function onConnectionChange(callback: () => void): () => void {
  const connection = (navigator as Browser).connection;
  connection?.addEventListener("change", callback);
  window.addEventListener("online", callback);
  return () => {
    connection?.removeEventListener("change", callback);
    window.removeEventListener("online", callback);
  };
}

export const useAutoSync = () => useSyncExternalStore(onConnectionChange, autoSync, () => false);
