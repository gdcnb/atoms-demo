// 验收流程结构与“修改不得悄悄放宽检查”规则单测：node --test scripts/test-verify.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyManualConfirmation,
  applyWaivers,
  buildManualPendingReport,
  buildSnapshotDocument,
  computeVerdict,
  flowLintWarnings,
  issueKindForCheck,
  conditionProgress,
  cssSelectorIssues,
  describeStep,
  failureSignature,
  hasNewBreakage,
  hasRegressionFailure,
  isAssertionStep,
  manualVerifyBlockReason,
  markHistoricalFailures,
  normalizeFlows,
  parseCompileOutput,
  parseReviewOutput,
  sanitizeCheckVisual,
  sanitizeVerificationReport,
  setupStageKey,
  setupStepCount,
  slimReportForClient,
  stripSnapshotHtml,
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
  assert.match(describeStep({ act: "expectNoOverflow", target: { css: ".qty .btn" }, desc: "删除按钮文字不超出边框" }), /不超出边框/);
  assert.match(describeStep({ act: "expectNoOverflow", target: { text: "删除" } }), /「删除」.*不超出边框/);
});

test("expectNoOverflow 步骤校验与保留流程签名", () => {
  const normalized = normalizeFlows([{
    id: "overflow",
    title: "删除按钮不溢出",
    steps: [{ act: "expectNoOverflow", desc: "删除按钮文字不超出边框", target: { css: ".qty .btn.danger" } }],
  }]);
  assert.ok("flows" in normalized, JSON.stringify(normalized));
  assert.equal(normalized.flows[0].steps[0].act, "expectNoOverflow");
  const missing = normalizeFlows([{ id: "overflow", title: "缺目标", steps: [{ act: "expectNoOverflow", desc: "x" }] }]);
  assert.ok("error" in missing);
});

const orderFlow = () => ({
  id: "order",
  title: "下单后能看订单",
  criterion: "下单后可查订单",
  steps: [
    { act: "click", target: { css: "#cta" } },
    { act: "reload" },
    { act: "expectText", contains: "我的订单" },
  ],
});
const review = (flow) => JSON.stringify({ flows: [flow], removed: [] });

test("验收流程修正：允许在断言前补进入视图的点击", () => {
  const prev = [orderFlow()];
  const fixed = {
    ...orderFlow(),
    steps: [
      orderFlow().steps[0],
      { act: "reload" },
      { act: "click", target: { css: "nav button[data-go='orders']" } },
      { act: "expectText", contains: "我的订单" },
    ],
  };
  const parsed = parseReviewOutput(review(fixed), prev);
  assert.ok("flows" in parsed);
  assert.equal(parsed.flows[0].steps.length, 4);
});

test("验收流程修正：只改定位器也允许", () => {
  const prev = [orderFlow()];
  const fixed = { ...orderFlow(), steps: [{ act: "click", target: { text: "去选购" } }, prev[0].steps[1], prev[0].steps[2]] };
  assert.ok("flows" in parseReviewOutput(review(fixed), prev));
});

test("验收流程修正：不能删除原有步骤或断言", () => {
  const prev = [orderFlow()];
  const fewer = { ...orderFlow(), steps: [orderFlow().steps[0], orderFlow().steps[2]] };
  assert.ok("error" in parseReviewOutput(review(fewer), prev));
  const changed = { ...orderFlow(), steps: [orderFlow().steps[0], orderFlow().steps[1], { act: "expectText", contains: "订单" }] };
  assert.ok("error" in parseReviewOutput(review(changed), prev));
});

test("验收流程修正：不能新增断言或删流程", () => {
  const prev = [orderFlow()];
  const extraAssert = { ...orderFlow(), steps: [...orderFlow().steps, { act: "expectVisible", target: { css: "#x" } }] };
  assert.ok("error" in parseReviewOutput(review(extraAssert), prev));
  const removed = JSON.stringify({ flows: [], removed: [{ id: "order", reason: "x", quote: "y" }] });
  assert.ok("error" in parseReviewOutput(removed, prev));
  const extraFlow = JSON.stringify({ flows: [orderFlow(), { ...orderFlow(), id: "extra" }], removed: [] });
  assert.ok("error" in parseReviewOutput(extraFlow, prev));
});

test("验收流程修正：保留标题与标准原文", () => {
  const prev = [orderFlow()];
  const fixed = { ...orderFlow(), title: "改短标题", steps: [...orderFlow().steps, { act: "click", target: { text: "订单" } }] };
  const parsed = parseReviewOutput(review(fixed), prev);
  assert.ok("flows" in parsed);
  assert.equal(parsed.flows[0].title, "下单后能看订单");
});

