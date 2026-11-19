import type { LogicalDate } from "../logical-date";
import type { CardioRow, DayLog, SetRow, SetValues } from "./types";

/**
 * A change made on the phone that still has to reach the database.
 * Changes are kept in order and sent one by one when there is a connection.
 */
export type Op =
  | { kind: "addSet"; date: LogicalDate; set: SetRow }
  | { kind: "updateSet"; date: LogicalDate; cid: string; values: SetValues }
  | { kind: "deleteSet"; date: LogicalDate; cid: string; template: string }
  | { kind: "addCardio"; date: LogicalDate; row: CardioRow }
  | { kind: "deleteCardio"; date: LogicalDate; cid: string }
  | { kind: "rest"; date: LogicalDate; rest: boolean };

export const emptyDay = (): DayLog => ({ templates: [], sets: [], cardio: [], rest: false });

/** The day as it looks once this change is made. Never changes the input. */
export function applyOp(log: DayLog, op: Op): DayLog {
  switch (op.kind) {
    case "addSet": {
      if (log.sets.some((s) => s.cid === op.set.cid)) return log;
      const templates = log.templates.includes(op.set.template)
        ? log.templates
        : [...log.templates, op.set.template];
      return { ...log, templates, sets: [...log.sets, op.set], rest: false };
    }
    case "updateSet":
      return {
        ...log,
        sets: log.sets.map((s) => (s.cid === op.cid ? { ...s, ...op.values } : s)),
      };
    case "deleteSet": {
      const sets = log.sets.filter((s) => s.cid !== op.cid);
      // A template left with no sets no longer counts as a workout.
      const templates = log.templates.filter((t) => sets.some((s) => s.template === t));
      return { ...log, templates, sets };
    }
    case "addCardio":
      if (log.cardio.some((c) => c.cid === op.row.cid)) return log;
      return { ...log, cardio: [...log.cardio, op.row], rest: false };
    case "deleteCardio":
      return { ...log, cardio: log.cardio.filter((c) => c.cid !== op.cid) };
    case "rest":
      return { ...log, rest: op.rest };
  }
}

/** A day with all of its waiting changes applied, i.e. what the screen shows. */
export function viewDay(saved: DayLog | undefined, outbox: Op[], date: LogicalDate): DayLog {
  return outbox.filter((op) => op.date === date).reduce(applyOp, saved ?? emptyDay());
}

/**
 * Add a change to the queue, folding it into changes that have not been sent
 * yet where possible. For example, deleting a set that never reached the
 * database simply drops it from the queue, so nothing is sent at all.
 */
export function enqueue(outbox: Op[], op: Op): Op[] {
  switch (op.kind) {
    case "updateSet": {
      const index = outbox.findIndex((o) => o.kind === "addSet" && o.set.cid === op.cid);
      if (index >= 0) {
        const add = outbox[index] as Extract<Op, { kind: "addSet" }>;
        const merged: Op = { ...add, set: { ...add.set, ...op.values } };
        return outbox.map((o, i) => (i === index ? merged : o));
      }
      // Only the latest edit of a set matters.
      return [...outbox.filter((o) => !(o.kind === "updateSet" && o.cid === op.cid)), op];
    }
    case "deleteSet": {
      const pendingAdd = outbox.some((o) => o.kind === "addSet" && o.set.cid === op.cid);
      const rest = outbox.filter(
        (o) => !((o.kind === "addSet" && o.set.cid === op.cid) || (o.kind === "updateSet" && o.cid === op.cid)),
      );
      return pendingAdd ? rest : [...rest, op];
    }
    case "deleteCardio": {
      const pendingAdd = outbox.some((o) => o.kind === "addCardio" && o.row.cid === op.cid);
      const rest = outbox.filter((o) => !(o.kind === "addCardio" && o.row.cid === op.cid));
      return pendingAdd ? rest : [...rest, op];
    }
    case "rest":
      return [...outbox.filter((o) => !(o.kind === "rest" && o.date === op.date)), op];
    default:
      return [...outbox, op];
  }
}

/**
 * The most recent earlier day this exercise was done, with its sets, from the
 * days kept on the phone (including changes not sent yet).
 */
export function lastSession(
  days: Record<LogicalDate, DayLog>,
  outbox: Op[],
  exerciseId: number,
  before: LogicalDate,
): { date: LogicalDate; sets: SetRow[] } | null {
  const dates = new Set<LogicalDate>([...Object.keys(days), ...outbox.map((op) => op.date)]);
  const earlier = [...dates].filter((d) => d < before).sort().reverse();
  for (const date of earlier) {
    const sets = viewDay(days[date], outbox, date).sets.filter((s) => s.exercise_id === exerciseId);
    if (sets.length > 0) return { date, sets: sortSets(sets) };
  }
  return null;
}

/** Sets in the order they were done. */
export function sortSets(sets: SetRow[]): SetRow[] {
  return [...sets].sort((a, b) => a.set_no - b.set_no);
}

/** How many entries (sets, cardio sessions, rest days) are waiting to be sent. */
export const describePending = (outbox: Op[]) =>
  outbox.length === 1 ? "1 change" : `${outbox.length} changes`;
