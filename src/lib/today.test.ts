import { describe, expect, it } from "vitest";
import { emptyDay } from "./exercises/outbox";
import { startingChecklist, withLocalExercise } from "./today";

const TODAY = "2026-12-21";
const kept = (date: string) =>
  JSON.stringify({ date, items: startingChecklist(null, date).map((i) => ({ ...i, logged: "Done" })) });

describe("startingChecklist", () => {
  it("shows the kept checklist for the same day", () =>
    expect(startingChecklist(kept(TODAY), TODAY).every((i) => i.logged === "Done")).toBe(true));
  it("starts a new day with everything pending", () => {
    const items = startingChecklist(kept("2026-12-20"), TODAY);
    expect(items.map((i) => i.key)).toEqual(["food", "steps", "sleep", "mobility", "exercises"]);
    expect(items.every((i) => i.logged === null)).toBe(true);
  });
  it("survives a missing or damaged copy", () => {
    expect(startingChecklist(null, TODAY)).toHaveLength(5);
    expect(startingChecklist("{oops", TODAY)).toHaveLength(5);
  });
});

describe("withLocalExercise", () => {
  const exercise = (local: Parameters<typeof withLocalExercise>[1]) =>
    withLocalExercise(startingChecklist(null, TODAY), local).find((i) => i.key === "exercises")?.logged;
  it("counts workouts and rest days not synced yet", () => {
    expect(exercise({ ...emptyDay(), templates: ["push"] })).toBe("Push Day");
    expect(exercise({ ...emptyDay(), rest: true })).toBe("Rest day");
    expect(exercise(emptyDay())).toBeNull();
  });
});
