import type { LogicalDate } from "../logical-date";
import { currentUserId, getSupabase } from "../supabase/client";
import type { Op } from "./outbox";
import type { BaseList, CardioRow, DayLog, Exercise, ExerciseType, SetRow } from "./types";

/**
 * Talking to the database for Exercises. Screens do not call the loaders and
 * senders here directly: they go through ./offline, which keeps a copy on the
 * phone and sends changes when there is a connection.
 */

const SET_COLUMNS = "client_id, exercise_id, set_no, reps, weight_kg, seconds, box_height_in";

/** How long one request may take before it counts as "no connection". */
const TIMEOUT_MS = 10_000;
const timeout = () => AbortSignal.timeout(TIMEOUT_MS);

/**
 * A failed request. "transient" means it may work later (no connection,
 * timed out, server hiccup, login needs refreshing); otherwise the database
 * refused it and retrying the same thing will not help.
 */
export class DbError extends Error {
  constructor(
    message: string,
    readonly transient: boolean,
  ) {
    super(message);
  }
}

type Result<T> = { data: T; error: { message: string; code?: string } | null; status: number };

function check<T>(result: Result<T>): T {
  const { error, status } = result;
  if (!error) return result.data;
  const authProblem = status === 401 || error.code === "PGRST301" || error.code === "PGRST303";
  const transient = !error.code || status === 0 || status === 408 || status >= 500 || authProblem;
  throw new DbError(transient ? "No connection." : error.message, transient);
}

/** Run a request, turning a network failure or timeout into a transient DbError. */
async function run<T>(request: PromiseLike<Result<T>>): Promise<T> {
  let result: Result<T>;
  try {
    result = await request;
  } catch {
    throw new DbError("No connection.", true);
  }
  return check(result);
}

/* ------------------------------------------------------------------ loading */

export async function loadExercises(): Promise<Exercise[]> {
  return run(
    getSupabase()
      .from("exercises")
      .select("id, name, type, base_list, assisted, cardio_kind, sort_order")
      .eq("archived", false)
      .order("sort_order")
      .order("name")
      .abortSignal(timeout()),
  ) as Promise<Exercise[]>;
}

type SessionRow = {
  date: LogicalDate;
  template: string;
  sets: (Omit<SetRow, "cid" | "template"> & { client_id: string })[];
};
type CardioDbRow = { date: LogicalDate; client_id: string; exercise_id: number; fields: Record<string, number> };

/** Everything logged under Exercises for each day from "from" to "to" (inclusive). */
export async function loadDays(from: LogicalDate, to: LogicalDate): Promise<Record<LogicalDate, DayLog>> {
  const db = getSupabase();
  const signal = timeout();
  const [sessions, cardio, rest] = await Promise.all([
    run(
      db
        .from("workout_sessions")
        .select(`date, template, sets(${SET_COLUMNS})`)
        .gte("date", from)
        .lte("date", to)
        .order("created_at")
        .abortSignal(signal),
    ) as Promise<SessionRow[]>,
    run(
      db
        .from("cardio_sessions")
        .select("date, client_id, exercise_id, fields")
        .gte("date", from)
        .lte("date", to)
        .order("created_at")
        .abortSignal(signal),
    ) as Promise<CardioDbRow[]>,
    run(db.from("rest_days").select("date").gte("date", from).lte("date", to).abortSignal(signal)) as Promise<
      { date: LogicalDate }[]
    >,
  ]);

  const days: Record<LogicalDate, DayLog> = {};
  const day = (date: LogicalDate) => (days[date] ??= { templates: [], sets: [], cardio: [], rest: false });

  for (const session of sessions) {
    if (session.sets.length === 0) continue;
    const log = day(session.date);
    log.templates.push(session.template);
    for (const { client_id, ...set } of session.sets) {
      log.sets.push({ ...set, cid: client_id, template: session.template });
    }
  }
  for (const { date, client_id, exercise_id, fields } of cardio) {
    day(date).cardio.push({ cid: client_id, exercise_id, fields } satisfies CardioRow);
  }
  for (const { date } of rest) day(date).rest = true;
  for (const log of Object.values(days)) log.sets.sort((a, b) => a.set_no - b.set_no);
  return days;
}

