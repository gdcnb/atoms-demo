// 视觉交互设计基座单测：注入幂等/顺序/剥离、无外部依赖、指南与运行时同步
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DESIGN_BASE_ATTR,
  DESIGN_BASE_CSS,
  DESIGN_BASE_GUIDE,
  DESIGN_BASE_JS,
  ensureDesignBase,
  hasDesignBase,
  stripDesignBase,
} from "../lib/agent/designBase.ts";

const page = `<!DOCTYPE html><html lang="zh-CN"><head><title>t</title><style>body{background:#fff}</style></head><body><h1>标题</h1><script>console.log(1)</script></body></html>`;

test("基座注入到 head 开头、位于模型样式之前，并补齐 viewport", () => {
  const out = ensureDesignBase(page);
  assert.match(out, /<meta[^>]*name="viewport"[^>]*width=device-width/);
  assert.ok(hasDesignBase(out));
  const headEnd = out.indexOf("</head>");
  const baseIdx = out.indexOf(`<style ${DESIGN_BASE_ATTR}`);
  const modelStyleIdx = out.indexOf("<style>body{background:#fff}</style>");
  const scriptIdx = out.indexOf(`<script ${DESIGN_BASE_ATTR}`);
  assert.ok(baseIdx > 0 && baseIdx < modelStyleIdx, "基座应在模型样式之前，模型样式可覆盖");
  assert.ok(scriptIdx > 0 && scriptIdx < headEnd, "交互运行时在 head 内、模型脚本之前");
});

test("注入幂等且不重复叠加 viewport / 基座块", () => {
  const once = ensureDesignBase(page);
  const twice = ensureDesignBase(once);
  assert.equal(twice, once);
  assert.equal((twice.match(/data-atoms-design-base="1"/g) || []).length, 2);
  assert.equal((twice.match(/name="viewport"/g) || []).length, 1);
});

test("已有 viewport 不重复补齐", () => {
  const withViewport = page.replace("<title>", '<meta name="viewport" content="width=device-width, initial-scale=1"><title>');
  const out = ensureDesignBase(withViewport);
  assert.equal((out.match(/name="viewport"/g) || []).length, 1);
});

test("stripDesignBase 移除基座样式与运行时，可用于验收流程编译", () => {
  const out = ensureDesignBase(page);
  const stripped = stripDesignBase(out);
  assert.ok(!stripped.includes(DESIGN_BASE_ATTR));
  assert.ok(stripped.includes("<style>body{background:#fff}</style>"));
  assert.ok(!hasDesignBase(stripped));
  assert.equal(ensureDesignBase(stripped), out);
});

test("缺少 head 时兜底到 html 标签后或文档开头", () => {
  const noHead = `<!DOCTYPE html><html><body><h1>x</h1></body></html>`;
  const out = ensureDesignBase(noHead);
  assert.ok(hasDesignBase(out));
  assert.match(out, /<meta[^>]*name="viewport"[^>]*width=device-width/);
  const bare = `<div>fragment</div>`;
  assert.ok(hasDesignBase(ensureDesignBase(bare)));
});

test("ATOMS_DESIGN_BASE=off 时不注入", () => {
  const prev = process.env.ATOMS_DESIGN_BASE;
  process.env.ATOMS_DESIGN_BASE = "off";
  try {
    assert.equal(ensureDesignBase(page), page);
  } finally {
    if (prev === undefined) delete process.env.ATOMS_DESIGN_BASE;
    else process.env.ATOMS_DESIGN_BASE = prev;
  }
});

test("基座无外部资源、无浏览器存储与 eval（满足单文件 + CSP）", () => {
  const all = `${DESIGN_BASE_CSS}\n${DESIGN_BASE_JS}`;
  assert.ok(!/https?:\/\//i.test(all));
  assert.ok(!/\b(localStorage|sessionStorage|indexedDB)\b/.test(all));
  assert.ok(!/\beval\s*\(|new Function\b/.test(all));
  assert.ok(!/<\/script/i.test(DESIGN_BASE_JS));
  assert.ok(!/<\/style/i.test(DESIGN_BASE_CSS));
});

test("指南覆盖基座的主要类名、token 与交互运行时 API", () => {
  for (const name of [
    ".container", ".btn", ".btn-primary", ".btn-danger", ".card", ".field", ".input", ".select", ".textarea",
    ".badge", ".list-item", ".empty", ".skeleton", ".spinner", ".toast", "dialog.dialog", ".tab",
    "atomsUI.toast", "atomsUI.confirm", "atomsUI.setBusy",
    "--color-primary", "--space-1..--space-8", "--duration-fast/base/slow", "--ease-standard/out/in",
  ]) {
    assert.ok(DESIGN_BASE_GUIDE.includes(name), `指南缺少 ${name}`);
  }
  for (const cls of [".container{", ".btn{", ".card{", ".field{", ".toast{", "dialog.dialog{", ".tabs{"]) {
    assert.ok(DESIGN_BASE_CSS.includes(cls), `CSS 缺少 ${cls}`);
  }
  assert.ok(DESIGN_BASE_JS.includes("window.atomsUI"));
  assert.ok(DESIGN_BASE_JS.includes("prefers-reduced-motion") === false);
  assert.ok(DESIGN_BASE_CSS.includes("prefers-reduced-motion"));
});
