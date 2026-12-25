// 本地模拟 OpenAI 兼容流式接口，供 e2e 测试使用，不依赖真实模型密钥
// 支持：步骤进度标记、按需求关键词注入校验失败（localStorage）、SEARCH/REPLACE 补丁响应、慢速流
import http from "node:http";

const PORT = Number(process.env.MOCK_PORT || 3199);
const requests = [];

// 带步骤标记的页面（标记 = 开始实现该步，DONE = 全部完成）；
// withViolation 时在步骤 2 段落注入 localStorage 违规
const marked = (label, withViolation = false) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${label}</title></head>
<body>
<!--STEP:1-->
<h1>${label}</h1>
<p id="out">loading</p>
<button id="save">save</button>
<!--STEP:2-->
<script>
(async () => {
  const out = document.getElementById("out");
  const show = (v) => { out.textContent = "loaded:" + JSON.stringify(v); };
  try { show(await window.appStorage.get("notes")); } catch (e) { show(null); }
  document.getElementById("save").onclick = async () => {
${withViolation ? '    localStorage.setItem("notes", "x");\n' : ""}    await window.appStorage.set("notes", { text: "hello", count: 1 });
    out.textContent = "saved";
  };
})();
</script>
<!--STEP:DONE-->
</body></html>`;

// 修复 localStorage 违规的最小补丁（替换为空）
const GOOD_PATCH = `<<<<<<< SEARCH
localStorage.setItem("notes", "x");
=======
>>>>>>> REPLACE`;

// 修复内链死链的最小补丁（站内路径 → 页内锚点）
const DEAD_LINK_PATCH = `<<<<<<< SEARCH
<a href="/product.html">产品</a>
=======
<a href="#product">产品</a>
>>>>>>> REPLACE`;

// 修改流的最小补丁（标题 v1 → modified）
const MODIFY_PATCH = `<<<<<<< SEARCH
<h1>v1</h1>
=======
<h1>modified</h1>
>>>>>>> REPLACE`;

const BAD_PATCH = "抱歉，这里没有可用的补丁。";

// 验收故障注入场景：静态检查都通过，但运行起来会失败
const deadPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>dead</title></head>
<body><h1>dead</h1><p id="out">loading</p><button id="save">save</button></body></html>`;

const blankPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>blank</title><style>body{display:none}</style></head>
<body><div>看不见的内容</div></body></html>`;

const noPersistPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>nopersist</title></head>
<body><h1>nopersist</h1><p id="out">loading</p><button id="save">save</button>
<script>
document.getElementById("save").onclick = () => { document.getElementById("out").textContent = "saved"; };
</script></body></html>`;

const dataCrashPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>datacrash</title></head>
<body><h1>datacrash</h1><p id="out">loading</p><button id="save">save</button>
<script>
(async () => {
  const data = await window.appStorage.get("notes").catch(() => null);
  if (data) { document.body.innerHTML = ""; throw new Error("数据加载崩溃"); }
  document.getElementById("out").textContent = "loaded";
  document.getElementById("save").onclick = async () => {
    await window.appStorage.set("notes", { text: "hello" });
    document.getElementById("out").textContent = "saved";
  };
})();
</script></body></html>`;

const brokenScenarios = [
  ["验收失败应用", deadPage],
  ["白屏应用", blankPage],
  ["刷新丢数据应用", noPersistPage],
  ["存数据崩应用", dataCrashPage],
];
const brokenPage = (text) => brokenScenarios.find(([key]) => text.includes(key))?.[1];

// 首版点击后显示 draft，流程期望 saved；补丁只需把 draft 改成 saved，页面其余部分应保持原样
const needPatchPage = () => marked("v1").replace('out.textContent = "saved";', 'out.textContent = "draft";');

// 隐藏视图里也有同名按钮：nth 必须先过滤可见元素，否则会选中隐藏按钮造成误报
const hiddenViewPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>hidden-view</title>
<style>.view{display:none}.view.active{display:block}</style></head>
<body>
<nav><button id="goCat">全部商品</button></nav>
<section id="home" class="view active"><button>查看详情</button></section>
<section id="cat" class="view"><button onclick="document.getElementById('out').textContent='detail-ok'">查看详情</button></section>
<p id="out">loading</p>
<script>
document.getElementById("goCat").onclick = () => {
  document.getElementById("home").classList.remove("active");
  document.getElementById("cat").classList.add("active");
};
</script>
</body></html>`;

// 修改后保存按钮失效、但页面仍显示 modified：已有保存流程回归失败，新增的“显示标题”流程通过
const regressionPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>regression</title></head>
<body><h1>modified</h1><p id="out">loading</p><button id="save">save</button></body></html>`;

// 同一流程里两条断言都不满足：首轮验收要一次报全，修复第一项后第二轮只报剩下的一项
// 运行时恢复场景：购物车内容初始隐藏，流程漏了点击“购物车”导航；恢复应只补这一步点击
const recoverablePage = () => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>recoverable</title></head>
<body>
<h1>商店</h1>
<nav><button id="goCart">购物车</button></nav>
<section id="home"><p>首页</p><button id="add">加入购物车</button></section>
<section id="cart" hidden><p>购物车合计：0 元</p></section>
<script>
document.getElementById("goCart").onclick = () => {
  document.getElementById("home").hidden = true;
  document.getElementById("cart").hidden = false;
};
</script>
</body></html>`;

const recoverableBugPage = () => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>recoverable-bug</title></head>
<body>
<h1>商店</h1>
<nav><button id="goCart">购物车</button></nav>
<section id="home"><p>首页</p><button id="add">加入购物车</button></section>
<section id="cart" hidden><p>购物车合计：100 元</p></section>
<script>
document.getElementById("goCart").onclick = () => {
  document.getElementById("home").hidden = true;
  document.getElementById("cart").hidden = false;
};
</script>
</body></html>`;

const multiAssertPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>multi</title></head>
<body><h1>v1</h1><p id="out">none</p></body></html>`;

