import assert from "node:assert/strict";
import { test } from "node:test";
import { afterCheck, dueIn, isDue, LADDER, missesInARow, missing, placementCap, quoted, supported, type Check, type SkillState } from "../shared/rules.ts";

let id = 0;
const c = (kind: string, more: Partial<Check> = {}): Check => ({ answerId: ++id, verdict: "correct", kind, aided: false, openBook: false, ...more });
const fresh: SkillState = { level: 1, held: false, step: 0, dueAt: null };
const day = (n: number) => new Date(2026, 5, 1 + n, 10);

test("one good answer never raises a level past 1", () => {
  assert.equal(supported([]), 0);
  assert.equal(supported([c("apply")]), 1);
  assert.equal(supported([c("teach_back")]), 1);
});

test("the same answer graded twice is one piece of evidence", () => {
  const a = c("apply");
  assert.equal(supported([a, { ...a, kind: "why" }, { ...a, kind: "recall" }]), 1);
});

test("two right answers need at least one without help", () => {
  assert.equal(supported([c("recall", { aided: true }), c("why", { aided: true })]), 1);
  assert.equal(supported([c("recall", { aided: true }), c("why")]), 2);
});

test("level 3 needs the idea to be used", () => {
  assert.equal(supported([c("recall"), c("why")]), 2);
  assert.equal(supported([c("recall"), c("apply")]), 3);
});

test("level 4 needs three unaided answers, two kinds, and one from memory", () => {
  assert.equal(supported([c("recall"), c("apply"), c("why", { aided: true })]), 3);
  assert.equal(supported([c("apply"), c("apply"), c("apply")]), 3);
  assert.equal(supported([c("recall", { openBook: true }), c("apply", { openBook: true }), c("why", { openBook: true })]), 3);
  assert.equal(supported([c("recall"), c("apply"), c("why")]), 4);
});

test("level 5 needs an edge case and a teach-back, both from memory", () => {
  const four = [c("recall"), c("apply"), c("why")];
  assert.equal(supported([...four, c("edge_case")]), 4);
  assert.equal(supported([...four, c("edge_case"), c("teach_back", { openBook: true })]), 4);
  assert.equal(supported([...four, c("edge_case", { aided: true }), c("teach_back")]), 4);
  assert.equal(supported([...four, c("edge_case"), c("teach_back")]), 5);
});

test("a wrong answer clears the evidence, a partial one only doesn't count", () => {
  const good = [c("recall"), c("apply"), c("why")];
  assert.equal(supported([...good, c("apply", { verdict: "incorrect" })]), 1);
  assert.equal(supported([...good, c("apply", { verdict: "partial" })]), 4);
  assert.equal(supported([c("recall"), c("apply", { verdict: "partial" })]), 1);
});

test("a miss while learning keeps the level, a miss in a review costs one", () => {
  const miss = [c("apply", { verdict: "incorrect" })];
  const s: SkillState = { level: 4, held: true, step: 3, dueAt: dueIn(0, day(0)) };
  assert.equal(afterCheck(s, miss, "learn", day(0)).level, 4);
  const failed = afterCheck(s, miss, "review", day(0));
  assert.deepEqual([failed.level, failed.held, failed.step], [3, false, 0]);
  assert.equal(failed.dueAt, dueIn(1, day(0)));
});

test("reaching level 3 starts the reviews, and holding moves along the ladder", () => {
  let checks = [c("recall"), c("apply")];
  let s = afterCheck(fresh, checks, "learn", day(0));
  assert.equal(s.level, 3);
  assert.equal(s.dueAt, dueIn(LADDER[0], day(0)));
  // Practising more on the same day changes nothing about the review.
  checks = [...checks, c("why")];
  const same = afterCheck(s, checks, "learn", day(0));
  assert.deepEqual([same.held, same.step, same.dueAt], [false, 0, s.dueAt]);
  // The next day it is due, whatever the hour.
  assert.ok(isDue(s, new Date(2026, 5, 2, 7)));
  assert.ok(!isDue(s, new Date(2026, 5, 1, 23)));
  checks = [...checks, c("recall")];
  s = afterCheck(same, checks, "review", day(1));
  assert.deepEqual([s.held, s.step], [true, 1]);
  assert.equal(s.dueAt, dueIn(LADDER[1], day(1)));
});

test("help or an open book does not pass a review", () => {
  const s: SkillState = { level: 3, held: false, step: 0, dueAt: dueIn(0, day(0)) };
  for (const more of [{ aided: true }, { openBook: true }]) {
    const n = afterCheck(s, [c("recall", more)], "review", day(0));
    assert.equal(n.held, false);
    assert.equal(n.dueAt, s.dueAt);
  }
});

test("a diagnostic changes no level by itself and can place no higher than 3", () => {
  assert.equal(afterCheck({ ...fresh, level: 0 }, [c("apply")], "diagnostic", day(0)).level, 0);
  assert.equal(placementCap([c("apply"), c("why")]), 3);
  assert.equal(placementCap([]), 2);
  assert.equal(placementCap([c("apply", { verdict: "incorrect" })]), 1);
});

test("what is missing is empty exactly when the next level is supported", () => {
  const sets = [
    [c("recall")], [c("recall"), c("why")], [c("recall"), c("apply")], [c("recall"), c("apply"), c("why")],
    [c("recall", { aided: true }), c("apply", { aided: true })], [c("apply"), c("apply"), c("apply")],
    [c("recall"), c("apply"), c("why"), c("edge_case")], [c("recall"), c("apply"), c("why"), c("edge_case"), c("teach_back")],
  ];
  for (const set of sets) for (let level = 1; level < 5; level++)
    assert.equal(missing(level, set).length === 0, supported(set) > level, `level ${level}: ${JSON.stringify(set.map((x) => x.kind))} ${missing(level, set)}`);
});

test("misses in a row count stuck and partial answers, and end with a right one", () => {
  assert.equal(missesInARow([c("apply"), c("why", { verdict: "incorrect" }), c("why", { verdict: "stuck" })]), 2);
  assert.equal(missesInARow([c("why", { verdict: "incorrect" }), c("apply")]), 0);
});

test("a quote has to stand in the answer", () => {
  const answer = "I think the derivative is the “slope” of the\n tangent line — at one point.";
  assert.ok(quoted("the slope of the tangent line", answer));
  assert.ok(quoted("tangent line - at one point", answer));
  assert.ok(!quoted("the derivative is a limit", answer));
  assert.ok(!quoted("  ", answer));
});