const check = (id, kind, status, extra = {}) => ({ id, title: id, kind, status, ...extra });

test("新结论：只有页面可用性失败才 blocked，流程失败只是待人工回归 partial", () => {
  assert.equal(computeVerdict([check("open", "generic", "failed"), check("flow-a", "flow", "passed")]), "blocked");
  assert.equal(computeVerdict([check("open", "generic", "passed"), check("flow-a", "flow", "failed")]), "partial");
  assert.equal(computeVerdict([check("open", "generic", "passed"), check("flow-a", "flow", "failed"), check("infra", "infra", "failed")]), "partial");
  assert.equal(computeVerdict([check("open", "generic", "passed"), check("existing-data", "generic", "failed")]), "blocked");
  assert.equal(computeVerdict([check("open", "generic", "passed"), check("slow-storage", "generic", "failed")]), "partial");
  assert.equal(computeVerdict([check("open", "generic", "passed"), check("flow-a", "flow", "skipped")]), "partial");
  // 无数据时“已有数据打开”跳过属于可选检查，不算待确认问题
  assert.equal(computeVerdict([check("open", "generic", "passed"), check("existing-data", "generic", "skipped")]), "passed");
});

test("三级结论：通用全过且部分流程通过=可用但有未通过项", () => {
  assert.equal(computeVerdict([
    check("open", "generic", "passed"),
    check("flow-a", "flow", "passed"),
    check("flow-b", "flow", "failed", { code: "assertion" }),
  ]), "partial");
  assert.equal(computeVerdict([check("open", "generic", "passed"), check("flow-a", "flow", "passed")]), "passed");
});

test("修改回归流程失败和新增流程失败区分开", () => {
  const flows = [
    { id: "a", title: "A", source: "existing", steps: [{ act: "reload" }] },
    { id: "b", title: "B", source: "added", steps: [{ act: "reload" }] },
  ];
  const report = (failedId) => ({
    ok: false,
    verdict: "partial",
    durationMs: 1,
    flowsCount: 2,
    checks: [check(`flow-${failedId}`, "flow", "failed", { flowId: failedId })],
  });
  assert.equal(hasRegressionFailure(report("a"), flows), true);
  assert.equal(hasRegressionFailure(report("b"), flows), false);
});

test("报告清洗会计算三级结论并保留 overlay 归因", () => {
  const partial = sanitizeVerificationReport({
    ok: true,
    checks: [
      { id: "open", title: "打开", kind: "generic", status: "passed" },
      { id: "flow-a", title: "A", kind: "flow", flowId: "a", status: "passed" },
      { id: "flow-b", title: "B", kind: "flow", flowId: "b", status: "failed", code: "overlay", detail: "被 b 遮挡" },
    ],
  });
  assert.equal(partial.verdict, "partial");
  assert.equal(partial.ok, false);
  assert.equal(partial.checks[2].code, "overlay");
  assert.equal(partial.checks[2].flowId, "b");
});


test("人工关闭失败项后重新计算结论并保留原始失败原因", () => {
  const report = sanitizeVerificationReport({
    ok: false,
    checks: [
      { id: "open", title: "打开", kind: "generic", status: "failed", detail: "白屏" },
      { id: "flow-a", title: "A", kind: "flow", flowId: "a", status: "passed" },
    ],
  });
  assert.equal(report.verdict, "blocked");
  const waived = applyWaivers(report, ["open"], 123456);
  assert.equal(waived.verdict, "passed");
  assert.equal(waived.ok, true);
  assert.deepEqual(waived.checks[0].waived, { at: 123456, note: "人工回归确认正常" });
  assert.equal(waived.checks[0].status, "failed");
  assert.equal(waived.checks[0].detail, "白屏");
  // 原报告不被修改，重复关闭已关闭项保持原时间
  assert.equal(report.checks[0].waived, undefined);
  assert.equal(applyWaivers(waived, ["open"], 999).checks[0].waived.at, 123456);
  // 关闭通过项无效
  assert.equal(applyWaivers(report, ["flow-a"], 123).checks[1].waived, undefined);
});

