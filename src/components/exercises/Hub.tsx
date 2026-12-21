"use client";

import { useState } from "react";
import { DayPicker } from "@/components/DayPicker";
import { PageHeader } from "@/components/PageHeader";
import { PhoneLink as Link } from "@/components/PhoneLink";
import { record } from "@/lib/exercises/offline";
import { formatCardio, formatSet } from "@/lib/exercises/format";
import { TEMPLATES, templateLabel, type TemplateKey } from "@/lib/exercises/types";
import type { LogicalDate } from "@/lib/logical-date";
import type { Shared } from "./ExercisesScreen";

/** This day was never read from the database, so say so and offer to fetch it. */
function UnknownDay({ onLoad }: { onLoad: () => Promise<void> }) {
  const [status, setStatus] = useState<"idle" | "loading" | "failed">("idle");
  return (
    <div className="card mb-4 text-sm text-amber-200">
      <p>
        This day isn’t saved on the phone, so earlier entries may not show. Anything you log now is still
        saved, and syncs on Wi-Fi.
      </p>
      <button
        type="button"
        disabled={status === "loading"}
        className="mt-1 h-10 text-emerald-400"
        onClick={() => {
          setStatus("loading");
          onLoad().then(
            () => setStatus("idle"),
            () => setStatus("failed"),
          );
        }}
      >
        {status === "loading" ? "Loading…" : status === "failed" ? "Couldn’t load. Try again" : "Load it now"}
      </button>
    </div>
  );
}

/** The day's overview: what is logged, and the ways to log more. */
export function Hub({
  date,
  today,
  exercises,
  log,
  link,
  unknownDay,
  onLoadDay,
  onDate,
}: Shared & {
  unknownDay: boolean;
  onLoadDay: () => Promise<void>;
  onDate: (date: LogicalDate) => void;
}) {
  const byId = new Map(exercises.map((e) => [e.id, e]));
  const worked = log.sets.length > 0 || log.cardio.length > 0;
  const dayWord = date === today ? "today" : "that day";

  // Saved on the phone at once; sent to the database in the background.
  const rest = (value: boolean) => record({ kind: "rest", date, rest: value });

  return (
    <>
      <PageHeader title="Exercises" />
      <DayPicker date={date} today={today} onChange={onDate} />

      {unknownDay && <UnknownDay key={date} onLoad={onLoadDay} />}

      {log.rest && (
        <section className="card mb-4 flex items-center justify-between gap-3">
          <div>
            <p className="text-lg font-medium text-emerald-400">Rest day</p>
            <p className="text-sm text-neutral-400">Logged as “did nothing”.</p>
          </div>
          <button type="button" className="btn-secondary" onClick={() => rest(false)}>
            Undo
          </button>
        </section>
      )}

      {worked && (
        <section className="mb-4 flex flex-col gap-2">
          <h2 className="text-lg font-semibold">Logged {dayWord}</h2>
          {log.templates.map((template) => {
            const sets = log.sets.filter((s) => s.template === template);
            const ids = [...new Set(sets.map((s) => s.exercise_id))];
            if (ids.length === 0) return null;
            return (
              <Link key={template} href={link({ t: template })} className="card block active:bg-neutral-800">
                <p className="font-medium text-emerald-400">{templateLabel(template)}</p>
                <ul className="mt-1 flex flex-col gap-1 text-sm text-neutral-300">
                  {ids.map((id) => {
                    const exercise = byId.get(id);
                    if (!exercise) return null;
                    const own = sets.filter((s) => s.exercise_id === id);
                    return (
                      <li key={id}>
                        <span className="text-neutral-100">{exercise.name}:</span>{" "}
                        {own.map((s) => formatSet(exercise, s)).join(", ")}
                      </li>
                    );
                  })}
                </ul>
              </Link>
            );
          })}
          {log.cardio.length > 0 && (
            <Link href={link({ t: "cardio" })} className="card block active:bg-neutral-800">
              <p className="font-medium text-emerald-400">Cardio</p>
              <ul className="mt-1 flex flex-col gap-1 text-sm text-neutral-300">
                {log.cardio.map((row) => {
                  const exercise = byId.get(row.exercise_id);
                  if (!exercise?.cardio_kind) return null;
                  return (
                    <li key={row.cid}>
                      <span className="text-neutral-100">{exercise.name}:</span>{" "}
                      {formatCardio(exercise.cardio_kind, row.fields)}
                    </li>
                  );
                })}
              </ul>
            </Link>
          )}
        </section>
      )}

      <h2 className="mb-2 text-lg font-semibold">Log a workout</h2>
      <div className="grid grid-cols-2 gap-2">
        {(Object.keys(TEMPLATES) as TemplateKey[]).map((key) => (
          <Link key={key} href={link({ t: key })} className="btn-secondary h-16 text-lg">
            {TEMPLATES[key].label}
          </Link>
        ))}
        <Link href={link({ t: "cardio" })} className="btn-secondary h-16 text-lg">
          Cardio
        </Link>
      </div>

      {!worked && !log.rest && (
        <button type="button" className="btn-secondary mt-6 w-full" onClick={() => rest(true)}>
          Did nothing {dayWord}
        </button>
      )}
    </>
  );
}
