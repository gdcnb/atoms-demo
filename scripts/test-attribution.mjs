// 问题 → 步骤归属规则的单测：node --test scripts/test-attribution.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { attributeProblems } from "../lib/agent/attribution.ts";

const ledgerPlan = [
  { title: "界面布局与空状态" },
  { title: "添加/删除支出", criteria: "可输入金额" },
  { title: "统计支出总额" },
  { title: "数据持久化", criteria: "刷新后数据仍在" },
];

test("browser-storage 归属到含「持久化」的步骤", () => {
  assert.equal(attributeProblems([{ code: "browser-storage", text: "使用了浏览器存储" }], ledgerPlan), 3);
});

test("browser-storage 按「记录」关键词归属", () => {
  const plan = [
    { title: "界面布局" },
    { title: "记录每一笔支出" },
    { title: "统计总额" },
  ];
  assert.equal(attributeProblems([{ code: "browser-storage", text: "使用了浏览器存储" }], plan), 1);
});

test("browser-storage 也能按验收标准关键词归属", () => {
  const plan = [
    { title: "实现添加按钮" },
    { title: "实现保存功能", criteria: "数据不丢失" },
  ];
  assert.equal(attributeProblems([{ code: "browser-storage", text: "使用了浏览器存储" }], plan), 1);
});

test("external-resource 归属到含「图标」的步骤", () => {
  const plan = [
    { title: "顶部导航" },
    { title: "引入图标与字体" },
    { title: "列表渲染" },
  ];
  assert.equal(attributeProblems([{ code: "external-resource", text: "引用了外部资源" }], plan), 1);
});

test("truncated / no-html / too-large 无法归属 → null（整体重试）", () => {
  assert.equal(attributeProblems([{ code: "truncated", text: "截断" }], ledgerPlan), null);
  assert.equal(attributeProblems([{ code: "no-html", text: "无 HTML" }], ledgerPlan), null);
  assert.equal(attributeProblems([{ code: "too-large", text: "过大" }], ledgerPlan), null);
});

test("placeholder-script 是整份文档问题 → null（不误归到含「数据」的步骤）", () => {
  const plan = [
    { title: "搭建三列看板布局", criteria: "可见三列" },
    { title: "实现卡片数据模型与渲染", criteria: "每列正确展示对应卡片" },
  ];
  assert.equal(attributeProblems([{ code: "placeholder-script", text: "脚本中有占位省略注释" }], plan), null);
});

test("没有计划 → null", () => {
  assert.equal(attributeProblems([{ code: "browser-storage", text: "x" }], undefined), null);
  assert.equal(attributeProblems([{ code: "browser-storage", text: "x" }], []), null);
});

test("关键词无命中 → null", () => {
  const plan = [{ title: "界面布局" }, { title: "按钮交互" }];
  assert.equal(attributeProblems([{ code: "browser-storage", text: "x" }], plan), null);
});

test("多个问题取第一个可归属的步骤", () => {
  const plan = [
    { title: "界面布局" },
    { title: "图标与资源" },
    { title: "数据存储" },
  ];
  const problems = [
    { code: "browser-storage", text: "存储" },
    { code: "external-resource", text: "外链" },
  ];
  assert.equal(attributeProblems(problems, plan), 2);
});
