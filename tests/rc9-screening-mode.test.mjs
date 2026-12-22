import assert from "node:assert/strict";
import { test } from "node:test";
import { screeningDisplay } from "../apps/vc-web/src/screening-display.ts";

const local = { revision: "r1", provider: "local", model: "" };
const ai = { revision: "r2", provider: "openai", model: "gpt-6.2-sol" };
const completed = model => ({ status: "completed", model });

test("Switching to AI offers an explicit paid action while retaining local result provenance", () => {
  const result = completed("local-evidence-constrained-v1 · 回测导入");
  const before = screeningDisplay(local, result, true);
  const after = screeningDisplay(ai, result, true);
  assert.equal(before.action, "离线核对");
  assert.equal(before.note, "");
  assert.equal(after.action, "运行 AI 初筛");
  assert.equal(after.source, "离线规则");
  assert.equal(after.source, before.source);
  assert.match(after.note, /上次结果.*费用/);
});

test("Pausing AI or changing models never relabels an existing score", () => {
  const result = completed(ai.model);
  const paused = screeningDisplay(local, result, false);
  assert.equal(paused.source, ai.model);
  assert.equal(paused.action, "Check offline");
  assert.match(paused.note, /without assigning a score/);
  assert.equal(screeningDisplay(ai, result, false).note, "");
  assert.match(screeningDisplay(ai, completed("local-custom"), false).note, /API fees/);
  assert.equal(screeningDisplay(ai, completed("manual-rubric-engine"), false).source, "Manual review");
});

test("No invented result source or paid action while the mode is being resolved", () => {
  for (const run of [null, completed(null), {status:"failed",model:ai.model}, {status:"running",model:ai.model}]) {
    const shown = screeningDisplay(undefined, run, true);
    assert.equal(shown.source, "");
    assert.equal(shown.note, "");
    assert.doesNotMatch(shown.action, /AI/);
  }
});
