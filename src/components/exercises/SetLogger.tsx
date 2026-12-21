"use client";

import { useEffect, useState, type FormEvent } from "react";
import { PageHeader } from "@/components/PageHeader";
import { useAutoSync } from "@/lib/connection";
import { loadLastSession } from "@/lib/exercises/db";
import { newId, record, useOffline } from "@/lib/exercises/offline";
import { lastSession, sortSets } from "@/lib/exercises/outbox";
import { formatSet, parseSet, setFields } from "@/lib/exercises/format";
import {
  TEMPLATES,
  type Exercise,
  type SetRow,
  type SetValues,
  type TemplateKey,
} from "@/lib/exercises/types";
import { formatLogicalDate, type LogicalDate } from "@/lib/logical-date";
import type { Shared } from "./ExercisesScreen";
import { RenameExercise } from "./RenameExercise";

type Typed = Partial<Record<keyof SetValues, string>>;

const toTyped = (exercise: Exercise, values: SetValues | undefined): Typed =>
  Object.fromEntries(setFields(exercise).map((f) => [f.key, values?.[f.key]?.toString() ?? ""]));

/**
 * Log the sets of one exercise. Each set is saved on the phone the moment it
 * is added, and sent to the database in the background.
 */
export function SetLogger({
  date,
  today,
  log,
  link,
  reload,
  template,
  exercise,
}: Shared & { template: TemplateKey; exercise: Exercise }) {
  const sets = sortSets(log.sets.filter((s) => s.template === template && s.exercise_id === exercise.id));
  const [editing, setEditing] = useState<SetRow | null>(null);

  // Previous session of this exercise, shown for reference while logging. It
  // comes from the workouts kept on the phone, so it works without signal.
  const offline = useOffline();
  const kept = lastSession(offline.days, offline.outbox, exercise.id, date);

  // Not done in the months kept on the phone: ask the database, but only on Wi-Fi.
  const lastKey = `${exercise.id}:${date}`;
  const [fetched, setFetched] = useState<{ key: string; data: { date: LogicalDate; sets: SetRow[] } | null } | null>(
    null,
  );
  const auto = useAutoSync();
  const needFetch = kept === null && auto;
  useEffect(() => {
    if (!needFetch) return;
    let cancelled = false;
    const key = `${exercise.id}:${date}`;
    loadLastSession(exercise.id, date)
      .then((data) => !cancelled && setFetched({ key, data }))
      .catch(() => !cancelled && setFetched({ key, data: null }));
    return () => {
      cancelled = true;
    };
  }, [needFetch, exercise.id, date]);
  const previous = kept ? { data: kept } : fetched && fetched.key === lastKey ? fetched : auto ? null : { data: null };

  // Start the inputs from the set being edited, else the last set today, else last session's first set.
  const startFrom: SetValues | undefined = editing ?? sets.at(-1) ?? previous?.data?.sets[0];

  // Counts saves, to clear the inputs after each one.
  const [saves, setSaves] = useState(0);

  function save(values: SetValues) {
    setSaves(saves + 1);
    if (editing) {
      record({ kind: "updateSet", date, cid: editing.cid, values });
      setEditing(null);
    } else {
      const set_no = Math.max(0, ...sets.map((s) => s.set_no)) + 1;
      record({ kind: "addSet", date, set: { cid: newId(), template, exercise_id: exercise.id, set_no, ...values } });
    }
  }

  function remove(set: SetRow) {
    record({ kind: "deleteSet", date, cid: set.cid, template });
    if (editing?.cid === set.cid) setEditing(null);
  }

  return (
    <>
      <PageHeader
        title={exercise.name}
        subtitle={`${TEMPLATES[template].label} · ${date === today ? "Today" : formatLogicalDate(date)}`}
        backHref={link({ t: template })}
      />
      <RenameExercise exercise={exercise} onRenamed={reload} />

      <section className="card mb-4">
        <h2 className="text-sm text-neutral-400">Last session</h2>
        {!previous && <p className="text-neutral-500">Loading…</p>}
        {previous && !previous.data && (
          <p className="text-neutral-500">{auto ? "No earlier session." : "No recent session on this phone."}</p>
        )}
        {previous?.data && (
          <>
            <p className="text-sm text-neutral-500">{formatLogicalDate(previous.data.date)}</p>
            <ol className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
              {previous.data.sets.map((set, index) => (
                <li key={set.cid}>
                  <span className="text-neutral-500">{index + 1}.</span> {formatSet(exercise, set)}
                </li>
              ))}
            </ol>
          </>
        )}
      </section>

      <h2 className="mb-2 text-lg font-semibold">{date === today ? "Today" : "That day"}</h2>
      {sets.length === 0 ? (
        <p className="mb-4 text-neutral-500">No sets yet.</p>
      ) : (
        <ol className="mb-4 flex flex-col gap-1.5">
          {sets.map((set, index) => (
            <li
              key={set.cid}
              className={`flex min-h-13 items-center gap-2 rounded-xl border px-3 ${
                editing?.cid === set.cid ? "border-emerald-500 bg-neutral-900" : "border-neutral-800 bg-neutral-900"
              }`}
            >
              <span className="w-14 text-neutral-400">Set {index + 1}</span>
              <span className="flex-1 text-lg">{formatSet(exercise, set)}</span>
              <button
                type="button"
                className="h-10 px-2 text-sm text-neutral-300"
                onClick={() => setEditing(editing?.cid === set.cid ? null : set)}
              >
                {editing?.cid === set.cid ? "Cancel" : "Edit"}
              </button>
              <button
                type="button"
                className="h-10 px-2 text-sm text-red-300"
                onClick={() => {
                  if (window.confirm(`Delete set ${index + 1}?`)) remove(set);
                }}
              >
                Delete
              </button>
            </li>
          ))}
        </ol>
      )}

      <SetForm
        // A new key resets the inputs: after each save, and when editing starts or
        // stops. Never because something loaded, which would wipe what is being typed.
        key={`${saves}:${editing?.cid ?? "new"}`}
        exercise={exercise}
        initial={toTyped(exercise, startFrom)}
        label={editing ? `Save set ${sets.findIndex((s) => s.cid === editing.cid) + 1}` : `Add set ${sets.length + 1}`}
        onSave={save}
      />
    </>
  );
}

