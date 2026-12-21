"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { useAutoSync } from "@/lib/connection";
import { dayView, mayBeMissing, refresh, refreshExercises, useOffline } from "@/lib/exercises/offline";
import { isTemplate, type DayLog, type Exercise } from "@/lib/exercises/types";
import { useLogicalToday } from "@/lib/hooks";
import { isLogicalDate, type LogicalDate } from "@/lib/logical-date";
import { CardioForm, CardioList } from "./Cardio";
import { Hub } from "./Hub";
import { SetLogger } from "./SetLogger";
import { TemplateScreen } from "./TemplateScreen";

/** Where a link inside Exercises points: a template (or "cardio"), an exercise, a day. */
export type Target = { t?: string; e?: number; d?: LogicalDate };
export type LinkTo = (target?: Target) => string;

/** What every Exercises screen needs. */
export type Shared = {
  date: LogicalDate;
  today: LogicalDate;
  exercises: Exercise[];
  log: DayLog;
  link: LinkTo;
  /** Fetch the exercise list again after adding or renaming one (needs internet). */
  reload: () => Promise<void>;
};

/** Switch screen without asking the server, so it never waits for a signal. */
const replaceScreen = (href: string) => window.history.replaceState(null, "", href);

/**
 * Exercises is one page whose screen is chosen by the address:
 *   /exercises                  the day's hub
 *   /exercises?t=push           a template's pick-list
 *   /exercises?t=push&e=12      logging sets for one exercise
 *   /exercises?t=cardio         cardio list
 *   /exercises?t=cardio&e=60    logging one cardio session
 * "d" carries the day when it is not today. Using the address means the
 * phone's back button moves one screen back instead of leaving Exercises.
 */
export function ExercisesScreen() {
  const params = useSearchParams();
  const today = useLogicalToday();

  const d = params.get("d");
  const date = today && d && isLogicalDate(d) && d <= today ? d : today;
  const t = params.get("t");
  const e = Number(params.get("e")) || null;

  // Shown at once from the copy on the phone; refreshed from the database on Wi-Fi.
  const offline = useOffline();
  const [error, setError] = useState<{ date: LogicalDate; message: string } | null>(null);

  const auto = useAutoSync();
  // With nothing on the phone at all, any connection will do.
  const mayLoad = auto || !offline.exercises;

  useEffect(() => {
    if (!date || !today || !mayLoad) return;
    let cancelled = false;
    refresh(date, today)
      .then(() => !cancelled && setError(null))
      .catch((err: Error) => !cancelled && setError({ date, message: err.message }));
    return () => {
      cancelled = true;
    };
  }, [date, today, mayLoad]);

  const reload = useCallback(async () => {
    await refreshExercises();
  }, []);

  const exercises = offline.exercises;

  const link: LinkTo = useCallback(
    (target = {}) => {
      const query = new URLSearchParams();
      const day = target.d ?? date;
      if (day && day !== today) query.set("d", day);
      if (target.t) query.set("t", target.t);
      if (target.e) query.set("e", String(target.e));
      const text = query.toString();
      return text ? `/exercises?${text}` : "/exercises";
    },
    [date, today],
  );

  const failed = error && error.date === date ? error.message : null;

  // An empty list or a missing column both mean the Phase 3 SQL has not been run yet.
  if (exercises?.length === 0 || (failed && /does not exist/i.test(failed))) {
    return (
      <>
        <PageHeader title="Exercises" />
        <p className="card text-amber-200">
          The exercise lists are not in the database yet. Run{" "}
          <code>supabase/migrations/0003_exercises.sql</code> in the Supabase SQL Editor, then reload.
        </p>
      </>
    );
  }
  // Nothing kept on the phone yet, and the database can't be reached.
  if (!exercises && failed) {
    return (
      <>
        <PageHeader title="Exercises" />
        <p className="card border-red-500/40 text-red-300">
          {failed === "No connection."
            ? "No connection, and the exercise list isn't saved on this phone yet. Open Exercises once with internet, and it will work offline after that."
            : failed}
        </p>
      </>
    );
  }
  if (!today || !date || !exercises) {
    return (
      <>
        <PageHeader title="Exercises" />
        <p className="text-neutral-500">Loading…</p>
      </>
    );
  }

  const log = dayView(offline, date);
  const shared: Shared = { date, today, exercises, log, link, reload };
  const exercise = e ? exercises.find((x) => x.id === e) : undefined;

  if (t === "cardio") {
    return exercise?.type === "cardio" ? (
      <CardioForm {...shared} exercise={exercise} onDone={() => replaceScreen(link({ t: "cardio" }))} />
    ) : (
      <CardioList {...shared} />
    );
  }
  if (isTemplate(t)) {
    return exercise && exercise.type !== "cardio" ? (
      <SetLogger {...shared} template={t} exercise={exercise} />
    ) : (
      <TemplateScreen {...shared} template={t} />
    );
  }
  return (
    <Hub
      {...shared}
      // Not on Wi-Fi, and this day was never loaded: earlier entries may be missing from view.
      unknownDay={(!auto || Boolean(failed)) && mayBeMissing(offline, date)}
      onLoadDay={() => refresh(date, today)}
      onDate={(next) => replaceScreen(link({ d: next }))}
    />
  );
}
