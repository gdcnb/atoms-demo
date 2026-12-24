// 修复收敛相关纯函数单测：模型档位解析、改动摘要、诊断解析、账本预算
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveModelTier, escalationAvailable } from "../lib/llm.ts";
import { summarizeDiff } from "../lib/agent/diff.ts";
import { extractDiagnosis } from "../lib/agent/diagnosis.ts";
import { clipAttemptLedger } from "../lib/agent/ledger.ts";

function withEnv(patch, fn) {
  const saved = {};
  for (const key of Object.keys(patch)) {
    saved[key] = process.env[key];
    if (patch[key] === undefined) delete process.env[key];
    else process.env[key] = patch[key];
  }
  try { return fn(); } finally {
    for (const key of Object.keys(patch)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test("模型档位：默认模型、DeepSeek 默认 pro、显式配置与关闭", () => {
  withEnv({ LLM_BASE_URL: "https://api.deepseek.com/v1", LLM_MODEL: "deepseek-flash", LLM_ESCALATION_MODEL: undefined, LLM_REASONING_EFFORT: undefined, LLM_ESCALATION_REASONING_EFFORT: undefined }, () => {
    assert.equal(resolveModelTier("default").model, "deepseek-flash");
    const strong = resolveModelTier("strong");
    assert.equal(strong.tier, "strong");
    assert.equal(strong.model, "deepseek-v4-pro");
    assert.equal(escalationAvailable(), true);
  });
  withEnv({ LLM_BASE_URL: "https://api.deepseek.com/v1", LLM_MODEL: "deepseek-flash", LLM_ESCALATION_MODEL: "custom-pro" }, () => {
    assert.equal(resolveModelTier("strong").model, "custom-pro");
  });
  withEnv({ LLM_BASE_URL: "https://api.deepseek.com/v1", LLM_MODEL: "deepseek-flash", LLM_ESCALATION_MODEL: "off" }, () => {
    assert.equal(resolveModelTier("strong").tier, "default");
    assert.equal(resolveModelTier("strong").model, "deepseek-flash");
    assert.equal(escalationAvailable(), false);
  });
  withEnv({ LLM_BASE_URL: "http://mock/v1", LLM_MODEL: "mock", LLM_ESCALATION_MODEL: undefined }, () => {
    assert.equal(resolveModelTier("strong").tier, "default");
  });
  withEnv({ LLM_BASE_URL: "http://mock/v1", LLM_MODEL: "mock", LLM_ESCALATION_MODEL: "mock" }, () => {
    assert.equal(resolveModelTier("strong").tier, "default");
  });
});

test("改动摘要只保留变化行并受字符预算限制", () => {
  const base = "<html>\n<h1>v1</h1>\n<p>same</p>\n</html>";
  const next = "<html>\n<h1>v2</h1>\n<p>same</p>\n</html>";
  const summary = summarizeDiff(base, next);
  assert.match(summary, /- <h1>v1<\/h1>/);
  assert.match(summary, /\+ <h1>v2<\/h1>/);
  assert.doesNotMatch(summary, /same/);
  const long = summarizeDiff("old\n" + "x".repeat(5000), "new\n" + "y".repeat(5000), 200);
  assert.ok(long.length <= 240);
  assert.match(long, /截断/);
});

test("诊断解析：提取根因/依据两行并限制长度", () => {
  const paired = extractDiagnosis("根因：90°扇区 clip-path 与 45° 步进不匹配\n依据：相邻扇区覆盖文字\n<!DOCTYPE html><html>...</html>");
  assert.equal(paired, "根因：90°扇区 clip-path 与 45° 步进不匹配；依据：相邻扇区覆盖文字");
  const loose = extractDiagnosis("说明文字\n根因：A\n改法：C\n多余内容");
  assert.match(loose, /根因：A/);
  assert.match(loose, /改法：C/);
  assert.equal(extractDiagnosis("没有任何诊断标记"), "");
  assert.ok(extractDiagnosis(`根因：${"很长".repeat(600)}`).length <= 900);
});

test("尝试账本按字符预算截断并带截断标记", () => {
  assert.equal(clipAttemptLedger("short", 20), "short");
  const clipped = clipAttemptLedger("a".repeat(500), 100);
  assert.ok(clipped.startsWith("a".repeat(100)));
  assert.match(clipped, /更早的尝试摘要已截断/);
  assert.ok(clipped.length <= 120);
});

