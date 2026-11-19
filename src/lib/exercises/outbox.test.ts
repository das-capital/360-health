import { describe, expect, it } from "vitest";
import { applyOp, emptyDay, enqueue, lastSession, viewDay, type Op } from "./outbox";
import type { DayLog, SetRow } from "./types";

const D1 = "2026-11-18";
const D2 = "2026-11-19";

const set = (cid: string, extra: Partial<SetRow> = {}): SetRow => ({
  cid,
  template: "push",
  exercise_id: 1,
  set_no: 1,
  reps: 10,
  weight_kg: 20,
  seconds: null,
  box_height_in: null,
  ...extra,
});
const add = (cid: string, extra: Partial<SetRow> = {}, date = D2): Op => ({ kind: "addSet", date, set: set(cid, extra) });

describe("applyOp", () => {
  it("adds a set, starts its template and clears a rest day", () => {
    const log = applyOp({ ...emptyDay(), rest: true }, add("a"));
    expect(log.sets.map((s) => s.cid)).toEqual(["a"]);
    expect(log.templates).toEqual(["push"]);
    expect(log.rest).toBe(false);
  });

  it("does not add the same set twice", () => {
    const once = applyOp(emptyDay(), add("a"));
    expect(applyOp(once, add("a")).sets).toHaveLength(1);
  });

  it("drops a template once its last set is deleted", () => {
    const log = [add("a"), add("b", { template: "pull" })].reduce(applyOp, emptyDay());
    const after = applyOp(log, { kind: "deleteSet", date: D2, cid: "a", template: "push" });
    expect(after.templates).toEqual(["pull"]);
  });

  it("edits a set", () => {
    const log = applyOp(emptyDay(), add("a"));
    const values = { reps: 8, weight_kg: 25, seconds: null, box_height_in: null };
    expect(applyOp(log, { kind: "updateSet", date: D2, cid: "a", values }).sets[0]).toMatchObject(values);
  });
});

describe("enqueue", () => {
  it("folds an edit into a set that has not been sent yet", () => {
    const values = { reps: 5, weight_kg: 30, seconds: null, box_height_in: null };
    const outbox = enqueue([add("a")], { kind: "updateSet", date: D2, cid: "a", values });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ kind: "addSet", set: { cid: "a", reps: 5, weight_kg: 30 } });
  });

  it("deleting an unsent set sends nothing at all", () => {
    expect(enqueue([add("a")], { kind: "deleteSet", date: D2, cid: "a", template: "push" })).toEqual([]);
  });

  it("deleting a set already in the database queues the delete and drops its edits", () => {
    const values = { reps: 5, weight_kg: 30, seconds: null, box_height_in: null };
    const withEdit = enqueue([], { kind: "updateSet", date: D2, cid: "old", values });
    const outbox = enqueue(withEdit, { kind: "deleteSet", date: D2, cid: "old", template: "push" });
    expect(outbox).toEqual([{ kind: "deleteSet", date: D2, cid: "old", template: "push" }]);
  });

  it("keeps only the latest rest-day answer per day", () => {
    let outbox = enqueue([], { kind: "rest", date: D2, rest: true });
    outbox = enqueue(outbox, { kind: "rest", date: D2, rest: false });
    expect(outbox).toEqual([{ kind: "rest", date: D2, rest: false }]);
  });

  it("deleting unsent cardio sends nothing", () => {
    const row = { cid: "c", exercise_id: 60, fields: { duration_min: 20 } };
    const outbox = enqueue([{ kind: "addCardio", date: D2, row }], { kind: "deleteCardio", date: D2, cid: "c" });
    expect(outbox).toEqual([]);
  });
});

describe("viewDay and lastSession", () => {
  const saved: Record<string, DayLog> = {
    [D1]: { templates: ["push"], sets: [set("x", { set_no: 2 }), set("w", { set_no: 1 })], cardio: [], rest: false },
  };

  it("shows saved entries plus waiting changes for that day only", () => {
    const view = viewDay(saved[D1], [add("y", {}, D1), add("z", {}, D2)], D1);
    expect(view.sets.map((s) => s.cid)).toEqual(["x", "w", "y"]);
  });

  it("finds the previous session from the copy on the phone, in set order", () => {
    expect(lastSession(saved, [], 1, D2)).toEqual({ date: D1, sets: [saved[D1].sets[1], saved[D1].sets[0]] });
  });

  it("includes earlier sets that have not been sent yet", () => {
    const result = lastSession({}, [add("p", { exercise_id: 7 }, D1)], 7, D2);
    expect(result?.date).toBe(D1);
    expect(result?.sets.map((s) => s.cid)).toEqual(["p"]);
  });

  it("ignores the day being logged and later days", () => {
    expect(lastSession(saved, [], 1, D1)).toBeNull();
  });
});
