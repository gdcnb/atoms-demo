// 验收流程结构与“修改不得悄悄放宽检查”规则单测：node --test scripts/test-verify.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  describeStep,
  normalizeFlows,
  parseCompileOutput,
  sanitizeVerificationReport,
} from "../lib/verify/spec.ts";

const flow = (id = "save", contains = "saved") => ({
  id,
  title: "保存后显示",
  criterion: "保存内容可见",
  steps: [
    { act: "click", target: { css: "#save" } },
    { act: "expectText", target: { css: "#out" }, contains },
  ],
});

const compile = (value) => JSON.stringify({ flows: [value], removed: [] });

test("合法流程通过校验并收窄定位器", () => {
  const result = normalizeFlows([
    { id: "a", title: "填表", steps: [{ act: "fill", target: { label: "标题", nth: 0, extra: "x" }, value: "hi" }] },
  ]);
  assert.ok("flows" in result);
  assert.deepEqual(result.flows[0].steps[0].target, { label: "标题", nth: 0 });
});

test("非法步骤与空定位器被拒绝", () => {
  assert.ok("error" in normalizeFlows([{ id: "a", title: "x", steps: [{ act: "click", target: {} }] }]));
  assert.ok("error" in normalizeFlows([{ id: "a", title: "x", steps: [{ act: "hack" }] }]));
  assert.ok("error" in normalizeFlows([{ id: "a", title: "x", steps: [{ act: "expectCount", target: { css: "#x" } }] }]));
  assert.ok("error" in normalizeFlows([{ id: "bad id", title: "x", steps: [{ act: "reload" }] }]));
});

test("首次生成接受合法的编译结果", () => {
  const parsed = parseCompileOutput(compile(flow()), { mode: "generate", previous: [], instruction: "待办清单" });
  assert.ok("flows" in parsed);
  assert.equal(parsed.flows[0].steps.length, 2);
});

test("保留的流程只允许改定位器，不允许改断言", () => {
  const previous = [flow()];
  const changed = { ...flow(), steps: [flow().steps[0], { act: "expectText", target: { css: "#out" }, contains: "ok" }] };
  const parsed = parseCompileOutput(compile(changed), { mode: "modify", previous, instruction: "换个按钮颜色" });
  assert.ok("error" in parsed);
  assert.match(parsed.error, /预期结果被改动/);
});

test("改定位器可以通过", () => {
  const previous = [flow()];
  const moved = { ...flow(), steps: [{ act: "click", target: { text: "保存" } }, flow().steps[1]] };
  const parsed = parseCompileOutput(compile(moved), { mode: "modify", previous, instruction: "把按钮文字改成保存" });
  assert.ok("flows" in parsed);
  assert.deepEqual(parsed.flows[0].steps[0].target, { text: "保存" });
});

test("修改时删除旧流程必须引用修改要求原话", () => {
  const previous = [flow()];
  const output = JSON.stringify({ flows: [flow("new", "done")], removed: [{ id: "save", reason: "不再需要保存", quote: "去掉保存" }] });
  const ok = parseCompileOutput(output, { mode: "modify", previous, instruction: "去掉保存按钮，改成自动完成" });
  assert.ok("flows" in ok);
  assert.equal(ok.removed.length, 1);

  const bad = JSON.stringify({ flows: [flow("new", "done")], removed: [{ id: "save", reason: "省事", quote: "需求变了" }] });
  const rejected = parseCompileOutput(bad, { mode: "modify", previous, instruction: "换个颜色" });
  assert.ok("error" in rejected);
});

test("修改时静默删除旧流程被拒绝", () => {
  const parsed = parseCompileOutput(compile(flow("new", "x")), { mode: "modify", previous: [flow()], instruction: "换个颜色" });
  assert.ok("error" in parsed);
  assert.match(parsed.error, /没有在 removed 中说明/);
});

test("修复时不能删除或改动任何已有流程", () => {
  const removed = parseCompileOutput(
    JSON.stringify({ flows: [flow("new")], removed: [{ id: "save", reason: "简化", quote: "修复" }] }),
    { mode: "fix", previous: [flow()], instruction: "修复报错" },
  );
  assert.ok("error" in removed);
  const changed = parseCompileOutput(compile(flow("save", "changed")), { mode: "fix", previous: [flow()], instruction: "修复报错" });
  assert.ok("error" in changed);
});

test("代码块包裹的 JSON 也能解析", () => {
  const raw = "说明\n```json\n" + compile(flow()) + "\n```";
  assert.ok("flows" in parseCompileOutput(raw, { mode: "generate", previous: [], instruction: "x" }));
});

test("验收报告由检查项重新计算是否通过", () => {
  const report = sanitizeVerificationReport({
    ok: true,
    durationMs: 10,
    checks: [
      { id: "open", title: "打开", kind: "generic", status: "passed" },
      { id: "flow-x", title: "操作", kind: "flow", status: "failed", detail: "没反应" },
    ],
  });
  assert.equal(report.ok, false);
  assert.equal(report.checks.length, 2);
  assert.equal(sanitizeVerificationReport({ ok: true, checks: [] }), null);
  assert.equal(sanitizeVerificationReport({
    ok: true,
    checks: [{ id: "x", title: "x", status: "running" }],
  }), null);
});

test("步骤描述可读", () => {
  assert.equal(describeStep({ act: "click", target: { text: "添加" } }), "点击「添加」");
  assert.equal(describeStep({ act: "reload" }), "刷新页面");
  assert.match(describeStep({ act: "expectText", contains: "已保存" }), /已保存/);
});