// 失败现场快照场景：页面实际显示近义文案“全天候续航”，验收期望“全天续航”
const nearCopyPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>near-copy</title></head>
<body><h1>v1</h1><p id="out">🔋 全天候续航</p><p id="dynamic"></p><input id="nick" aria-label="昵称" value="">
<script>document.getElementById("dynamic").textContent = "动态内容"; document.getElementById("nick").value = "已输入昵称";</script></body></html>`;

// 动画 + 异步加载场景：数据加载中 1.8s，抽奖用 2.8s CSS transition + transitionend 才显示结果弹窗
const wheelMotionPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>wheel-motion</title>
<style>
#wheelBox{width:80px;height:80px;background:#f59e0b;transition:transform 2.8s ease}
#wheelBox.spin{transform:rotate(720deg)}
#mask{display:none;position:fixed;inset:0;background:rgba(0,0,0,.5);align-items:center;justify-content:center}
#mask.show{display:flex}
.modal{background:#fff;padding:20px;animation:zoom .2s ease}
@keyframes zoom{from{opacity:0;transform:scale(.9)}to{opacity:1;transform:none}}
</style></head>
<body>
<h1>v1</h1>
<div id="loading" aria-busy="true">加载中…</div>
<div id="content" hidden>
  <canvas id="wheelCanvas" width="200" height="200"></canvas>
  <div id="wheelBox"></div>
  <button id="spinBtn2">开始抽奖</button>
  <div id="recList"></div>
</div>
<div id="mask" class="mask"><div class="modal"><h3>恭喜中奖</h3><p>再来一次（剩余 49 份）</p><button id="mClose">开心收下</button></div></div>
<script>
(async function(){
  await new Promise(r => setTimeout(r, 1800));
  try { await window.appStorage.get("items"); } catch (e) {}
  document.getElementById("loading").remove();
  document.getElementById("content").hidden = false;
})();
const btn = document.getElementById("spinBtn2");
let busy = false;
btn.onclick = async () => {
  if (busy) return; busy = true;
  const box = document.getElementById("wheelBox");
  box.classList.add("spin");
  let finished = false;
  const onEnd = async () => {
    if (finished) return; finished = true;
    box.removeEventListener("transitionend", onEnd);
    const rec = document.createElement("div");
    rec.className = "rec";
    rec.textContent = "抽奖记录：剩余 49 份";
    document.getElementById("recList").appendChild(rec);
    document.getElementById("mask").classList.add("show");
    busy = false;
  };
  box.addEventListener("transitionend", onEnd);
  setTimeout(onEnd, 9000);
};
document.getElementById("mClose").onclick = () => {
  document.getElementById("mask").classList.remove("show");
};
</script></body></html>`;

// 人类可读文案 + 已人工关闭只读弹层场景：隐藏弹窗 #prizeDialog 永远不会显示
const humanCopyPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>human-copy</title>
<style>.mask{display:none}</style></head>
<body><h1>v1</h1><p>页面正常</p>
<div id="prizeDialog" class="mask"><div class="modal"><h3>恭喜中奖</h3><button>开心收下</button></div></div>
</body></html>`;

// 转盘扇区重叠裁切场景：8 个 90° 楔形按 45° 旋转，后绘制的扇区盖住前面扇区的文字
const clippedWheelPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>clipped-wheel</title>
<style>
.wheel{position:relative;width:240px;height:240px;border-radius:50%;overflow:hidden;background:#eee}
.sector{position:absolute;inset:0;clip-path:polygon(50% 50%,0 0,100% 0);transform-origin:50% 50%;background:#fff7cc}
.sector:nth-child(2n){background:#ffe08a}
.sector-label{position:absolute;left:50%;top:6%;width:16%;transform:translateX(-50%);text-align:center;font-size:10px;font-weight:700;color:#3a1a00}
</style></head>
<body><h1>v1</h1>
<div class="wheel" id="wheel">
  <div class="sector" style="transform:rotate(22.5deg)"><div class="sector-label">手机</div></div>
  <div class="sector" style="transform:rotate(67.5deg)"><div class="sector-label">耳机</div></div>
  <div class="sector" style="transform:rotate(112.5deg)"><div class="sector-label">水杯</div></div>
  <div class="sector" style="transform:rotate(157.5deg)"><div class="sector-label">红包</div></div>
  <div class="sector" style="transform:rotate(202.5deg)"><div class="sector-label">谢谢</div></div>
  <div class="sector" style="transform:rotate(247.5deg)"><div class="sector-label">再来</div></div>
  <div class="sector" style="transform:rotate(292.5deg)"><div class="sector-label">优惠</div></div>
  <div class="sector" style="transform:rotate(337.5deg)"><div class="sector-label">现金</div></div>
</div></body></html>`;

const CLIPPED_WHEEL_PATCH = [
  "<<<<<<< SEARCH",
  "clip-path:polygon(50% 50%,0 0,100% 0)",
  "=======",
  "clip-path:polygon(50% 50%,29.3% 0,70.7% 0)",
  ">>>>>>> REPLACE",
].join("\n");