/** The most recent earlier day this exercise was done, straight from the database. */
export async function loadLastSession(
  exerciseId: number,
  before: LogicalDate,
): Promise<{ date: LogicalDate; sets: SetRow[] } | null> {
  const data = (await run(
    getSupabase()
      .from("workout_sessions")
      .select(`date, template, sets!inner(${SET_COLUMNS})`)
      .eq("sets.exercise_id", exerciseId)
      .lt("date", before)
      .order("date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(1)
      .abortSignal(timeout()),
  )) as SessionRow[];
  if (data.length === 0) return null;
  const { date, template, sets } = data[0];
  return {
    date,
    sets: sets
      .map(({ client_id, ...set }) => ({ ...set, cid: client_id, template }))
      .sort((a, b) => a.set_no - b.set_no),
  };
}

/* ------------------------------------------------------------------ sending */

/**
 * Send one queued change to the database. Every change can safely be sent
 * more than once (a retry after a dropped connection stores it only once).
 */
export async function sendOp(op: Op): Promise<void> {
  const db = getSupabase();
  const signal = timeout();
  const user_id = await currentUserId();

  switch (op.kind) {
    case "addSet": {
      const { cid, template, ...set } = op.set;
      const session_id = await ensureSession(op.date, template, user_id, signal);
      await run(
        db
          .from("sets")
          .upsert(
            { user_id, session_id, client_id: cid, ...set },
            { onConflict: "user_id,client_id", ignoreDuplicates: true },
          )
          .abortSignal(signal),
      );
      return;
    }
    case "updateSet":
      await run(db.from("sets").update(op.values).eq("client_id", op.cid).abortSignal(signal));
      return;
    case "deleteSet": {
      await run(db.from("sets").delete().eq("client_id", op.cid).abortSignal(signal));
      // A session left with no sets is removed too, so it does not count as a workout.
      const sessions = (await run(
        db
          .from("workout_sessions")
          .select("id, sets(client_id)")
          .eq("date", op.date)
          .eq("template", op.template)
          .abortSignal(signal),
      )) as { id: number; sets: unknown[] }[];
      for (const session of sessions.filter((s) => s.sets.length === 0)) {
        await run(db.from("workout_sessions").delete().eq("id", session.id).abortSignal(signal));
      }
      return;
    }
    case "addCardio":
      await run(
        db
          .from("cardio_sessions")
          .upsert(
            {
              user_id,
              date: op.date,
              client_id: op.row.cid,
              exercise_id: op.row.exercise_id,
              fields: op.row.fields,
            },
            { onConflict: "user_id,client_id", ignoreDuplicates: true },
          )
          .abortSignal(signal),
      );
      await run(db.from("rest_days").delete().eq("date", op.date).abortSignal(signal));
      return;
    case "deleteCardio":
      await run(db.from("cardio_sessions").delete().eq("client_id", op.cid).abortSignal(signal));
      return;
    case "rest":
      await run(
        op.rest
          ? db.from("rest_days").upsert({ user_id, date: op.date }, { onConflict: "user_id,date" }).abortSignal(signal)
          : db.from("rest_days").delete().eq("date", op.date).abortSignal(signal),
      );
      return;
  }
}

/**
 * The session for this template on this day, created if it does not exist yet.
 * Logging a workout also cancels a "Did nothing today" for that day.
 */
async function ensureSession(date: LogicalDate, template: string, user_id: string, signal: AbortSignal) {
  const db = getSupabase();
  const session = (await run(
    db
      .from("workout_sessions")
      .upsert({ user_id, date, template }, { onConflict: "user_id,date,template" })
      .select("id")
      .abortSignal(signal)
      .single(),
  )) as { id: number } | null;
  await run(db.from("rest_days").delete().eq("date", date).abortSignal(signal));
  if (!session) throw new DbError("Could not start the workout session.", false);
  return session.id;
}

/* ------------------------------------------- exercise list (online only) */

export async function addExercise(entry: {
  name: string;
  type: ExerciseType;
  base_list: BaseList;
  sort_order: number;
}): Promise<void> {
  const user_id = await currentUserId();
  const { error } = await getSupabase().from("exercises").insert({ user_id, ...entry }).abortSignal(timeout());
  if (error) throw new Error(nameError(error));
}

/** Rename an exercise. Past logs point at the exercise itself, so they show the new name too. */
export async function renameExercise(id: number, name: string): Promise<void> {
  const { error } = await getSupabase().from("exercises").update({ name }).eq("id", id).abortSignal(timeout());
  if (error) throw new Error(nameError(error));
}

function nameError(error: { code?: string; message: string }): string {
  if (error.code === "23505") return "An exercise with that name already exists.";
  if (!error.code) return "No connection. Adding or renaming exercises needs the internet.";
  return error.message;
}