function SetForm({
  exercise,
  initial,
  label,
  onSave,
}: {
  exercise: Exercise;
  initial: Typed;
  label: string;
  onSave: (values: SetValues) => void;
}) {
  const fields = setFields(exercise);
  // Only what was typed is kept here, so suggested numbers that arrive late fill
  // the untouched boxes and leave the rest alone.
  const [edits, setEdits] = useState<Typed>({});
  const typed: Typed = { ...initial, ...edits };
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = parseSet(exercise, typed);
    if (!parsed.ok) return setError(parsed.error);
    setError(null);
    onSave(parsed.values);
  }

  return (
    <form onSubmit={submit} className="card flex flex-col gap-3">
      <div className={`grid gap-2 ${fields.length === 1 ? "grid-cols-1" : fields.length === 2 ? "grid-cols-2" : "grid-cols-3"}`}>
        {fields.map((field) => (
          <label key={field.key} className="flex flex-col gap-1">
            <span className="text-xs text-neutral-400">
              {field.label}
              {field.optional ? " (optional)" : ""}
            </span>
            <input
              type="number"
              inputMode={field.whole ? "numeric" : "decimal"}
              min="0"
              step="any"
              value={typed[field.key] ?? ""}
              onChange={(e) => setEdits({ ...edits, [field.key]: e.target.value })}
              onFocus={(e) => e.target.select()}
              className="field h-14 px-2 text-center text-xl"
            />
          </label>
        ))}
      </div>
      {error && <p className="text-sm text-red-400">{error}</p>}
      <button type="submit" className="btn-primary h-14 text-lg">
        {label}
      </button>
    </form>
  );
}
