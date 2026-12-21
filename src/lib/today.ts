import { BAND_TEXT, sleepBand, stepsBand } from "./daily/rules";
import { templateLabel, type DayLog } from "./exercises/types";
import { loadFoodDay, loadTargets } from "./food/db";
import { judgeDay, summariseDay } from "./food/summary";
import { addDays, type LogicalDate } from "./logical-date";
import { currentUserId, getSupabase } from "./supabase/client";
import { targetFor } from "./targets";

/**
 * The Today checklist. The last one is kept on the phone, so Today opens at
 * once and is then brought up to date from the database.
 */

export type Item = {
  key: string;
  label: string;
  href: string;
  /** Short summary once logged; null while still pending. */
  logged: string | null;
  /** Shown in red, e.g. when calories are over target. */
  alert?: string;
  /** Colour of the summary (steps and sleep follow their colour rules). Green if not given. */
  tone?: string;
};

const ITEM = {
  food: { key: "food", label: "Food", href: "/food" },
  steps: { key: "steps", label: "Steps", href: "/steps" },
  sleep: { key: "sleep", label: "Last night’s sleep", href: "/sleep" },
  mobility: { key: "mobility", label: "Yesterday’s mobility", href: "/mobility" },
  exercises: { key: "exercises", label: "Exercises", href: "/exercises" },
};

const number = new Intl.NumberFormat("en-IN");

/** Today's checklist from the database. */
export async function loadChecklist(today: LogicalDate): Promise<Item[]> {
  // Signed out, the database answers "nothing", which would look like an empty day.
  await currentUserId();
  const db = getSupabase();
  const yesterday = addDays(today, -1);

  const [foodDay, targets, steps, sleep, mobility, workouts, cardio, rest] = await Promise.all([
    loadFoodDay(today),
    loadTargets(),
    db.from("steps").select("count").eq("date", today).maybeSingle(),
    db.from("sleep").select("score, skipped").eq("date", today).maybeSingle(),
    db.from("mobility").select("done").eq("date", yesterday).maybeSingle(),
    db.from("workout_sessions").select("template").eq("date", today).order("created_at"),
    db.from("cardio_sessions").select("id").eq("date", today).limit(1),
    db.from("rest_days").select("date").eq("date", today).maybeSingle(),
  ]);

  const failed = [steps, sleep, mobility, workouts, cardio, rest].find((r) => r.error);
  if (failed?.error) throw new Error(failed.error.message);

  // Food: same numbers and the same live over-target rule as the Food screen.
  const foodSummary = summariseDay(foodDay.meals, foodDay.dayTotals);
  const calories = judgeDay(foodSummary, targets, today, today).calories;
  let food: string | null = null;
  if (foodSummary) {
    food = `${number.format(calories.value ?? 0)} cal`;
    if (calories.target !== null) food += ` of ${number.format(calories.target)}`;
  }
  const foodAlert = calories.over !== null ? `Over target by ${number.format(calories.over)} cal` : undefined;

  let exercise: string | null = null;
  const done = (workouts.data ?? []).map((w) => templateLabel(w.template));
  if ((cardio.data?.length ?? 0) > 0) done.push("Cardio");
  if (done.length > 0) exercise = done.join(", ");
  else if (rest.data) exercise = "Rest day";

  return [
    { ...ITEM.food, logged: food, alert: foodAlert },
    {
      ...ITEM.steps,
      logged: steps.data ? `${number.format(steps.data.count)} steps` : null,
      tone: steps.data
        ? BAND_TEXT[stepsBand(steps.data.count, targetFor(targets, "steps", today)?.value ?? null)]
        : undefined,
    },
    {
      ...ITEM.sleep,
      logged: sleep.data ? (sleep.data.skipped ? "Skipped" : `Score ${sleep.data.score}`) : null,
      tone: sleep.data ? BAND_TEXT[sleepBand(sleep.data.skipped ? null : sleep.data.score)] : undefined,
    },
    {
      ...ITEM.mobility,
      logged: mobility.data ? (mobility.data.done ? "Done" : "Not done") : null,
      tone: mobility.data && !mobility.data.done ? "text-red-400" : undefined,
    },
    { ...ITEM.exercises, logged: exercise },
  ];
}

/* --------------------------------------------------- the copy on the phone */

const STORAGE_KEY = "360:today:v1";

/**
 * What to show before the database has answered: the kept checklist if it is
 * for this day, otherwise (first use, or a new day) everything pending.
 */
export function startingChecklist(saved: string | null, today: LogicalDate): Item[] {
  try {
    const kept = JSON.parse(saved ?? "null") as { date: LogicalDate; items: Item[] } | null;
    if (kept?.date === today && Array.isArray(kept.items)) return kept.items;
  } catch {
    // Damaged copy: start fresh.
  }
  return Object.values(ITEM).map((item) => ({ ...item, logged: null }));
}

export function readChecklist(today: LogicalDate): Item[] {
  try {
    return startingChecklist(localStorage.getItem(STORAGE_KEY), today);
  } catch {
    return startingChecklist(null, today);
  }
}

export function keepChecklist(date: LogicalDate, items: Item[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ date, items }));
  } catch {
    // Storage full or blocked: Today still works, just not instantly.
  }
}

/** A workout logged at the gym but not synced yet still counts. */
export function withLocalExercise(items: Item[], local: DayLog): Item[] {
  const done = [...local.templates.map(templateLabel), ...(local.cardio.length > 0 ? ["Cardio"] : [])];
  const logged = done.length > 0 ? done.join(", ") : local.rest ? "Rest day" : null;
  return items.map((item) => (item.key === "exercises" && !item.logged ? { ...item, logged } : item));
}
