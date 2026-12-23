// 静态校验单测（重点：a 标签内链死链检测）：node --test scripts/test-validate.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { findProblems } from "../lib/agent/validate.ts";

const link = (href) => `<!DOCTYPE html><html><body><a href="${href}">x</a></body></html>`;

test("站内相对路径是死链", () => {
  for (const href of ["/about.html", "./x", "x.html", "../product", "shop/1"]) {
    const problems = findProblems(link(href), "stop");
    assert.ok(problems.some((p) => p.code === "dead-link"), `${href} 应判为死链`);
  }
});

test("页内锚点不是死链", () => {
  for (const href of ["#sec", "#"]) {
    const problems = findProblems(link(href), "stop");
    assert.ok(!problems.some((p) => p.code === "dead-link"), `${href} 不应判为死链`);
  }
});

test("外部链接不是死链", () => {
  for (const href of ["https://example.com", "http://x.com/a", "//cdn.example.com/x"]) {
    const problems = findProblems(link(href), "stop");
    assert.ok(!problems.some((p) => p.code === "dead-link"), `${href} 不应判为死链`);
  }
});

test("mailto / tel / javascript: 不是死链", () => {
  for (const href of ["mailto:a@b.com", "tel:10086", "javascript:void(0)"]) {
    const problems = findProblems(link(href), "stop");
    assert.ok(!problems.some((p) => p.code === "dead-link"), `${href} 不应判为死链`);
  }
});

test("空 href 是死链", () => {
  const problems = findProblems(link(""), "stop");
  assert.ok(problems.some((p) => p.code === "dead-link"));
});

test("无 href 的 a 标签不触发", () => {
  const problems = findProblems("<!DOCTYPE html><html><body><a class=\"btn\">x</a></body></html>", "stop");
  assert.ok(!problems.some((p) => p.code === "dead-link"));
});

test("死链去重且报错可读", () => {
  const html = "<!DOCTYPE html><html><body><a href=\"/x\">1</a><a href=\"/x\">2</a><a href=\"/y\">3</a></body></html>";
  const problems = findProblems(html, "stop");
  const dead = problems.find((p) => p.code === "dead-link");
  assert.ok(dead);
  assert.ok(dead.text.includes("/x") && dead.text.includes("/y"));
});

test("其余校验不受影响", () => {
  const html = "localStorage.setItem(\"x\",1)";
  const problems = findProblems(html, "stop");
  assert.ok(problems.some((p) => p.code === "browser-storage"));
});

test("截断与无 HTML 仍优先返回", () => {
  assert.equal(findProblems("", "length")[0].code, "truncated");
  assert.equal(findProblems("", "stop")[0].code, "no-html");
});
