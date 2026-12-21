"use client";

import { useSyncExternalStore } from "react";
import { autoSync, onConnectionChange } from "../connection";
import { addDays, logicalDate, type LogicalDate } from "../logical-date";
import { currentUserId } from "../supabase/client";
import { DbError, loadDays, loadExercises, sendOp } from "./db";
import { applyOp, emptyDay, enqueue, viewDay, type Op } from "./outbox";
import type { DayLog, Exercise } from "./types";

/**
 * Exercises work offline. Everything is saved on the phone first and shown
 * at once; a queue of changes is then sent to the database in the background
 * on Wi-Fi, or over any connection when "Sync now" is tapped. A copy of the exercise list and the last few
 * months of workouts is also kept on the phone, so the screens (including
 * "Last session") open in the gym without signal.
 *
 * Kept in the browser's local storage. Nothing here is secret.
 */

/** Days of past workouts kept on the phone (for "Last session" and browsing). */
const KEEP_DAYS = 120;
/** How often the kept copy of past workouts is refreshed. */
const RECENT_REFRESH_MS = 6 * 60 * 60 * 1000;
/** How often to try sending again while changes are waiting. */
const RETRY_MS = 30_000;

const STORAGE_KEY = "360:exercises:v1";

export type OfflineState = {
  exercises: Exercise[] | null;
  /** Days as last read from the database (without waiting changes). */
  days: Record<LogicalDate, DayLog>;
  /** Changes waiting to be sent, oldest first. */
  outbox: Op[];
  /** When the kept copy of past workouts was last refreshed (ms). */
  recentAt: number;
  /** Set when the database refused a change (not just "no connection"). */
  syncError: string | null;
  syncing: boolean;
};

const initial: OfflineState = {
  exercises: null,
  days: {},
  outbox: [],
  recentAt: 0,
  syncError: null,
  syncing: false,
};

let state: OfflineState = initial;
let loaded = false;
const listeners = new Set<() => void>();

function read(): OfflineState {
  if (!loaded && typeof window !== "undefined") {
    loaded = true;
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
      if (saved) state = { ...initial, ...saved, syncing: false };
    } catch {
      // Storage unavailable or damaged: start empty.
    }
  }
  return state;
}

function write(next: Partial<OfflineState>) {
  state = { ...read(), ...next };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...state, syncing: false }));
  } catch {
    // Storage full or blocked: keep working from memory.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  startBackgroundSync();
  return () => listeners.delete(listener);
}

/** The Exercises data kept on the phone; re-renders when it changes. */
export function useOffline(): OfflineState {
  return useSyncExternalStore(subscribe, read, () => initial);
}

/** One day as the screen should show it: saved copy plus waiting changes. */
export function dayView(current: OfflineState, date: LogicalDate): DayLog {
  return viewDay(current.days[date], current.outbox, date);
}

/** One day as kept on the phone, including changes not sent yet (outside React). */
export const localDay = (date: LogicalDate): DayLog => dayView(read(), date);

/**
 * True if the database may hold entries for this day that the phone has not
 * seen. Days since the last refresh are only ever logged on this phone, so
 * those are complete even though they were never read back.
 */
export const mayBeMissing = (current: OfflineState, date: LogicalDate) =>
  !(date in current.days) && (current.recentAt === 0 || date < logicalDate(new Date(current.recentAt)));

/* ------------------------------------------------------------------ changes */

/** Save a change on the phone, and send it if on Wi-Fi. Never waits for the network. */
export function record(op: Op) {
  // The change being sent right now must stay as it is; fold only into the rest.
  const outbox = read().outbox;
  const locked = syncing ? 1 : 0;
  write({ outbox: [...outbox.slice(0, locked), ...enqueue(outbox.slice(locked), op)] });
  void syncNow();
}

/** Drop the oldest waiting change (used when the database keeps refusing it). */
export function discardFirst() {
  if (syncing) return;
  write({ outbox: read().outbox.slice(1), syncError: null });
  void syncNow();
}

