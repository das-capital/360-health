"use client";

import { PhoneLink as Link } from "@/components/PhoneLink";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { dayView, useOffline } from "@/lib/exercises/offline";
import { useLogicalToday } from "@/lib/hooks";
import { formatLogicalDate, type LogicalDate } from "@/lib/logical-date";
import { keepChecklist, loadChecklist, readChecklist, withLocalExercise, type Item } from "@/lib/today";

/** After this long without an answer, say the numbers may be old. */
const GIVE_UP_MS = 20_000;

export default function TodayPage() {
  const today = useLogicalToday();
  const [loaded, setLoaded] = useState<{ date: LogicalDate; items: Item[] } | null>(null);
  const [failed, setFailed] = useState<LogicalDate | null>(null);
  const offline = useOffline();

  useEffect(() => {
    if (!today) return;
    let cancelled = false;
    const timer = setTimeout(() => setFailed(today), GIVE_UP_MS);
    loadChecklist(today)
      .then((items) => {
        if (cancelled) return;
        keepChecklist(today, items);
        setLoaded({ date: today, items });
      })
      .catch(() => !cancelled && setFailed(today))
      .finally(() => clearTimeout(timer));
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [today]);

  // Shown at once from the copy on the phone, until the database answers.
  const kept = useMemo(() => (today ? readChecklist(today) : null), [today]);
  // Ignore a checklist that belongs to a previous day (e.g. after the 4 am rollover).
  const fresh = loaded && loaded.date === today ? loaded.items : null;
  const shown = fresh ?? kept;
  const items = shown && today ? withLocalExercise(shown, dayView(offline, today)) : null;
  const pending = items?.filter((item) => !item.logged).length;

  return (
    <>
      <PageHeader title="Today" subtitle={today ? formatLogicalDate(today) : " "} />

      {items && (
        <>
          <p className="mb-3 flex justify-between gap-3 text-neutral-400">
            <span>{pending === 0 ? "Everything is logged." : `${pending} of ${items.length} still to log.`}</span>
            {!fresh && (
              <span className={failed === today ? "text-amber-200" : "text-neutral-500"} role="status">
                {failed === today ? "Couldn’t update" : "Updating…"}
              </span>
            )}
          </p>
          <ul className="flex flex-col gap-2">
            {items.map((item) => (
              <li key={item.key}>
                <Link
                  href={item.href}
                  className="card flex min-h-18 items-center gap-3 active:bg-neutral-800"
                >
                  <span
                    aria-hidden
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 text-lg font-bold ${
                      item.logged
                        ? "border-emerald-500 bg-emerald-500 text-neutral-950"
                        : "border-neutral-600"
                    }`}
                  >
                    {item.logged ? "✓" : ""}
                  </span>
                  <span className="flex-1">
                    <span className="block text-lg">{item.label}</span>
                    <span className={item.logged ? (item.tone ?? "text-emerald-400") : "text-neutral-500"}>
                      {item.logged ?? "Pending"}
                    </span>
                    {item.alert && <span className="block text-sm text-red-400">{item.alert}</span>}
                  </span>
                  <span className="text-neutral-500">›</span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