// 定向验证场景：A 奖项文字被覆盖，B 可单独被覆盖，C 始终正常
const stagedPage = ({ aCovered = false, bCovered = false, aText = "手机", done = false } = {}) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>staged</title>
<style>.box{position:relative;width:200px;height:40px}.t{position:absolute;left:8px;top:8px;z-index:1}.cover{position:absolute;inset:0;background:#fff;z-index:2}</style></head>
<body><h1>v1</h1>
<div class="box"><span class="t" id="a">${aText}</span>${aCovered ? '<div class="cover"></div>' : ""}</div>
<div class="box"><span class="t" id="b">B成功</span>${bCovered ? '<div class="cover"></div>' : ""}</div>
<p id="c">C成功</p>${done ? '<p id="doneMarker">目标达成</p>' : ""}
</body></html>`;

// 人工终止自动验收场景：生成通过；修改候选的旧流程不会通过，验收会等待 6 秒供人工终止
const slowVerifyPage = (label) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>slow-verify</title></head>
<body><h1>${label}</h1><p>${label === "v1" ? "首页正常" : "修改完成"}</p></body></html>`;

// 阶段二场景：渐进修复（历史失败流程 + 条件部分改善）、三次候选升级、草稿继续
const progressivePage = (labels) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>progressive</title></head>
<body><h1>v1</h1><div id="labels">${labels.map((label) => `<span class="lbl">${label}</span>`).join("")}</div></body></html>`;
const upgradePage = (text) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>upgrade</title></head>
<body><h1>v1</h1><p id="target">${text}</p></body></html>`;
const draftPage = (label) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>draft</title></head>
<body><h1>${label}</h1><p id="draftMarker">${label === "v1" ? "旧内容" : "草稿结果"}</p></body></html>`;
const noImprovePage = (target, extra = "") => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>no-improve</title></head>
<body><h1>v1</h1><p id="target">${target}</p>${extra}</body></html>`;

// 样式溢出回归场景：删除按钮放在 .qty 里，被通用 .qty button{width:26px;height:26px} 压窄，文字溢出边框
const overflowPage = (fixed) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>overflow-case</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: -apple-system, sans-serif; }
  .btn { background: #1e3a5f; color: #fff; border: none; border-radius: 8px; padding: 7px 12px; font-size: 13px; cursor: pointer; }
  .btn.danger { background: #fff; color: #d92b2b; border: 1px solid #f0b3b3; }
  .qty { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
  .qty button { width: 26px; height: 26px; border-radius: 6px; border: 1px solid #cfd8e3; background: #fff; font-size: 15px; line-height: 1; cursor: pointer; }
  ${fixed ? ".qty .btn.danger { width: auto; height: auto; padding: 7px 12px; font-size: 13px; line-height: 1.2; }" : ""}
</style></head>
<body>
<h1>眼镜商城</h1>
<button id="addBtn" type="button">加入购物车</button>
<div id="cart"></div>
<script>
document.getElementById("addBtn").onclick = function () {
  document.getElementById("cart").innerHTML = '<div class="qty"><button type="button" aria-label="减少数量">-</button><span>1</span><button type="button" aria-label="增加数量">+</button><button type="button" class="btn danger">删除</button></div>';
};
</script></body></html>`;

// 视觉交互基座场景：页面使用基座类与 atomsUI.toast / confirm，验证注入的 CSS+JS 在验收与预览中生效
const designBasePage = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>设计基座应用</title></head>
<body>
  <main class="container stack">
    <h1>设计基座应用</h1>
    <div class="row">
      <button class="btn btn-primary" id="act" type="button">添加</button>
      <button class="btn btn-danger" id="del" type="button">删除</button>
    </div>
    <p id="out">初始</p>
  </main>
  <script>
  document.getElementById("act").onclick = function () {
    document.getElementById("out").textContent = "已添加";
    window.atomsUI.toast("添加成功", { type: "success", duration: 5000 });
  };
  document.getElementById("del").onclick = async function () {
    var ok = await window.atomsUI.confirm({ title: "确认删除？", message: "删除后不可恢复", confirmText: "确认删除", danger: true });
    if (!ok) return;
    document.getElementById("out").textContent = "已删除";
    window.atomsUI.toast("已删除", { type: "success", duration: 5000 });
  };
  </script>
</body></html>`;

const setupBlockedPage = () => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>setup-blocked</title></head>
<body><h1>图书管理</h1><input id="title"><button id="addBook">添加</button><button id="editBtn">编辑</button><p id="list"></p>
<script>window.__setupNoop = true;</script></body></html>`;
const setupBlockedFlows = () => ({
  flows: [
    {
      id: "add-book",
      title: "新增图书前置",
      criterion: "可以新增图书",
      steps: [
        { act: "fill", target: { css: "#title" }, value: "测试图书", phase: "setup", desc: "输入书名" },
        { act: "click", target: { css: "#addBook" }, phase: "setup", desc: "点击添加图书" },
        { act: "expectText", contains: "测试图书", phase: "setup", desc: "看到新增的图书" },
        { act: "expectText", contains: "新增成功提示", desc: "看到新增成功提示" },
      ],
    },
    {
      id: "edit-book",
      title: "编辑图书",
      criterion: "可以编辑图书",
      steps: [
        { act: "fill", target: { css: "#title" }, value: "待编辑图书", phase: "setup", desc: "输入书名" },
        { act: "click", target: { css: "#addBook" }, phase: "setup", desc: "点击添加图书" },
        { act: "expectText", contains: "待编辑图书", phase: "setup", desc: "看到新增的图书" },
        { act: "click", target: { css: "#editBtn" }, desc: "点击编辑按钮" },
        { act: "expectText", contains: "已编辑", desc: "看到已编辑的图书" },
      ],
    },
  ],
  removed: [],
});
const manualVerifyPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>manual-verify</title></head>
<body><h1>人工验证应用</h1><button id="act">操作</button><p id="out">页面可用</p>
<script>document.getElementById("act").onclick = () => { document.getElementById("out").textContent = "已点击"; };</script></body></html>`;
const manualVerifyFlows = () => ({
  flows: [{
    id: "manual-wait",
    title: "等待一个不会出现的文字",
    criterion: "页面显示不会出现的文字",
    steps: [{ act: "expectText", contains: "永远不会出现", desc: "等待不会出现的文字" }],
  }],
  removed: [],
});
const stuckLoadingPage = () => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>stuck-loading</title></head>
<body><h1>持续加载应用</h1><div id="loadingEl" aria-busy="true">加载中…</div>
<script>window.__stuckLoading = true;</script></body></html>`;
const placeholderBrokenPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>placeholder</title></head>
<body><h1>占位脚本应用</h1><div id="list" aria-busy="true">加载中…</div>
<script>/* ... 后续均由分步注释分段 ... */</script></body></html>`;
const placeholderFixedPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>placeholder-fixed</title></head>
<body><h1>占位脚本应用已修复</h1><button id="btn">按钮</button><p id="out">初始</p>
<script>document.getElementById("btn").onclick = () => { document.getElementById("out").textContent = "clicked"; };</script></body></html>`;

// 表单 label 定位回归场景：<label for>/aria 关联的输入框和下拉框放在多层容器里
const formLabelPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>活动报名</title>
<style>
  .wrap { max-width: 520px; margin: 24px auto; padding: 0 16px; }
  .field { margin: 12px 0; }
  .field label { display: block; font-weight: 600; margin-bottom: 4px; }
  input, select { width: 100%; padding: 8px; box-sizing: border-box; }
</style></head>
<body><div class="wrap">
<h1>活动报名</h1>
<div class="field"><label for="name">姓名<span>*</span></label><input id="name" placeholder="请输入您的姓名"></div>
<div class="field"><label for="phone">手机号<span>*</span></label><input id="phone" type="tel" placeholder="请输入 11 位手机号"></div>
<div class="field"><label for="activity">报名项目<span>*</span></label><select id="activity"><option value="">请选择</option><option value="全程徒步（10km）">全程徒步（10km）</option><option value="休闲路线（5km）">休闲路线（5km）</option></select></div>
<button id="submitBtn" type="button">提交报名</button>
<div id="notice" role="status"></div>
<ul id="list"></ul>
</div>
<script>
(function () {
  var list = document.getElementById("list");
  var notice = document.getElementById("notice");
  function render(items) {
    list.innerHTML = "";
    (items || []).forEach(function (item) {
      var li = document.createElement("li");
      li.textContent = item.name + " " + item.phone + " " + item.activity;
      list.appendChild(li);
    });
  }
  window.appStorage.get("signups").then(function (value) { render(Array.isArray(value) ? value : []); }, function () { render([]); });
  document.getElementById("submitBtn").onclick = function () {
    var name = document.getElementById("name").value.trim();
    var phone = document.getElementById("phone").value.trim();
    var activity = document.getElementById("activity").value;
    if (!name || !phone || !activity) { notice.textContent = "请完整填写报名信息"; return; }
    if (!/^1\\d{10}$/.test(phone)) { notice.textContent = "请输入正确的 11 位手机号"; return; }
    window.appStorage.get("signups").then(function (value) {
      var items = Array.isArray(value) ? value : [];
      items.push({ name: name, phone: phone, activity: activity });
      return window.appStorage.set("signups", items).then(function () { return items; });
    }).then(function (items) {
      render(items);
      notice.textContent = "报名成功";
    }).catch(function () { notice.textContent = "提交失败"; });
  };
})();
</script>
</body></html>`;

const formLabelFlow = () => ({
  flows: [{
    id: "signup",
    title: "填写报名表并提交显示名单",
    criterion: "提交后提示成功并显示名单且刷新保留",
    steps: [
      { act: "fill", desc: "在姓名输入框输入姓名", target: { placeholder: "请输入您的姓名" }, value: "张三" },
      { act: "fill", desc: "在手机号输入框输入手机号", target: { label: "手机号" }, value: "13800138000" },
      { act: "select", desc: "选择报名项目", target: { label: "报名项目" }, value: "全程徒步（10km）" },
      { act: "click", desc: "点击提交报名按钮", target: { text: "提交报名", role: "button" } },
      { act: "expectText", desc: "看到报名成功提示", contains: "报名成功" },
      { act: "expectText", desc: "名单中显示张三", contains: "张三" },
      { act: "expectVisible", desc: "看到报名项目下拉框", target: { label: "报名项目" } },
      { act: "reload", desc: "刷新页面" },
      { act: "expectText", desc: "刷新后名单仍显示张三", contains: "张三" },
      { act: "expectText", desc: "刷新后名单仍显示手机号", contains: "13800138000" },
    ],
  }],
  removed: [],
});

const PATCH_NONE_TO_ALPHA = [
  "<<<<<<< SEARCH",
  '<p id="out">none</p>',
  "=======",
  '<p id="out">alpha</p>',
  ">>>>>>> REPLACE",
].join("\n");

const PATCH_ALPHA_TO_BOTH = [
  "<<<<<<< SEARCH",
  '<p id="out">alpha</p>',
  "=======",
  '<p id="out">alpha beta</p>',
  ">>>>>>> REPLACE",
].join("\n");

const PATCH_DRAFT_TO_SAVED = [
  "<<<<<<< SEARCH",
  '    out.textContent = "draft";',
  "=======",
  '    out.textContent = "saved";',
  ">>>>>>> REPLACE",
].join("\n");

function sse(res, content, usage = { prompt_tokens: 10, completion_tokens: 5 }) {
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

function slowSse(req, res, content, interval = 100) {
  const chunks = content.match(/[\s\S]{1,20}/g) ?? [];
  let i = 0;
  const timer = setInterval(() => {
    if (i < chunks.length) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunks[i++] }, finish_reason: null }] })}\n\n`);
    } else {
      clearInterval(timer);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    }
  }, interval);
  req.on("close", () => clearInterval(timer));
  return res;
}

http.createServer(async (req, res) => {
  if (req.url === "/__requests") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(requests));
  }
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  requests.push(body);
  const system = body.messages[0]?.content ?? "";
  const firstUser = body.messages.find((m) => m.role === "user")?.content ?? "";
  const allUser = body.messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
  const isRetry = allUser.includes("请修正后重新输出完整 HTML");
  res.writeHead(200, { "content-type": "text/event-stream" });

  // 运行时观察-恢复：根据失败现场补充中间操作（只允许操作，不改断言）
  if (system.includes("运行时恢复助手")) {
    if (allUser.includes("cart-total") || allUser.includes("恢复验收应用") || allUser.includes("恢复真问题应用")) {
      if (allUser.includes("当前恢复轮次：2")) {
        return sse(res, JSON.stringify({ actions: [], reason: "已补充进入购物车的操作，仍不满足断言，可能是应用问题" }));
      }
      return sse(res, JSON.stringify({
        actions: [{ act: "click", desc: "点击购物车导航", target: { role: "button", text: "购物车" } }],
        reason: "当前还在首页，需要先点击购物车导航进入目标视图",
      }));
    }
    return sse(res, JSON.stringify({ actions: [], reason: "当前页面已在预期视图/无法确认缺少什么操作" }));
  }

  // 反馈条件编译：把用户反馈转成可核对条件（mock 场景映射到对应页面的可验证变化）
  if (system.includes("自动化验收条件编译工程师")) {
    if (allUser.includes("补充：按钮改蓝色")) {
      return sse(res, JSON.stringify({ mode: "clarify", question: "还需要你确认按钮颜色吗？" }));
    }
    if (allUser.includes("无法核对应用") || allUser.includes("纯主观反馈应用")) {
      return sse(res, JSON.stringify({ automatable: false, question: "你希望具体看到哪个元素、在什么位置、显示成什么样子？" }));
    }
    const expectFlow = (id, title, contains) => ({
      id, title, steps: [{ act: "expectText", desc: `看到${contains}`, contains }],
    });
    if (allUser.includes("直接视觉应用")) {
      return sse(res, JSON.stringify({ mode: "direct", summary: "按用户描述直接调整页面按钮样式" }));
    }
    if (allUser.includes("基线满足应用")) {
      if (allUser.includes("上一版自动核对条件")) {
        return sse(res, JSON.stringify({ mode: "direct", summary: "现有核对条件无法区分修复前后，直接按描述修改样式" }));
      }
      return sse(res, JSON.stringify({ mode: "condition", flows: [expectFlow("weak", "标题可见", "v1")] }));
    }
    if (allUser.includes("条件辨别应用")) {
      if (allUser.includes("上一版自动核对条件")) {
        return sse(res, JSON.stringify({ mode: "condition", flows: [expectFlow("feedback-c", "目标文字正确", "目标正确")] }));
      }
      return sse(res, JSON.stringify({ mode: "condition", flows: [expectFlow("weak", "标题可见", "v1")] }));
    }
    if (allUser.includes("溢出断言应用")) {
      return sse(res, JSON.stringify({
        mode: "condition",
        flows: [{
          id: "delete-no-overflow",
          title: "删除按钮文字不超出边框",
          steps: [
            { act: "click", target: { css: "#addBtn" }, desc: "点击加入购物车" },
            { act: "expectVisible", target: { css: ".qty .btn.danger" }, desc: "看到删除按钮" },
            { act: "expectNoOverflow", target: { css: ".qty .btn.danger" }, desc: "删除按钮文字不超出边框" },
          ],
        }],
      }));
    }
    if (allUser.includes("改坏交互")) return sse(res, JSON.stringify({ automatable: true, flows: [expectFlow("feedback-c", "修改后的页面内容显示", "dead")] }));
    if (allUser.includes("回归失败场景")) return sse(res, JSON.stringify({ automatable: true, flows: [expectFlow("feedback-c", "修改后的标题显示", "modified")] }));
    if (allUser.includes("暂存应用")) {
      return sse(res, JSON.stringify({ automatable: true, flows: [expectFlow("feedback-c", "目标达成可见", "目标达成")] }));
    }
    if (allUser.includes("暂停应用")) return sse(res, JSON.stringify({ automatable: true, flows: [expectFlow("feedback-c", "修改后的页面内容显示", "v2")] }));
    if (allUser.includes("渐进应用")) {
      return sse(res, JSON.stringify({
        automatable: true,
        flows: [{
          id: "feedback-c", title: "补齐三个标签",
          steps: ["A", "B", "C"].map((text) => ({ act: "expectText", desc: `看到标签 ${text}`, contains: text })),
        }],
      }));
    }
    if (allUser.includes("升级应用")) return sse(res, JSON.stringify({ automatable: true, flows: [expectFlow("feedback-c", "目标文字正确", "目标正确")] }));
    if (allUser.includes("草稿应用")) return sse(res, JSON.stringify({ automatable: true, flows: [expectFlow("feedback-c", "草稿结果可见", "草稿结果")] }));
    if (allUser.includes("无改善应用")) return sse(res, JSON.stringify({ automatable: true, flows: [expectFlow("feedback-c", "目标文字正确", "目标正确")] }));
    if (allUser.includes("预算超限应用")) {
      return sse(res, JSON.stringify({ automatable: true, flows: [expectFlow("feedback-c", "修改后的标题显示", "modified")] }), { prompt_tokens: 250000, completion_tokens: 0 });
    }
    if (allUser.includes("改坏交互")) return sse(res, JSON.stringify({ automatable: true, flows: [expectFlow("feedback-c", "修改后的页面内容显示", "dead")] }));
    return sse(res, JSON.stringify({ automatable: true, flows: [expectFlow("feedback-c", "修改后的标题显示", "modified")] }));
  }

  if (system.includes("前端故障诊断专家")) {
    return sse(res, "根因：之前的改动没有触及根因\n依据：失败证据显示目标问题仍然存在\n改法：换一种实现方式重写相关区域");
  }

  // 页面实现规格：生成前的共享规格小调用
  if (system.includes("产品与前端架构师")) {
    const specJson = (controls = [], data = []) => JSON.stringify({
      title: "示例应用",
      views: [{ id: "home", name: "首页", purpose: "核心操作区" }],
      data,
      controls,
      states: ["loading", "empty", "error", "normal"],
      interactions: controls.length ? [{ trigger: "点击主要按钮", feedback: "界面状态更新并 toast 提示" }] : [],
      design: { direction: "简洁清晰", palette: ["#2563eb", "#f6f7f9", "#1c2430"], font: "system" },
    });
    if (firstUser.includes("规格降级应用")) return sse(res, "抱歉，这里不是合法 JSON");
    if (firstUser.includes("规格契约应用")) {
      return sse(res, specJson(
        [{ id: "save", label: "save", action: "保存记录" }],
        [{ key: "notes", shape: "{ text, count }", default: null }],
      ));
    }
    if (firstUser.includes("规格缺失重试应用")) {
      return sse(res, specJson([{ id: "retry-btn", label: "重试按钮", action: "确认" }], []));
    }
    if (firstUser.includes("规格缺失保留应用")) {
      return sse(res, specJson([{ id: "never-btn", label: "永不出现的按钮", action: "确认" }], []));
    }
    if (firstUser.includes("设计基座应用")) {
      return sse(res, specJson(
        [{ id: "act", label: "添加", action: "添加并提示" }, { id: "del", label: "删除", action: "确认后删除" }],
        [],
      ));
    }
    return sse(res, specJson());
  }

  // 规划请求：返回「标题｜验收标准」格式；失败注入场景把目标步骤放在第 2 步
  if (system.includes("产品经理")) {
    if (firstUser.includes("死链")) {
      return sse(res, "界面布局｜结构完整\n页面导航｜链接可点击\n展示内容｜显示列表");
    }
    if (firstUser.includes("失败") || firstUser.includes("双失败")) {
      return sse(res, "界面布局｜页面结构完整\n保存数据｜数据不丢失\n展示内容｜显示列表");
    }
    return sse(res, "添加记录｜保存内容刷新仍在\n展示统计｜显示记录总数\n删除记录｜可删除任意一条");
  }

  // 验收流程编译/修正请求：给所有 mock 页面一套相同的操作（点击保存 → 页面显示 saved → 刷新后仍能读回）
  const saveFlowObject = (saveSelector = "#save") => ({
    id: "save",
    title: "保存记录并在刷新后保留",
    criterion: "保存内容刷新仍在",
    steps: [
      { act: "click", target: { css: saveSelector } },
      { act: "expectText", target: { css: "#out" }, contains: "saved" },
      { act: "reload" },
      { act: "expectText", target: { css: "#out" }, contains: "loaded" },
    ],
  });
  const saveFlow = (saveSelector = "#save") => ({ flows: [saveFlowObject(saveSelector)], removed: [] });
  // 误判应用：选择器不存在但同一目标带 text，命中“页面存在同名可见控件”的疑似验收器误判
  const badTargetFlow = () => ({
    flows: [{
      ...saveFlowObject(),
      steps: saveFlowObject().steps.map((step, i) => (i === 0 ? { act: "click", target: { css: "#nope", text: "save" } } : step)),
    }],
    removed: [],
  });
  const slowVerifyFlows = () => ({
    flows: [{
      id: "slow-title",
      title: "首页标题保持 v1",
      criterion: "首页显示 v1",
      steps: [{ act: "expectText", desc: "看到首页标题 v1", contains: "v1" }],
    }],
    removed: [],
  });
  const clippedWheelFlow = () => ({
    flows: [{
      id: "prize-labels",
      title: "转盘奖项文字可见",
      criterion: "奖项文字不被遮挡或裁切",
      steps: [
        { act: "expectVisible", desc: "看到转盘上的奖项文字「手机」", target: { text: "手机" } },
        { act: "expectVisible", desc: "看到转盘上的奖项文字「耳机」", target: { text: "耳机" } },
      ],
    }],
    removed: [],
  });
  const stagedFlows = () => ({
    flows: [
      {
        id: "a",
        title: "奖项手机可见",
        criterion: "手机奖项可见",
        steps: [{ act: "expectVisible", desc: "看到手机奖项", target: { css: "#a" } }],
      },
      {
        id: "b",
        title: "B 内容可见",
        criterion: "B 内容可见",
        steps: [{ act: "expectVisible", desc: "看到 B 成功内容", target: { css: "#b" } }],
      },
      {
        id: "c",
        title: "C 内容可见",
        criterion: "C 内容可见",
        steps: [{ act: "expectVisible", desc: "看到 C 成功内容", target: { css: "#c" } }],
      },
    ],
    removed: [],
  });
  const wheelMotionFlow = () => ({
    flows: [
      {
        id: "spin-result",
        title: "点击抽奖后弹出中奖结果",
        criterion: "动画结束后显示结果弹窗",
        steps: [
          { act: "click", desc: "点击开始抽奖按钮", target: { css: "#spinBtn2" } },
          { act: "expectVisible", desc: "看到中奖结果弹窗", target: { css: "#mask" } },
          { act: "expectText", desc: "看到剩余奖品数量", contains: "剩余" },
        ],
      },
      {
        id: "record-after-spin",
        title: "抽奖后出现记录条目",
        criterion: "动画结束后记录出现在列表里",
        steps: [
          { act: "click", desc: "点击开始抽奖按钮", target: { css: "#spinBtn2" } },
          { act: "click", desc: "关闭中奖结果弹窗", target: { css: "#mClose" } },
          { act: "expectVisible", desc: "看到抽奖记录条目", target: { css: "#recList .rec" } },
        ],
      },
    ],
    removed: [],
  });
  const humanCopyFlow = () => ({
    flows: [
      {
        id: "home-ok",
        title: "首页正常展示",
        criterion: "首页显示标题",
        steps: [{ act: "expectText", desc: "看到首页标题", contains: "v1" }],
      },
      {
        id: "prize-dialog",
        title: "中奖弹窗可显示",
        criterion: "显示中奖弹窗",
        // 故意不带 desc：验证旧流程在 DOM 中推导自然名称，不暴露 #prizeDialog
        steps: [{ act: "expectVisible", target: { css: "#prizeDialog" } }],
      },
    ],
    removed: [],
  });
  const nearCopyFlow = () => ({
    flows: [
      {
        id: "home-title",
        title: "首页标题展示",
        criterion: "首页有标题",
        steps: [{ act: "expectText", contains: "v1" }],
      },
      {
        id: "near-copy",
        title: "首页展示续航卖点",
        criterion: "展示全天续航",
        steps: [
          { act: "expectText", contains: "全天续航" },
          { act: "expectText", contains: "不存在卖点" },
        ],
      },
    ],
    removed: [],
  });
  const multiAssertFlow = () => ({
    flows: [{
      id: "copy-check",
      title: "展示两项文案",
      criterion: "同时展示 alpha 和 beta",
      steps: [
        { act: "expectText", contains: "alpha" },
        { act: "expectText", contains: "beta" },
      ],
    }],
    removed: [],
  });
  const regressionFlows = () => ({
    flows: [
      saveFlowObject(),
      {
        id: "extra-pass",
        title: "修改后的标题可见",
        criterion: "页面显示 modified",
        steps: [{ act: "expectText", contains: "modified" }],
      },
    ],
    removed: [],
  });
  if (system.includes("验收流程修正工程师")) {
    if (allUser.includes("无改善应用") || allUser.includes("前置阻塞应用") || allUser.includes("持续加载应用")) {
      const label = allUser.indexOf("上一版流程");
      const start = label >= 0 ? allUser.indexOf("{", label) : -1;
      const end = start >= 0 ? allUser.indexOf("\n\n当前完整 HTML", start) : -1;
      if (start >= 0 && end > start) {
        try { return sse(res, JSON.stringify({ flows: JSON.parse(allUser.slice(start, end)).flows, removed: [] })); } catch {}
      }
    }
    if (allUser.includes("暂停应用")) return sse(res, JSON.stringify(slowVerifyFlows()));
    if (allUser.includes("裁切转盘应用")) return sse(res, JSON.stringify(clippedWheelFlow()));
    if (allUser.includes("暂存应用")) return sse(res, JSON.stringify(stagedFlows()));
    if (allUser.includes("转盘动画应用")) return sse(res, JSON.stringify(wheelMotionFlow()));
    if (allUser.includes("人类文案应用")) return sse(res, JSON.stringify(humanCopyFlow()));
    if (allUser.includes("近似文案应用")) return sse(res, JSON.stringify(nearCopyFlow()));
    if (allUser.includes("多项断言应用")) return sse(res, JSON.stringify(multiAssertFlow()));
    if (allUser.includes("误判应用")) return sse(res, JSON.stringify(badTargetFlow()));
    if (allUser.includes("回归失败场景")) return sse(res, JSON.stringify(regressionFlows()));
    // 错定位应用：修正时把不存在的 #nope 换回 #save；其余场景原样返回，进入应用修复
    return sse(res, JSON.stringify(saveFlow("#save")));
  }
  if (system.includes("自动化验收工程师")) {
    const previousRequested = () => {
      const match = allUser.match(/上一版验收流程[^\n]*\n(\{[\s\S]*?\n\})\n\n当前完整 HTML/);
      if (!match) return [];
      try {
        const parsed = JSON.parse(match[1]);
        return Array.isArray(parsed?.flows) ? parsed.flows.filter((f) => f && f.source === "requested") : [];
      } catch { return []; }
    };
    const wrap = (obj) => {
      const req = previousRequested();
      if (!req.length || !Array.isArray(obj?.flows)) return obj;
      const existing = new Set(obj.flows.map((f) => f.id));
      return { ...obj, flows: [...obj.flows, ...req.filter((f) => !existing.has(f.id))] };
    };
    if (allUser.includes("设计基座应用") && allUser.includes("请为下面的需求编写验收流程")) {
      return sse(res, JSON.stringify(wrap({
        flows: [
          {
            id: "toast-feedback",
            title: "点击添加后有反馈提示",
            criterion: "操作有可见反馈",
            steps: [
              { act: "click", target: { css: "#act" }, desc: "点击添加按钮" },
              { act: "expectText", contains: "添加成功", desc: "看到添加成功提示" },
              { act: "expectText", target: { css: "#out" }, contains: "已添加", desc: "看到状态变为已添加" },
            ],
          },
          {
            id: "confirm-delete",
            title: "删除前确认并在确认后删除",
            criterion: "危险操作有确认",
            steps: [
              { act: "click", target: { css: "#del" }, desc: "点击删除按钮" },
              { act: "expectText", contains: "确认删除？", desc: "看到确认弹层" },
              { act: "click", target: { role: "button", text: "确认删除" }, desc: "点击确认删除" },
              { act: "expectText", target: { css: "#out" }, contains: "已删除", desc: "看到删除完成" },
            ],
          },
        ],
        removed: [],
      })));
    }
    if (allUser.includes("恢复验收应用")) {
      return sse(res, JSON.stringify(wrap({ flows: [{
        id: "cart-total",
        title: "购物车合计正确",
        steps: [{ act: "expectText", contains: "购物车合计：0 元", desc: "看到购物车合计归零" }],
      }], removed: [] })));
    }
    if (allUser.includes("恢复真问题应用")) {
      return sse(res, JSON.stringify(wrap({ flows: [{
        id: "cart-total",
        title: "购物车合计归零",
        steps: [{ act: "expectText", contains: "购物车合计：0 元", desc: "看到购物车合计归零" }],
      }], removed: [] })));
    }
    if (allUser.includes("渐进应用")) {
      return sse(res, JSON.stringify(wrap({ flows: [
        { id: "title", title: "标题显示", steps: [{ act: "expectText", contains: "v1" }] },
        { id: "old-feature", title: "旧功能展示", steps: [{ act: "expectText", contains: "旧功能" }] },
      ], removed: [] })));
    }
    if (allUser.includes("升级应用") || allUser.includes("草稿应用") || allUser.includes("无改善应用")
      || allUser.includes("直接视觉应用") || allUser.includes("基线满足应用") || allUser.includes("条件辨别应用")) {
      return sse(res, JSON.stringify(wrap({ flows: [
        { id: "title", title: "标题显示", steps: [{ act: "expectText", contains: "v1" }] },
      ], removed: [] })));
    }
    if (allUser.includes("溢出断言应用")) {
      return sse(res, JSON.stringify(wrap({ flows: [
        { id: "title", title: "眼镜商城标题显示", steps: [{ act: "expectText", contains: "眼镜", desc: "看到眼镜商城标题" }] },
      ], removed: [] })));
    }
    if (allUser.includes("前置阻塞应用")) return sse(res, JSON.stringify(setupBlockedFlows()));
    if (allUser.includes("人工验证应用")) return sse(res, JSON.stringify(wrap(manualVerifyFlows())));
    if (allUser.includes("持续加载应用")) {
      return sse(res, JSON.stringify(wrap({ flows: [
        { id: "content", title: "页面内容显示", steps: [{ act: "expectText", contains: "持续加载" }] },
      ], removed: [] })));
    }
    if (allUser.includes("占位脚本应用")) {
      return sse(res, JSON.stringify(wrap({ flows: [
        { id: "click-check", title: "按钮点击后显示结果", steps: [
          { act: "click", target: { css: "#btn" }, desc: "点击按钮" },
          { act: "expectText", contains: "clicked", desc: "看到点击结果" },
        ] },
      ], removed: [] })));
    }
    if (allUser.includes("暂停应用")) return sse(res, JSON.stringify(wrap(slowVerifyFlows())));
    if (allUser.includes("裁切转盘应用")) return sse(res, JSON.stringify(wrap(clippedWheelFlow())));
    if (allUser.includes("暂存应用")) return sse(res, JSON.stringify(wrap(stagedFlows())));
    if (allUser.includes("转盘动画应用")) return sse(res, JSON.stringify(wrap(wheelMotionFlow())));
    if (allUser.includes("人类文案应用")) return sse(res, JSON.stringify(wrap(humanCopyFlow())));
    if (allUser.includes("近似文案应用")) return sse(res, JSON.stringify(wrap(nearCopyFlow())));
    if (allUser.includes("多项断言应用")) return sse(res, JSON.stringify(wrap(multiAssertFlow())));
    if (allUser.includes("误判应用")) return sse(res, JSON.stringify(wrap(badTargetFlow())));
    if (allUser.includes("回归失败场景")) return sse(res, JSON.stringify(wrap(regressionFlows())));
    if (allUser.includes("隐藏视图应用")) {
      return sse(res, JSON.stringify(wrap({
        flows: [{
          id: "hidden-view",
          title: "切换视图后点击可见按钮",
          criterion: "同名按钮不误选",
          steps: [
            { act: "click", target: { text: "全部商品" } },
            { act: "click", target: { text: "查看详情", nth: 0 } },
            { act: "expectText", contains: "detail-ok" },
          ],
        }],
        removed: [],
      })));
    }
    if (allUser.includes("表单标签应用")) return sse(res, JSON.stringify(wrap(formLabelFlow())));
    // 错定位应用：第一次编译故意给一个不存在的选择器，修正时按当前页面改回 #save
    const wrongTarget = allUser.includes("错定位应用") && !allUser.includes("#nope");
    const result = saveFlow(wrongTarget ? "#nope" : "#save");
    if (allUser.includes("部分通过应用")) {
      result.flows.push({
        id: "extra-check",
        title: "额外检查（模拟未通过项）",
        criterion: "额外要求",
        steps: [{ act: "expectText", contains: "完美结果" }],
      });
    }
    return sse(res, JSON.stringify(wrap(result)));
  }

  // 补丁请求：修改补丁（修改流首选）与修复补丁（生成重试）按用户消息结尾区分
  if (system.includes("SEARCH/REPLACE")) {
    if (allUser.includes("裁切转盘应用")) return sse(res, CLIPPED_WHEEL_PATCH);
    if (allUser.includes("渐进应用") || allUser.includes("升级应用") || allUser.includes("草稿应用") || allUser.includes("无改善应用")
      || allUser.includes("直接视觉应用") || allUser.includes("基线满足应用") || allUser.includes("条件辨别应用") || allUser.includes("溢出断言应用")
      || allUser.includes("失败人工兜底应用") || allUser.includes("白屏多轮修复应用") || allUser.includes("恢复真问题应用") || allUser.includes("恢复验收应用")) return sse(res, BAD_PATCH);
    if (allUser.includes("暂存应用")) return sse(res, BAD_PATCH);
    if (allUser.includes("多项断言应用")) {
      // 只从当前应用 HTML 判断，不要把尝试账本 diff 摘要里的旧代码当成当前页面
      const htmlMatch = allUser.match(/当前应用的完整 HTML：\s*(<!DOCTYPE[\s\S]*?<\/html>)/i);
      const currentHtml = htmlMatch ? htmlMatch[1] : allUser;
      if (currentHtml.includes('<p id="out">none</p>')) return sse(res, PATCH_NONE_TO_ALPHA);
      if (currentHtml.includes('<p id="out">alpha</p>')) return sse(res, PATCH_ALPHA_TO_BOTH);
      return sse(res, BAD_PATCH);
    }
    if (allUser.includes("回归失败场景")) return sse(res, BAD_PATCH);
    if (allUser.includes("改坏交互")) return sse(res, BAD_PATCH);
    if (allUser.includes("需要补丁应用")) return sse(res, PATCH_DRAFT_TO_SAVED);
    if (allUser.includes("修改补丁")) {
      if (firstUser.includes("改坏补丁")) return sse(res, BAD_PATCH);
      return sse(res, MODIFY_PATCH);
    }
    if (firstUser.includes("失败修复应用")) return sse(res, GOOD_PATCH);
    if (firstUser.includes("死链应用")) return sse(res, DEAD_LINK_PATCH);
    return sse(res, BAD_PATCH); // 失败回退应用 / 双失败应用：补丁不可用
  }

  const isFix = system.includes("运行时错误");
  const isModify = system.includes("修改要求");
  if (isFix) {
    if (allUser.includes("直接视觉应用") || allUser.includes("基线满足应用") || allUser.includes("条件辨别应用")) {
      return sse(res, noImprovePage("目标正确", "<p>直接修改完成</p>"));
    }
    if (allUser.includes("溢出断言应用")) return sse(res, overflowPage(true));
    if (allUser.includes("渐进应用")) return sse(res, progressivePage(["A", "B"]));
    if (allUser.includes("升级应用")) return sse(res, upgradePage(allUser.includes("【本次修复策略：换一种实现方式】") ? "目标正确" : "不对"));
    if (allUser.includes("草稿应用")) return sse(res, draftPage("v2"));
    if (allUser.includes("暂存应用")) {
      if (allUser.includes("手机2")) return sse(res, stagedPage({ done: true }));
      return sse(res, stagedPage({ aCovered: true, bCovered: true, aText: "手机2" }));
    }
    if (allUser.includes("无改善应用")) {
      if (allUser.includes("慢速修复")) {
        return slowSse(req, res, noImprovePage("不对", `<p>无关改动</p><!--${"缓慢生成".repeat(220)}-->`), 120);
      }
      return sse(res, noImprovePage("不对", "<p>无关改动</p>"));
    }
    if (allUser.includes("前置阻塞应用")) return sse(res, setupBlockedPage());
    if (allUser.includes("持续加载应用")) return sse(res, stuckLoadingPage());
    if (allUser.includes("占位脚本应用")) return sse(res, placeholderFixedPage);
    if (allUser.includes("回归失败场景")) return sse(res, regressionPage);
    if (allUser.includes("白屏多轮修复应用")) {
      return sse(res, allUser.includes("【本次修复策略：换一种实现方式】") ? marked("升级已修复") : blankPage);
    }
    if (allUser.includes("失败人工兜底应用")) return sse(res, blankPage);
    const broken = brokenPage(allUser) ?? (allUser.includes("改坏交互") ? deadPage : null);
    return sse(res, broken ?? marked("fixed"));
  }
  if (isModify) {
    if (allUser.includes("直接视觉应用") || allUser.includes("基线满足应用") || allUser.includes("条件辨别应用")) {
      return sse(res, noImprovePage("目标正确", "<p>直接修改完成</p>"));
    }
    if (allUser.includes("溢出断言应用")) return sse(res, overflowPage(true));
    if (allUser.includes("渐进应用")) return sse(res, progressivePage(["A", "B"]));
    if (allUser.includes("升级应用")) return sse(res, upgradePage("不对"));
    if (allUser.includes("草稿应用")) return sse(res, draftPage("v2"));
    if (allUser.includes("无改善应用")) {
      if (allUser.includes("第二轮修复")) return sse(res, noImprovePage("目标正确"));
      return sse(res, noImprovePage("不对", "<p>无关改动</p>"));
    }
    if (allUser.includes("暂停应用")) return sse(res, slowVerifyPage("v2"));
    if (allUser.includes("暂存应用")) {
      if (allUser.includes("定向修复阶段")) return sse(res, stagedPage({ aCovered: true }));
      return sse(res, stagedPage({}));
    }
    if (allUser.includes("回归失败场景")) return sse(res, regressionPage);
    if (allUser.includes("改坏交互")) return sse(res, deadPage);
    if (allUser.includes("失败人工兜底应用")) return sse(res, blankPage);
    return sse(res, marked("modified"));
  }

  // 生成请求：按需求关键词注入场景
  if (firstUser.includes("设计基座应用")) return sse(res, designBasePage);
  if (firstUser.includes("规格缺失重试应用")) {
    const base = marked("v1");
    return sse(res, isRetry
      ? base.replace('<button id="save">save</button>', '<button id="save">save</button><button id="retry-btn">重试</button>')
      : base);
  }
  if (firstUser.includes("直接视觉应用") || firstUser.includes("基线满足应用") || firstUser.includes("条件辨别应用")) {
    return sse(res, noImprovePage("不对"));
  }
  if (firstUser.includes("白屏多轮修复应用")) return sse(res, blankPage);
  if (firstUser.includes("失败人工兜底应用")) return sse(res, marked("v1"));
  if (firstUser.includes("恢复验收应用")) return sse(res, recoverablePage());
  if (firstUser.includes("恢复真问题应用")) return sse(res, recoverableBugPage());
  if (firstUser.includes("溢出断言应用")) return sse(res, overflowPage(false));
  if (firstUser.includes("渐进应用")) return sse(res, progressivePage(["A"]));
  if (firstUser.includes("升级应用")) return sse(res, upgradePage("不对"));
  if (firstUser.includes("草稿应用")) return sse(res, draftPage("v1"));
  if (firstUser.includes("无改善应用")) return sse(res, noImprovePage("不对"));
  if (firstUser.includes("前置阻塞应用")) return sse(res, setupBlockedPage());
  if (firstUser.includes("人工验证应用")) return sse(res, manualVerifyPage);
  if (firstUser.includes("持续加载应用")) return sse(res, stuckLoadingPage());
  if (firstUser.includes("占位脚本应用")) return sse(res, isRetry ? placeholderFixedPage : placeholderBrokenPage);
  if (firstUser.includes("暂停应用")) return sse(res, slowVerifyPage("v1"));
  if (firstUser.includes("裁切转盘应用")) return sse(res, clippedWheelPage);
  if (firstUser.includes("暂存应用")) return sse(res, stagedPage({}));
  if (firstUser.includes("转盘动画应用")) return sse(res, wheelMotionPage);
  if (firstUser.includes("人类文案应用")) return sse(res, humanCopyPage);
  if (firstUser.includes("近似文案应用")) return sse(res, nearCopyPage);
  if (firstUser.includes("多项断言应用")) return sse(res, multiAssertPage);
  if (firstUser.includes("表单标签应用")) return sse(res, formLabelPage);
  if (firstUser.includes("慢速标记应用")) return slowSse(req, res, marked("slow", false));
  if (firstUser.includes("慢速应用")) {
    // 保留旧的无标记慢速场景，用于测试停止生成
    return slowSse(req, res, marked("v1").replace(/<!--STEP:\d+-->\n/g, ""));
  }
  if (firstUser.includes("死链应用")) {
    // 首次生成带站内死链，触发校验；重试（防御路径）返回干净页面
    const deadLinkPage = marked("v1").replace("<button id=\"save\">save</button>", "<button id=\"save\">save</button><a href=\"/product.html\">产品</a>");
    return sse(res, isRetry ? marked("v1") : deadLinkPage);
  }
  if (firstUser.includes("失败修复应用")) return sse(res, isRetry ? marked("fixed2") : marked("v1", true));
  if (firstUser.includes("失败回退应用")) return sse(res, isRetry ? marked("fallback") : marked("v1", true));
  if (firstUser.includes("双失败应用")) return sse(res, marked("v1", true)); // 重试也违规 → 最终失败
  if (firstUser.includes("出错应用")) return sse(res, `<!DOCTYPE html><html><body><h1>broken</h1><script>throw new Error("测试报错")</script></body></html>`);
  if (firstUser.includes("需要补丁应用")) return sse(res, needPatchPage());
  if (firstUser.includes("隐藏视图应用")) return sse(res, hiddenViewPage);
  const broken = brokenPage(firstUser);
  if (broken) return sse(res, broken);
  return sse(res, marked("v1"));
}).listen(PORT, () => console.log(`mock llm on ${PORT}`));
