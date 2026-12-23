// SEARCH/REPLACE 补丁应用器单测：node --test scripts/test-patch.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyPatch, parsePatchBlocks, stripStepMarkers } from "../lib/agent/patch.ts";

const html = `<!DOCTYPE html>
<html>
<body>
<h1>标题</h1>
<p id="out">loading</p>
<script>
  localStorage.setItem("x", "1");
  const a = 1;
</script>
</body>
</html>`;

test("精确匹配单块替换", () => {
  const patch = `<<<<<<< SEARCH
localStorage.setItem("x", "1");
=======
await appStorage.set("x", "1");
>>>>>>> REPLACE`;
  const out = applyPatch(html, patch);
  assert.ok(out);
  assert.ok(out.includes("await appStorage.set"));
  assert.ok(!out.includes("localStorage"));
});

test("搜索片段可以不含行首缩进", () => {
  const patch = `<<<<<<< SEARCH
localStorage.setItem("x", "1");
=======
>>>>>>> REPLACE`;
  const out = applyPatch(html, patch);
  assert.ok(out);
  assert.ok(!out.includes("localStorage"));
});

test("多块顺序应用", () => {
  const patch = `<<<<<<< SEARCH
<h1>标题</h1>
=======
<h1>新标题</h1>
>>>>>>> REPLACE
<<<<<<< SEARCH
loading
=======
ready
>>>>>>> REPLACE`;
  const out = applyPatch(html, patch);
  assert.ok(out);
  assert.ok(out.includes("<h1>新标题</h1>"));
  assert.ok(out.includes("ready"));
  assert.ok(!out.includes("loading"));
});

test("空白容差：搜索与原文空白不一致也能匹配", () => {
  const patch = `<<<<<<< SEARCH
localStorage.setItem("x",    "1");
=======
ok
>>>>>>> REPLACE`;
  const out = applyPatch(html, patch);
  assert.ok(out);
  assert.ok(!out.includes("localStorage"));
});

test("空白容差可跨换行", () => {
  const patch = `<<<<<<< SEARCH
const a = 1;
</script>
=======
const a = 2;
</script>
>>>>>>> REPLACE`;
  const out = applyPatch(html, patch);
  assert.ok(out);
  assert.ok(out.includes("const a = 2;"));
});

test("无补丁块 → null", () => {
  assert.equal(applyPatch(html, "抱歉，这里没有可用的补丁。"), null);
  assert.equal(applyPatch(html, ""), null);
});

test("任一块找不到 → 整单失败 null", () => {
  const patch = `<<<<<<< SEARCH
<h1>标题</h1>
=======
<h1>新标题</h1>
>>>>>>> REPLACE
<<<<<<< SEARCH
不存在的内容 XYZ
=======
x
>>>>>>> REPLACE`;
  assert.equal(applyPatch(html, patch), null);
});

test("短片段（<16 字符）不做空白容差，找不到即失败", () => {
  const patch = `<<<<<<< SEARCH
localStorage
=======
x
>>>>>>> REPLACE`;
  // "localStorage" 精确匹配是能命中的
  assert.ok(applyPatch(html, patch));
  const bad = `<<<<<<< SEARCH
localStorageX
=======
x
>>>>>>> REPLACE`;
  assert.equal(applyPatch(html, bad), null);
});

test("容忍代码块包裹标记", () => {
  const patch = `\`\`\`
<<<<<<< SEARCH
loading
=======
ready
>>>>>>> REPLACE
\`\`\``;
  assert.equal(parsePatchBlocks(patch).length, 1);
  const out = applyPatch(html, patch);
  assert.ok(out?.includes("ready"));
});

test("补丁空替换（删除）也有效", () => {
  const patch = `<<<<<<< SEARCH
<p id="out">loading</p>
=======
>>>>>>> REPLACE`;
  const out = applyPatch(html, patch);
  assert.ok(out);
  assert.ok(!out.includes("loading"));
});

test("stripStepMarkers 只移除进度标记（含 DONE），保留其他注释", () => {
  const withMarkers = `<!--STEP:1-->\n<!-- 普通注释 -->\n<!--step:2-->\n<div><!--STEP: 3 --></div>\n<!--STEP:DONE-->`;
  const out = stripStepMarkers(withMarkers);
  assert.ok(!out.includes("STEP:"));
  assert.ok(out.includes("普通注释"));
});
