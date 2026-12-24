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
  await window.appStorage.get("items");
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
const stagedPage = ({ aCovered = false, bCovered = false, aText = "手机" } = {}) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>staged</title>
<style>.box{position:relative;width:200px;height:40px}.t{position:absolute;left:8px;top:8px;z-index:1}.cover{position:absolute;inset:0;background:#fff;z-index:2}</style></head>
<body><h1>v1</h1>
<div class="box"><span class="t" id="a">${aText}</span>${aCovered ? '<div class="cover"></div>' : ""}</div>
<div class="box"><span class="t" id="b">B成功</span>${bCovered ? '<div class="cover"></div>' : ""}</div>
<p id="c">C成功</p>
</body></html>`;

// 人工终止自动验收场景：生成通过；修改候选的旧流程不会通过，验收会等待 6 秒供人工终止
const slowVerifyPage = (label) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>slow-verify</title></head>
<body><h1>${label}</h1><p>${label === "v1" ? "首页正常" : "修改完成"}</p></body></html>`;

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

function sse(res, content) {
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`);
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
    if (allUser.includes("暂停应用")) return sse(res, JSON.stringify(slowVerifyFlows()));
    if (allUser.includes("裁切转盘应用")) return sse(res, JSON.stringify(clippedWheelFlow()));
    if (allUser.includes("暂存应用")) return sse(res, JSON.stringify(stagedFlows()));
    if (allUser.includes("转盘动画应用")) return sse(res, JSON.stringify(wheelMotionFlow()));
    if (allUser.includes("人类文案应用")) return sse(res, JSON.stringify(humanCopyFlow()));
    if (allUser.includes("近似文案应用")) return sse(res, JSON.stringify(nearCopyFlow()));
    if (allUser.includes("多项断言应用")) return sse(res, JSON.stringify(multiAssertFlow()));
    if (allUser.includes("误判应用")) return sse(res, JSON.stringify(badTargetFlow()));
    if (allUser.includes("回归失败场景")) return sse(res, JSON.stringify(regressionFlows()));
    if (allUser.includes("隐藏视图应用")) {
      return sse(res, JSON.stringify({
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
      }));
    }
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
    return sse(res, JSON.stringify(result));
  }

  // 补丁请求：修改补丁（修改流首选）与修复补丁（生成重试）按用户消息结尾区分
  if (system.includes("SEARCH/REPLACE")) {
    if (allUser.includes("裁切转盘应用")) return sse(res, CLIPPED_WHEEL_PATCH);
    if (allUser.includes("暂存应用")) return sse(res, BAD_PATCH);
    if (allUser.includes("多项断言应用")) {
      if (allUser.includes('<p id="out">none</p>')) return sse(res, PATCH_NONE_TO_ALPHA);
      if (allUser.includes('<p id="out">alpha</p>')) return sse(res, PATCH_ALPHA_TO_BOTH);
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
    if (allUser.includes("暂存应用")) {
      if (allUser.includes("手机2")) return sse(res, stagedPage({}));
      return sse(res, stagedPage({ aCovered: true, bCovered: true, aText: "手机2" }));
    }
    if (allUser.includes("回归失败场景")) return sse(res, regressionPage);
    const broken = brokenPage(allUser) ?? (allUser.includes("改坏交互") ? deadPage : null);
    return sse(res, broken ?? marked("fixed"));
  }
  if (isModify) {
    if (allUser.includes("暂停应用")) return sse(res, slowVerifyPage("v2"));
    if (allUser.includes("暂存应用")) {
      if (allUser.includes("定向修复阶段")) return sse(res, stagedPage({ aCovered: true }));
      return sse(res, stagedPage({}));
    }
    if (allUser.includes("回归失败场景")) return sse(res, regressionPage);
    if (allUser.includes("改坏交互")) return sse(res, deadPage);
    return sse(res, marked("modified"));
  }

  // 生成请求：按需求关键词注入场景
  if (firstUser.includes("暂停应用")) return sse(res, slowVerifyPage("v1"));
  if (firstUser.includes("裁切转盘应用")) return sse(res, clippedWheelPage);
  if (firstUser.includes("暂存应用")) return sse(res, stagedPage({}));
  if (firstUser.includes("转盘动画应用")) return sse(res, wheelMotionPage);
  if (firstUser.includes("人类文案应用")) return sse(res, humanCopyPage);
  if (firstUser.includes("近似文案应用")) return sse(res, nearCopyPage);
  if (firstUser.includes("多项断言应用")) return sse(res, multiAssertPage);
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
