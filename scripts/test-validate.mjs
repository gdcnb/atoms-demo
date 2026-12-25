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

test("空脚本和占位注释脚本被拦截", () => {
  const placeholder = `<!DOCTYPE html><html><body><h1>图书</h1><div aria-busy="true">加载中…</div><script>/* ... 后续均由分步注释分段 ... */</script></body></html>`;
  const problems = findProblems(placeholder, "stop");
  const ph = problems.find((p) => p.code === "placeholder-script");
  assert.ok(ph, JSON.stringify(problems));
  assert.match(ph.text, /后续均由分步/, "报错应带上命中的占位注释片段");
  const empty = `<!DOCTYPE html><html><body><script>  </script></body></html>`;
  const emptyPh = findProblems(empty, "stop").find((p) => p.code === "placeholder-script");
  assert.ok(emptyPh);
  assert.match(emptyPh.text, /脚本为空或只有注释/);
  const ok = `<!DOCTYPE html><html><body><button id="b">b</button><script>document.getElementById("b").onclick = () => {};</script></body></html>`;
  assert.ok(!findProblems(ok, "stop").some((p) => p.code === "placeholder-script"));
  const staticPage = `<!DOCTYPE html><html><body><h1>纯展示</h1></body></html>`;
  assert.ok(!findProblems(staticPage, "stop").some((p) => p.code === "placeholder-script"));
});

test("正常代码与文案里的 todo: 不误判为占位脚本", () => {
  const kanban = `<!DOCTYPE html><html><body><div id="board"></div><script>
    const COLUMNS = ['todo', 'doing', 'done'];
    const LABELS = { todo: '待办', doing: '进行中', done: '已完成' };
    const sample = "TODO: 写周报";
    const hint = "待实现";
    const template = \`/* 后续省略代码 */\`;
    const re = /https?:\\/\\//;
    document.getElementById('board').textContent = COLUMNS.map((c) => LABELS[c]).join('|') + hint + template + re.source + sample;
  </script></body></html>`;
  const problems = findProblems(kanban, "stop");
  assert.ok(!problems.some((p) => p.code === "placeholder-script"), JSON.stringify(problems));
});

test("注释里的 TODO / 待实现仍被拦截", () => {
  for (const comment of ["// TODO: 实现拖拽", "/* 待实现 */", "// 此处省略拖拽逻辑"]) {
    const html = `<!DOCTYPE html><html><body><button id="b">b</button><script>
      ${comment}
      document.getElementById("b").onclick = () => {};
    </script></body></html>`;
    const problems = findProblems(html, "stop");
    assert.ok(problems.some((p) => p.code === "placeholder-script"), `${comment} 应被判为占位`);
  }
});

test("重复 id 被拦截并列出重复项", () => {
  const html = `<!DOCTYPE html><html><body><div id="list"></div><span id="list"></span><button id="ok">x</button></body></html>`;
  const problems = findProblems(html, "stop");
  const dup = problems.find((p) => p.code === "duplicate-id");
  assert.ok(dup, JSON.stringify(problems));
  assert.ok(dup.text.includes("#list"));
  const clean = `<!DOCTYPE html><html><body><div id="list"></div><button id="ok">x</button></body></html>`;
  assert.ok(!findProblems(clean, "stop").some((p) => p.code === "duplicate-id"));
  const dataId = `<!DOCTYPE html><html><body><div id="habit-manager"></div><button data-id="habit-manager">x</button><button aria-controls="habit-manager">y</button></body></html>`;
  assert.ok(!findProblems(dataId, "stop").some((p) => p.code === "duplicate-id"), "data-id/aria-controls 不算 id 属性");
});

test("规格契约检查：缺少规格控件 id 或数据键返回 spec-missing，满足时通过", () => {
  const spec = {
    title: "待办",
    views: [],
    data: [{ key: "todo_items_v1", default: [] }],
    controls: [{ id: "add-btn", label: "添加" }],
    states: [],
    interactions: [],
    design: {},
  };
  const ok = `<!DOCTYPE html><html><body><button id="add-btn">添加</button><script>window.appStorage.set("todo_items_v1", []);</script></body></html>`;
  assert.ok(!findProblems(ok, "stop", { spec }).some((p) => p.code === "spec-missing"));
  const bad = `<!DOCTYPE html><html><body><button>添加</button></body></html>`;
  const problems = findProblems(bad, "stop", { spec });
  const missing = problems.filter((p) => p.code === "spec-missing");
  assert.equal(missing.length, 2, JSON.stringify(problems));
  assert.ok(missing.some((p) => p.text.includes("#add-btn")));
  assert.ok(missing.some((p) => p.text.includes("todo_items_v1")));
});