export const newId = () => crypto.randomUUID();

/* -------------------------------------------------------------- refreshing */

/**
 * Each successful send bumps this. A copy fetched before a send finished may
 * not include that change yet, so it is thrown away instead of saved.
 */
let generation = 0;

/** Fetch the exercise list and the given day from the database, if a connection works. */
export async function refresh(date: LogicalDate, today: LogicalDate): Promise<void> {
  const started = generation;
  const needRecent = Date.now() - read().recentAt > RECENT_REFRESH_MS;
  const recentFrom = addDays(today, -KEEP_DAYS);

  // Signed out, the database answers "nothing" instead of refusing. Stop here
  // so that never replaces the copy on the phone.
  await currentUserId();

  const [exercises, day, recent] = await Promise.all([
    loadExercises(),
    loadDays(date, date),
    needRecent ? loadDays(recentFrom, today) : Promise.resolve(null),
  ]);
  // A day with nothing logged comes back missing: remember it as empty.
  const fresh: Record<LogicalDate, DayLog> = {};
  if (recent) for (const d of listDates(recentFrom, today)) fresh[d] = recent[d] ?? emptyDay();
  fresh[date] = day[date] ?? emptyDay();

  if (generation !== started) {
    write({ exercises });
    return;
  }
  const cutoff = addDays(today, -KEEP_DAYS - 30);
  const kept = Object.fromEntries(Object.entries(read().days).filter(([d]) => d >= cutoff || d === date));
  write({
    exercises,
    days: { ...kept, ...fresh },
    ...(needRecent ? { recentAt: Date.now() } : {}),
  });
}

function listDates(from: LogicalDate, to: LogicalDate): LogicalDate[] {
  const dates: LogicalDate[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
  return dates;
}

/** After adding or renaming an exercise (online only), fetch the list again. */
export async function refreshExercises(): Promise<void> {
  write({ exercises: await loadExercises() });
}

/* ------------------------------------------------------------------ sending */

let syncing = false;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Send waiting changes, oldest first, until done or the connection fails.
 * By itself this only happens on Wi-Fi; "Sync now" uses any connection.
 */
export async function syncNow({ anyConnection = false } = {}): Promise<void> {
  if (syncing || typeof window === "undefined") return;
  clearTimeout(retryTimer);
  if (read().outbox.length === 0) return;
  if (!anyConnection && !autoSync()) return;

  syncing = true;
  write({ syncing: true });
  try {
    // Checked each time: the phone may leave Wi-Fi halfway through.
    while (read().outbox.length > 0 && (anyConnection || autoSync())) {
      const op = read().outbox[0];
      try {
        await withTimeout(sendOp(op), 20_000);
      } catch (error) {
        // The database refused it: show why. No connection: just try again later.
        const refused = error instanceof DbError && !error.transient;
        write({ syncError: refused ? error.message : null });
        break;
      }
      generation++;
      const current = read();
      // The change is in the database now: fold it into the saved copy of the day.
      const day = current.days[op.date] ?? (mayBeMissing(current, op.date) ? null : emptyDay());
      write({
        // The change being sent is locked at the front of the queue (see record).
        outbox: current.outbox.slice(1),
        days: day ? { ...current.days, [op.date]: applyOp(day, op) } : current.days,
        syncError: null,
      });
    }
  } finally {
    syncing = false;
    write({ syncing: false });
    if (read().outbox.length > 0) retryTimer = setTimeout(() => void syncNow(), RETRY_MS);
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new DbError("No connection.", true)), ms)),
  ]);
}

let started = false;

/** Try sending whenever the phone joins Wi-Fi or the app comes back to the front. */
function startBackgroundSync() {
  if (started || typeof window === "undefined") return;
  started = true;
  onConnectionChange(() => void syncNow());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void syncNow();
  });
  void syncNow();
}