test("人工关闭全部失败流程后视为通过；关闭回归项后不再判回归", () => {
  const flows = [
    { id: "a", title: "A", source: "existing", steps: [{ act: "reload" }] },
    { id: "b", title: "B", source: "added", steps: [{ act: "reload" }] },
  ];
  const report = sanitizeVerificationReport({
    ok: true,
    checks: [
      { id: "open", title: "打开", kind: "generic", status: "passed" },
      { id: "flow-a", title: "A", kind: "flow", flowId: "a", status: "failed", code: "target" },
      { id: "flow-b", title: "B", kind: "flow", flowId: "b", status: "failed", code: "assertion" },
    ],
  });
  assert.equal(report.verdict, "partial");
  assert.equal(hasRegressionFailure(report, flows), true);
  const waived = applyWaivers(report, ["flow-a", "flow-b"], 1);
  assert.equal(waived.verdict, "passed");
  assert.equal(hasRegressionFailure(waived, flows), false);
});

test("报告清洗保留 verifier 归因和人工关闭标记", () => {
  const report = sanitizeVerificationReport({
    ok: false,
    checks: [
      { id: "open", title: "打开", kind: "generic", status: "passed" },
      { id: "flow-a", title: "A", kind: "flow", flowId: "a", status: "failed", code: "verifier", detail: "同名可见控件", waived: { at: 10, note: "手动确认" } },
    ],
  });
  assert.equal(report.verdict, "passed");
  assert.equal(report.checks[1].code, "verifier");
  assert.deepEqual(report.checks[1].waived, { at: 10, note: "手动确认" });
});

test("相同失败签名忽略易变诊断和人工关闭项", () => {
  const make = (actual, waived) => ({
    ok: false,
    checks: [
      check("flow-a", "flow", "failed", { code: "target", detail: `第 2 步「点击「加入购物车」」未通过：找不到可点击的元素（页面上的控件：${actual}）`, ...(waived ? { waived } : {}) }),
      check("flow-b", "flow", "failed", { code: "verifier", detail: "同名控件", ...(waived ? { waived } : {}) }),
    ],
  });
  const before = failureSignature(make("A、B", null));
  const after = failureSignature(make("C、D", null));
  assert.equal(before, after);
  assert.notEqual(failureSignature(make("A、B", { at: 1 })), failureSignature(make("A、B", null)));
});


