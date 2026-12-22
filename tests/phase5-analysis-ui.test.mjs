import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AnalystResponse } from "../apps/vc-web/src/components/AnalystResponse.tsx";

const quote = "Quarterly revenue was USD 12 million.";
const item = { id: "e1", materialTitle: "Report.pdf", sourceVersionId: "v1", contentHash: "h1",
  locationType: "page", locationValue: "3", aiProcessingAllowed: true, quotedText: quote };
const source = { evidenceId: item.id, title: item.materialTitle, location: item.locationValue,
  locationType: item.locationType, sourceVersionId: item.sourceVersionId, contentHash: item.contentHash, quote };

for (const zh of [true, false]) {
  test(`Analyst results announce reuse only after validating the shared source index (${zh ? "zh" : "en"})`, t => {
    const old = globalThis.React;
    globalThis.React = React;
    t.after(() => { if (old) globalThis.React = old; else delete globalThis.React; });
    const render = (cache, changed = {}) => renderToStaticMarkup(React.createElement(AnalystResponse, {
      zh, eligible: new Map([[item.id, { ...item, ...changed }]]), onEvidence() {},
      result: { cache, engine: "local", reason: "offline", matches: [source], tools: [], files: 1,
        total: 1, reviewed: 0, findings: [], terms: null, conflicts: 0 },
    }));
    const hit = zh ? "已复用上次结果" : "Reused the previous result";
    const shared = zh ? "已合并相同请求" : "Combined identical requests";
    assert.ok(!render("miss").includes(hit));
    assert.ok(render("shared").includes(shared));
    assert.ok(!render("shared").includes(hit));
    const body = render("hit");
    assert.equal(body.split(hit).length, 2);
    assert.ok(body.indexOf(hit) < body.indexOf(quote));
    for (const patch of [{ aiProcessingAllowed: false }, { storageAllowed: false }, { disabledAt: "now" }, { sourceVersionId: "v2" },
      { quotedText: "A different claim" }, { contentHash: "h2" }, { locationValue: "4" }]) {
      const stale = render("hit", patch);
      assert.match(stale, zh ? /引用材料已更改/ : /Sources changed/);
      assert.ok(!stale.includes(hit) && !stale.includes(quote));
    }
  });
}
