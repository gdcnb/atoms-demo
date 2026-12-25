// 页面实现规格单测：解析/清洗/契约检查
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatSpecBlock, formatSpecForPrompt, parseGenerationSpec } from "../lib/agent/specFormat.ts";
import { missingSpecProblems } from "../lib/agent/validate.ts";

test("解析合法规格并去重/限制字段", () => {
  const raw = JSON.stringify({
    title: "我的待办",
    views: [{ id: "home", name: "首页", purpose: "查看待办" }, { id: "bad id", name: "无效" }],
    data: [{ key: "todo_items_v1", shape: "Task[]", default: [] }, { key: "bad key!", default: 1 }],
    controls: [
      { id: "add-btn", label: "添加", action: "新增待办" },
      { id: "add-btn", label: "重复" },
      { id: "!!!", label: "无效" },
    ],
    states: ["loading", "empty", "normal", "loading"],
    interactions: [{ trigger: "点击添加", feedback: "toast 提示已添加" }, { trigger: "", feedback: "x" }],
    design: { direction: "温暖手账风", palette: ["#FBF7F0", "not-a-color", "#E4573D"], font: "system" },
  });
  const spec = parseGenerationSpec(raw);
  assert.ok(spec);
  assert.equal(spec.title, "我的待办");
  assert.deepEqual(spec.views.map((v) => v.id), ["home"]);
  assert.deepEqual(spec.data.map((d) => d.key), ["todo_items_v1"]);
  assert.deepEqual(spec.controls.map((c) => c.id), ["add-btn"]);
  assert.deepEqual(spec.states, ["loading", "empty", "normal"]);
  assert.equal(spec.interactions.length, 1);
  assert.deepEqual(spec.design.palette, ["#FBF7F0", "#E4573D"]);
});

test("兼容代码块包裹的 JSON；非法输出返回 null", () => {
  const ok = parseGenerationSpec('```json\n{"title":"示例","views":[],"data":[],"controls":[],"states":[],"interactions":[],"design":{}}\n```');
  assert.ok(ok && ok.title === "示例");
  assert.equal(parseGenerationSpec("抱歉，我无法输出"), null);
  assert.equal(parseGenerationSpec("{bad json"), null);
  assert.equal(parseGenerationSpec('{"views":[]}'), null, "缺少 title 视为无效");
  assert.equal(parseGenerationSpec("[]"), null);
});

test("契约检查：缺少控件 id 或数据键时返回 spec-missing", () => {
  const spec = parseGenerationSpec(JSON.stringify({
    title: "待办",
    views: [],
    data: [{ key: "todo_items_v1", default: [] }],
    controls: [{ id: "add-btn", label: "添加" }, { id: "todo-input", label: "输入" }],
    states: [],
    interactions: [],
    design: {},
  }));
  const missing = missingSpecProblems(`<!DOCTYPE html><html><body><input id="todo-input"><button data-id="add-btn">添加</button></body></html>`, spec);
  assert.equal(missing.length, 2);
  assert.ok(missing.every((p) => p.code === "spec-missing"));
  assert.ok(missing.some((p) => p.text.includes("#add-btn")));
  assert.ok(missing.some((p) => p.text.includes("todo_items_v1")));
});

test("契约检查：静态 id、JS 动态 id 与字符串 key 都能通过；无规格时为空", () => {
  const spec = parseGenerationSpec(JSON.stringify({
    title: "待办",
    views: [],
    data: [{ key: "todo_items_v1", default: [] }],
    controls: [{ id: "add-btn", label: "添加" }, { id: "todo-input", label: "输入" }],
    states: [],
    interactions: [],
    design: {},
  }));
  const html = `<!DOCTYPE html><html><body><input id="todo-input">
  <script>var STORAGE = "todo_items_v1"; document.body.insertAdjacentHTML("beforeend", '<button id="add-btn">添加</button>');</script>
  </body></html>`;
  assert.deepEqual(missingSpecProblems(html, spec), []);
  const dynamic = `<!DOCTYPE html><html><body><script>var k = 'todo_items_v1'; var b = document.createElement('button'); b.id = "add-btn"; document.getElementById("todo-input");</script></body></html>`;
  assert.deepEqual(missingSpecProblems(dynamic, spec), []);
});

test("规格提示词片段包含关键约束与 JSON 内容", () => {
  const spec = parseGenerationSpec('{"title":"示例","views":[],"data":[],"controls":[{"id":"x-btn","label":"确定"}],"states":[],"interactions":[],"design":{}}');
  const prompt = formatSpecForPrompt(spec);
  assert.ok(prompt.includes("页面实现规格"));
  assert.ok(prompt.includes("x-btn"));
  assert.ok(prompt.includes("id 属性"));
  const block = formatSpecBlock(spec);
  assert.ok(block.includes("页面实现规格"));
  assert.ok(block.includes("x-btn"));
});