test("失败现场快照清洗：去脚本/事件/外部链接并保留红框坐标", () => {
  const html = stripSnapshotHtml('<!DOCTYPE html><html><head><script>alert(1)</script><link rel="stylesheet" href="https://x/a.css"></head><body onload="evil()"><div onclick="bad()">全天候续航</div><a href="javascript:alert(1)">x</a><iframe src="https://x"></iframe></body></html>');
  assert.ok(!/script|iframe|onload|onclick|javascript:|https:\/\//i.test(html), html);
  const visual = sanitizeCheckVisual({
    html,
    width: 1280,
    height: 800,
    scrollY: 40,
    highlights: [
      { x: 98.6, y: 120.2, width: 88.4, height: 24.8, kind: "similar", label: "页面相近文案「全天候续航」", step: 2 },
      { x: -20, y: 10, width: 0, height: 5, kind: "nope" },
    ],
  });
  assert.ok(visual);
  assert.equal(visual.highlights.length, 1);
  assert.equal(visual.highlights[0].kind, "similar");
  assert.equal(visual.highlights[0].step, 2);
  assert.equal(visual.highlights[0].x, 99);
  assert.equal(visual.scrollY, 40);
});

test("失败现场快照超限或非法时丢弃，不影响检查报告", () => {
  assert.equal(sanitizeCheckVisual({ html: "<html><body>" + "x".repeat(90000) + "</body></html>", width: 1280, height: 800, highlights: [] }), undefined);
  const report = sanitizeVerificationReport({
    ok: false,
    checks: [
      { id: "open", title: "打开", kind: "generic", status: "passed" },
      { id: "flow-a", title: "A", kind: "flow", flowId: "a", status: "failed", detail: "没有看到文字", visual: { html: "<html><body>ok</body></html>", width: 1280, height: 800, highlights: [{ x: 1, y: 2, width: 3, height: 4, kind: "page" }] } },
    ],
  });
  assert.ok(report.checks[1].visual);
  assert.equal(report.checks[1].visual.highlights[0].kind, "page");
  assert.ok(report.checks[1].visual.html.includes("ok"));
});

test("展示快照文档：叠加红框与编号、禁止脚本和网络，且人工关闭/失败签名不丢快照", () => {
  const html = '<!DOCTYPE html><html><head><style>.x{color:red}</style><script>bad()</script></head><body><div class="x">全天候续航</div></body></html>';
  const visual = sanitizeCheckVisual({
    html,
    width: 1280,
    height: 800,
    highlights: [{ x: 100, y: 160, width: 90, height: 24, kind: "similar", label: "页面相近文案「全天候续航」", step: 7 }],
  });
  assert.ok(visual);
  const doc = buildSnapshotDocument(visual);
  assert.match(doc, /Content-Security-Policy/);
  assert.match(doc, /data-atoms-highlight="1"/);
  assert.match(doc, /data-highlight-kind="similar"/);
  assert.match(doc, />1<\/span>|>1<\/span>?/);
  assert.ok(!/<script/i.test(doc), doc);
  assert.ok(doc.includes("transform:translate(-76px,-88px)"));
  const report = sanitizeVerificationReport({
    ok: false,
    checks: [
      { id: "open", title: "打开", kind: "generic", status: "passed" },
      { id: "flow-a", title: "A", kind: "flow", flowId: "a", status: "failed", detail: "第 7 步「看到文字「全天续航」」未通过", visual },
    ],
  });
  const waived = applyWaivers(report, ["flow-a"], 1);
  assert.ok(waived.checks[1].visual);
  assert.equal(waived.checks[1].visual.highlights.length, 1);
  const noVisual = sanitizeVerificationReport({
    ok: false,
    checks: [{ id: "flow-a", title: "A", kind: "flow", flowId: "a", status: "failed", detail: "第 7 步「看到文字「全天续航」」未通过" }],
  });
  assert.equal(failureSignature(report), failureSignature(noVisual));
});


test("步骤中文描述：保留合法 desc、丢弃选择器式 desc，且不参与断言语义", () => {
  const parsed = normalizeFlows([
    { id: "spin", title: "抽奖", steps: [{ act: "click", desc: "点击开始抽奖按钮", target: { css: "#spin" } }] },
  ]);
  assert.ok("flows" in parsed);
  assert.equal(parsed.flows[0].steps[0].desc, "点击开始抽奖按钮");
  const invalid = normalizeFlows([
    { id: "spin", title: "抽奖", steps: [{ act: "click", desc: "点击 #spin 按钮", target: { css: "#spin" } }] },
  ]);
  assert.ok("flows" in invalid);
  assert.equal(invalid.flows[0].steps[0].desc, undefined);
  const previous = [{ ...flow(), steps: [{ ...flow().steps[0], desc: "点击保存按钮" }, flow().steps[1]] }];
  const next = { ...flow(), steps: [{ ...flow().steps[0], desc: "别的新描述" }, flow().steps[1]] };
  const kept = parseCompileOutput(compile(next), { mode: "modify", previous, instruction: "换颜色" });
  assert.ok("flows" in kept);
  assert.equal(kept.flows[0].steps[0].desc, "点击保存按钮");
});

test("步骤文案人类可读：优先使用 desc，只有 CSS 时也不暴露 #id/.class", () => {
  assert.equal(describeStep({ act: "expectVisible", desc: "看到中奖结果弹窗", target: { css: "#mask" } }), "看到中奖结果弹窗");
  const fallback = describeStep({ act: "click", target: { css: "#mClose" } });
  assert.ok(!fallback.includes("#") && !fallback.includes("mClose") && !fallback.includes("."), fallback);
});

test("CSS 定位器校验：拒绝编造的 #rec，接受真实存在的 #recList .rec", () => {
  const html = '<div id="recList" class="list"></div><script>const $=(id)=>document.getElementById(id); $("spinBtn"); const el=document.createElement("div"); el.className="rec";</script>';
  const good = [{ id: "ok", title: "记录", steps: [{ act: "expectVisible", target: { css: "#recList .rec" } }] }];
  assert.deepEqual(cssSelectorIssues(good, html), []);
  const bad = [{ id: "bad", title: "记录", steps: [{ act: "expectVisible", target: { css: "#rec .rec" } }] }];
  const issues = cssSelectorIssues(bad, html);
  assert.equal(issues.length, 1);
  assert.match(issues[0], /#rec/);
});


test("不完整报告：只作提示仍可保存，流程失败待人工回归、人工关闭后转为通过", () => {
  const report = sanitizeVerificationReport({
    ok: true,
    incomplete: true,
    checks: [
      { id: "open", title: "打开", kind: "generic", status: "passed" },
      { id: "flow-a", title: "A", kind: "flow", flowId: "a", status: "failed", code: "layout", detail: "「手机」已经渲染，但被其他内容遮挡或裁切" },
    ],
  });
  assert.equal(report.incomplete, true);
  assert.equal(report.verdict, "partial");
  assert.equal(report.ok, false);
  assert.equal(report.checks[1].code, "layout");
  const waived = applyWaivers(report, ["flow-a"], 1);
  assert.equal(waived.verdict, "passed");
  assert.equal(waived.ok, true);
  const passedButIncomplete = sanitizeVerificationReport({
    ok: true,
    incomplete: true,
    checks: [
      { id: "open", title: "打开", kind: "generic", status: "passed" },
      { id: "flow-a", title: "A", kind: "flow", flowId: "a", status: "passed" },
    ],
  });
  assert.equal(passedButIncomplete.verdict, "passed");
  assert.equal(passedButIncomplete.incomplete, true);
});


test("expectValue 断言：支持输入框值校验、描述与修正保护", () => {
  const parsed = normalizeFlows([{
    id: "phone",
    title: "手机号留在输入框",
    steps: [
      { act: "fill", target: { css: "#fPhone" }, value: "13800138000" },
      { act: "expectValue", target: { css: "#fPhone" }, contains: "13800138000" },
    ],
  }]);
  assert.ok("flows" in parsed);
  const step = parsed.flows[0].steps[1];
  assert.equal(step.act, "expectValue");
  assert.match(describeStep(step), /输入框/);
  // 修正流程必须保留 expectValue 断言，不能删除或改写
  const changed = {
    flows: [{
      id: "phone",
      title: "手机号留在输入框",
      steps: [{ act: "fill", target: { css: "#fPhone" }, value: "13800138000" }],
    }],
  };
  assert.ok("error" in parseReviewOutput(JSON.stringify(changed), parsed.flows));
});

test("expectNonEmpty 断言：支持空白内容检查、描述与修正保护", () => {
  const parsed = normalizeFlows([{
    id: "notes",
    title: "旧笔记能看到内容",
    steps: [{ act: "expectNonEmpty", target: { css: "#notes" } }],
  }]);
  assert.ok("flows" in parsed);
  const step = parsed.flows[0].steps[0];
  assert.equal(step.act, "expectNonEmpty");
  assert.match(describeStep(step), /实际文字内容/);
  assert.equal(isAssertionStep(step), true);
  const changed = { flows: [{ id: "notes", title: "旧笔记能看到内容", steps: [] }] };
  assert.ok("error" in parseReviewOutput(JSON.stringify(changed), parsed.flows));
});

test("条件流程手机视口：保留 viewport=mobile，修正/更新流程时不丢失", () => {
  const parsed = normalizeFlows([{
    id: "mobile-submit",
    title: "手机端提交",
    viewport: "mobile",
    steps: [
      { act: "fill", target: { css: "#msg" }, value: "hi" },
      { act: "click", target: { css: "#submit" } },
      { act: "expectText", contains: "已提交" },
    ],
  }]);
  assert.ok("flows" in parsed);
  assert.equal(parsed.flows[0].viewport, "mobile");
  const next = parseCompileOutput(JSON.stringify({
    flows: [{
      id: "mobile-submit",
      title: "手机端提交",
      steps: [
        { act: "fill", target: { css: "#msg" }, value: "hi" },
        { act: "click", target: { css: "#submit" } },
        { act: "expectText", contains: "已提交" },
      ],
    }],
    removed: [],
  }), { mode: "fix", previous: parsed.flows, instruction: "fix" });
  assert.ok("flows" in next);
  assert.equal(next.flows[0].viewport, "mobile");
  assert.equal(normalizeFlows([{ id: "x", title: "x", viewport: "tablet", steps: [{ act: "reload" }] }]).flows[0].viewport, undefined);
});

test("反馈条件进度：按子项统计，人工关闭视为已确认", () => {
  const flows = [{
    id: "labels",
    title: "奖项文字可见",
    source: "requested",
    steps: [
      { act: "expectVisible", target: { css: "#a" } },
      { act: "expectVisible", target: { css: "#b" } },
      { act: "expectVisible", target: { css: "#c" } },
    ],
  }];
  const report = sanitizeVerificationReport({
    ok: false,
    checks: [
      { id: "flow-labels", title: "奖项文字可见", kind: "flow", flowId: "labels", status: "failed", progress: { passed: 2, total: 3 } },
    ],
  });
  assert.deepEqual(conditionProgress(flows, report), { passed: 2, total: 3, complete: false });
  const waived = applyWaivers(report, ["flow-labels"], 1);
  assert.equal(conditionProgress(flows, waived).complete, true);
});

test("新增破坏判断：历史已失败流程不阻塞，原通过流程新失败才算破坏", () => {
  const flows = [
    { id: "old", title: "旧流程", source: "existing", steps: [{ act: "expectText", contains: "ok" }] },
    { id: "save", title: "保存", source: "existing", steps: [{ act: "expectText", contains: "saved" }] },
    { id: "fb", title: "目标条件", source: "requested", steps: [{ act: "expectText", contains: "fixed" }] },
  ];
  const base = sanitizeVerificationReport({
    ok: false, checks: [
      { id: "open", title: "打开", kind: "generic", status: "passed" },
      { id: "flow-old", title: "旧流程", kind: "flow", flowId: "old", status: "failed", detail: "旧问题" },
      { id: "flow-save", title: "保存", kind: "flow", flowId: "save", status: "passed" },
    ],
  });
  const historicOnly = sanitizeVerificationReport({
    ok: false, checks: [
      { id: "open", title: "打开", kind: "generic", status: "passed" },
      { id: "flow-old", title: "旧流程", kind: "flow", flowId: "old", status: "failed", detail: "仍是旧问题" },
      { id: "flow-save", title: "保存", kind: "flow", flowId: "save", status: "passed" },
      { id: "flow-fb", title: "目标条件", kind: "flow", flowId: "fb", status: "failed", progress: { passed: 0, total: 1 } },
    ],
  });
  assert.equal(hasNewBreakage(historicOnly, flows, base), false);
  const missingSave = sanitizeVerificationReport({
    ok: false, checks: [
      { id: "open", title: "打开", kind: "generic", status: "passed" },
      { id: "flow-old", title: "旧流程", kind: "flow", flowId: "old", status: "failed" },
      { id: "flow-save", title: "保存", kind: "flow", flowId: "save", status: "failed" },
    ],
  });
  assert.equal(hasNewBreakage(missingSave, flows, base), true);
  const marked = markHistoricalFailures(historicOnly, base);
  assert.equal(marked.checks.find((c) => c.id === "flow-old").historical, true);
  assert.equal(marked.checks.find((c) => c.id === "flow-fb").historical, undefined);
  const genericBreak = sanitizeVerificationReport({
    ok: false, checks: [
      { id: "open", title: "打开", kind: "generic", status: "failed" },
    ],
  });
  assert.equal(hasNewBreakage(genericBreak, flows, base), true);
});

test("报告清洗保留条件进度、诊断、历史标记，轻量报告不带快照与详情", () => {
  const report = sanitizeVerificationReport({
    checks: [{
      id: "flow-x", title: "X", kind: "flow", flowId: "x", status: "failed", detail: "很长细节",
      code: "layout", progress: { passed: 3, total: 8 }, diagnostics: ["目标位置 1,2", "clip-path=..."], historical: true,
      visual: { html: "<html><body><p>x</p></body></html>", width: 800, height: 600, highlights: [{ x: 1, y: 2, width: 10, height: 10, kind: "target" }] },
    }],
  });
  const check = report.checks[0];
  assert.deepEqual(check.progress, { passed: 3, total: 8 });
  assert.equal(check.diagnostics.length, 2);
  assert.equal(check.historical, true);
  const slim = slimReportForClient(report);
  assert.ok(slim);
  assert.equal(slim.checks[0].detail, undefined);
  assert.equal(slim.checks[0].visual, undefined);
  assert.equal(slim.checks[0].historical, true);
  assert.equal(slim.checks[0].progress, undefined);
});

test("前置步骤签名：忽略输入值/期望文案，只保留共用的前置能力", () => {
  const flowA = {
    id: "add", title: "新增",
    steps: [
      { act: "fill", target: { css: "#title" }, value: "A", phase: "setup" },
      { act: "click", target: { css: "#add" }, phase: "setup" },
      { act: "expectText", contains: "A", phase: "setup" },
      { act: "expectText", contains: "done" },
    ],
  };
  const flowB = {
    id: "edit", title: "编辑",
    steps: [
      { act: "fill", target: { css: "#title" }, value: "B", phase: "setup" },
      { act: "click", target: { css: "#add" }, phase: "setup" },
      { act: "expectText", contains: "B", phase: "setup" },
      { act: "click", target: { css: "#edit" } },
    ],
  };
  assert.equal(setupStepCount(flowA), 3);
  assert.equal(setupStageKey(flowA, 2), setupStageKey(flowB, 2));
  assert.notEqual(setupStageKey(flowA, 1), setupStageKey(flowA, 2));
});

test("人工验证提示：自动验收问题可汇总，但待确认报告与确认等价全部人工关闭", () => {
  const flows = [
    { id: "existing", title: "已有功能", source: "existing", steps: [{ act: "expectText", contains: "ok" }] },
    { id: "added", title: "新增功能", source: "added", steps: [{ act: "expectText", contains: "new" }] },
  ];
  const base = {
    id: "base", title: "基础", source: "core",
    steps: [{ act: "expectText", contains: "ok" }],
  };
  const openPassed = { id: "open", title: "打开", kind: "generic", status: "passed" };
  // 只有页面可用性检查失败才提示不可用；流程失败/容错风险不再当作硬阻断
  assert.match(manualVerifyBlockReason({ kind: "modify", flows, checks: [{ ...openPassed, status: "failed" }] }) ?? "", /无法正常打开/);
  assert.equal(manualVerifyBlockReason({ kind: "modify", flows, checks: [openPassed, { id: "slow-storage", title: "慢", kind: "generic", status: "failed" }] }), null);
  assert.match(manualVerifyBlockReason({ kind: "modify", flows, checks: [openPassed, { id: "existing-data", title: "已有数据", kind: "generic", status: "failed" }] }) ?? "", /不可用/);
  const existingFailed = { id: "flow-existing", title: "已有功能", kind: "flow", flowId: "existing", status: "failed" };
  assert.equal(manualVerifyBlockReason({ kind: "modify", flows, checks: [openPassed, existingFailed] }), null);
  // 已有功能已通过、仅新增流程未跑完：允许人工验证
  const allowed = manualVerifyBlockReason({
    kind: "modify", flows,
    checks: [openPassed, { id: "flow-existing", title: "已有功能", kind: "flow", flowId: "existing", status: "passed" }, { id: "flow-added", title: "新增功能", kind: "flow", flowId: "added", status: "running" }],
  });
  assert.equal(allowed, null);

  const pending = buildManualPendingReport([openPassed, { id: "flow-added", title: "新增功能", kind: "flow", flowId: "added", status: "skipped", detail: "人工验证：自动验收未执行" }], [base, ...flows], 1000);
  assert.equal(pending.manual?.state, "pending");
  assert.equal(pending.verdict, "partial");
  const sanitized = sanitizeVerificationReport(JSON.parse(JSON.stringify(pending)));
  assert.equal(sanitized?.manual?.state, "pending");
  assert.equal(sanitized?.verdict, "partial");
  const confirmed = applyManualConfirmation(sanitized, 2000);
  assert.equal(confirmed.manual?.state, "confirmed");
  assert.equal(confirmed.verdict, "passed");
  assert.ok(confirmed.checks.filter((c) => c.kind === "flow").every((c) => c.waived?.note === "人工验证确认正常"));
});

test("人工验证兜底：空检查/未完成检查也能生成待确认报告并人工确认通过", () => {
  const flows = [
    { id: "existing", title: "已有功能", source: "existing", steps: [{ act: "expectText", contains: "ok" }] },
    { id: "requested", title: "目标条件", source: "requested", steps: [{ act: "expectText", contains: "fixed" }] },
  ];
  // 自动验收还没跑出任何检查：所有流程补未执行占位，仍可进入人工验证
  const emptyPending = buildManualPendingReport([], flows, 1000);
  assert.equal(emptyPending.manual?.state, "pending");
  assert.equal(emptyPending.verdict, "partial");
  assert.equal(emptyPending.ok, false);
  assert.equal(emptyPending.checks.length, 2);
  assert.ok(emptyPending.checks.every((c) => c.kind === "flow" && c.status === "skipped"));
  const emptyConfirmed = applyManualConfirmation(emptyPending, 2000);
  assert.equal(emptyConfirmed.verdict, "passed");
  assert.ok(emptyConfirmed.checks.every((c) => c.waived?.note === "人工验证确认正常"));

  // 自动硬检查失败 + 流程失败 + 运行中检查：人工验证中统一按 partial，确认正常等价全部人工关闭
  const checks = [
    { id: "open", title: "打开", kind: "generic", status: "failed", detail: "页面打不开" },
    { id: "flow-existing", title: "已有功能", kind: "flow", flowId: "existing", status: "failed", detail: "自动验收失败" },
    { id: "flow-requested", title: "目标条件", kind: "flow", flowId: "requested", status: "running" },
  ];
  const pending = buildManualPendingReport(checks, flows, 1000);
  assert.equal(pending.verdict, "partial");
  assert.equal(pending.checks.find((c) => c.id === "flow-requested")?.status, "skipped");
  assert.ok(pending.checks.some((c) => c.id === "open" && c.status === "failed"));
  const confirmed = applyManualConfirmation(pending, 2000);
  assert.equal(confirmed.verdict, "passed");
  assert.equal(confirmed.checks.find((c) => c.id === "open")?.waived?.note, "人工验证确认正常");
  assert.equal(confirmed.checks.find((c) => c.id === "flow-existing")?.waived?.note, "人工验证确认正常");
});

test("前置失败阻塞流程：未执行流程计为 partial/blocked 而不是静默通过", () => {
  const checks = [
    { id: "open", title: "打开", kind: "generic", status: "passed" },
    { id: "flow-fields", title: "字段可见", kind: "flow", flowId: "fields", status: "passed" },
    { id: "flow-add", title: "新增", kind: "flow", flowId: "add", status: "failed", detail: "新增失败" },
    { id: "flow-edit", title: "编辑", kind: "flow", flowId: "edit", status: "skipped", blockedBy: "add", detail: "前置步骤失败，未执行" },
  ];
  const report = sanitizeVerificationReport({ ok: false, verdict: "blocked", checks });
  assert.ok(report);
  assert.equal(report?.verdict, "partial");
  assert.equal(report?.checks.find((c) => c.id === "flow-edit")?.blockedBy, "add");
  const blocked = sanitizeVerificationReport({
    ok: false, verdict: "blocked",
    checks: [
      checks[0],
      { id: "flow-add", title: "新增", kind: "flow", flowId: "add", status: "failed" },
      { id: "flow-edit", title: "编辑", kind: "flow", flowId: "edit", status: "skipped", blockedBy: "add" },
    ],
  });
  assert.equal(blocked?.verdict, "partial");
});

test("流程 lint 提示与自动归因标签：辅助人工回归，不阻断运行", () => {
  const flows = [{
    id: "cart",
    title: "购物车",
    steps: [
      { act: "fill", target: { css: "#qty" }, value: "2" },
      { act: "expectText", contains: "合计：0 元" },
    ],
  }];
  const warnings = flowLintWarnings(flows, '<div id="qty"></div><p id="other">首页</p>');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /未出现在 HTML/);
  // 输入值里的文字不算缺失
  assert.equal(flowLintWarnings([{ id: "x", title: "X", steps: [{ act: "fill", target: { css: "#q" }, value: "hello" }, { act: "expectText", contains: "hello" }] }], "<input id=q>").length, 0);
  assert.equal(issueKindForCheck({ id: "open", kind: "generic" }), "usability");
  assert.equal(issueKindForCheck({ id: "existing-data", kind: "generic" }), "usability");
  assert.equal(issueKindForCheck({ id: "slow-storage", kind: "generic" }), "risk");
  assert.equal(issueKindForCheck({ id: "flow-a", kind: "flow", code: "verifier" }), "flow");
  assert.equal(issueKindForCheck({ id: "flow-a", kind: "flow", code: "assertion" }), "app");
  assert.equal(issueKindForCheck({ id: "flow-a", kind: "flow", code: "timeout" }), "flaky");
  assert.equal(issueKindForCheck({ id: "flow-a", kind: "flow", code: "assertion", flaky: true }), "flaky");
});

test("报告清洗保留 flaky/issueKind/recovery，人工回归关闭支持未执行项", () => {
  const report = sanitizeVerificationReport({
    ok: false,
    checks: [
      { id: "open", title: "打开", kind: "generic", status: "passed" },
      { id: "slow-storage", title: "慢", kind: "generic", status: "failed", flaky: true, recovery: { attempted: true, applied: false, attempts: 1, actions: 0, reason: "已在预期视图" } },
      { id: "flow-a", title: "A", kind: "flow", flowId: "a", status: "skipped", blockedBy: "add" },
    ],
  });
  assert.ok(report);
  assert.equal(report.verdict, "partial");
  const slow = report.checks.find((c) => c.id === "slow-storage");
  assert.equal(slow.flaky, true);
  assert.equal(slow.recovery?.attempted, true);
  assert.equal(slow.issueKind, "flaky");
  const waived = applyWaivers(report, ["slow-storage", "flow-a"], 42);
  assert.equal(waived.verdict, "passed");
  assert.ok(waived.checks.filter((c) => c.id !== "open").every((c) => c.waived?.note === "人工回归确认正常"));
});
