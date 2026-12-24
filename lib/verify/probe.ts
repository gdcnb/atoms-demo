// 注入到候选应用里的验收探针：在应用脚本之前执行，保存原生 API，
// 提供 appStorage 测试桥接，并按父页面指令执行操作与断言。
// 只用 ES5 附近语法，避免影响被验证页面本身。

export const VERIFY_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:";

const SCRIPT = `(() => {
  var errors = [];
  var modals = [];
  var parentWin = window.parent;
  var post = function (msg) { try { parentWin.postMessage(msg, "*"); } catch (e) {} };
  var errText = function (v) {
    if (v && typeof v === "object") return String(v.message || v.reason || v.name || v).slice(0, 300);
    return String(v || "未知错误").slice(0, 300);
  };
  var pushError = function (m) { if (m && errors.length < 12) errors.push(String(m).slice(0, 300)); };
  window.addEventListener("error", function (e) {
    if (e && e.message) pushError(e.message);
  }, true);
  window.addEventListener("unhandledrejection", function (e) {
    pushError(errText(e && e.reason));
  });
  var nativeAlert = window.alert;
  window.alert = function (m) { modals.push("alert:" + String(m || "").slice(0, 80)); };
  window.confirm = function (m) { modals.push("confirm:" + String(m || "").slice(0, 80)); return true; };
  window.prompt = function (m) { modals.push("prompt:" + String(m || "").slice(0, 80)); return ""; };

  // 统计在途网络请求（若应用使用 fetch/XHR）；当前单文件应用的“接口”主要是 appStorage 桥接
  var pendingNetwork = 0;
  try {
    if (typeof window.fetch === "function") {
      var nativeFetch = window.fetch;
      window.fetch = function () {
        pendingNetwork++;
        var result;
        try { result = nativeFetch.apply(this, arguments); }
        catch (e) { pendingNetwork--; throw e; }
        return Promise.resolve(result).then(function (res) { pendingNetwork--; return res; }, function (err) { pendingNetwork--; throw err; });
      };
    }
  } catch (e) {}
  try {
    if (window.XMLHttpRequest && window.XMLHttpRequest.prototype && window.XMLHttpRequest.prototype.send) {
      var nativeXhrSend = window.XMLHttpRequest.prototype.send;
      window.XMLHttpRequest.prototype.send = function () {
        var xhr = this;
        var done = false;
        var finish = function () { if (done) return; done = true; pendingNetwork--; };
        pendingNetwork++;
        try { xhr.addEventListener("loadend", finish); } catch (e) {}
        try { return nativeXhrSend.apply(this, arguments); }
        catch (err) { finish(); throw err; }
      };
    }
  } catch (e) {}

  // ---- appStorage：与预览相同的消息协议，由父页面提供内存存储 ----
  var pending = new Map();
  var seq = 0;
  var request = function (type, payload) {
    return new Promise(function (resolve, reject) {
      var id = ++seq;
      var timer = setTimeout(function () {
        if (pending.delete(id)) reject(new Error("数据读写超时"));
      }, 6000);
      pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      post(Object.assign({ type: type, id: id }, payload));
    });
  };
  window.appStorage = {
    get: function (key) { return request("app-storage-get", { key: key }); },
    set: function (key, value) { return request("app-storage-set", { key: key, value: value }); }
  };
  window.addEventListener("message", function (e) {
    if (e.source !== parentWin) return;
    var d = e.data;
    if (!d || typeof d !== "object") return;
    if (d.type === "app-storage-result") {
      var p = pending.get(d.id);
      if (!p) return;
      pending.delete(d.id);
      clearTimeout(p.timer);
      if (d.ok) p.resolve(d.value); else p.reject(new Error(d.error || "保存失败"));
      return;
    }
    if (d.type === "verify-command") {
      Promise.resolve().then(function () { return handle(d.command, d.payload || {}); }).then(function (result) {
        post({ type: "verify-response", id: d.id, ok: true, result: result });
      }, function (err) {
        post({ type: "verify-response", id: d.id, ok: false, error: errText(err) });
      });
    }
  });

  // ---- 可见性与元素查找 ----
  var norm = function (s) { return String(s == null ? "" : s).replace(/\\s+/g, " ").trim(); };
  var isVisible = function (el) {
    if (!el || !(el instanceof Element)) return false;
    var rects = el.getClientRects();
    var sized = false;
    for (var i = 0; i < rects.length; i++) {
      if (rects[i].width > 0 && rects[i].height > 0) { sized = true; break; }
    }
    if (!sized) return false;
    var cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
    if (parseFloat(cs.opacity || "1") === 0) return false;
    return true;
  };
  var attrText = function (el, name) {
    var v = el && el.getAttribute ? el.getAttribute(name) : null;
    return v ? norm(v) : "";
  };
  var accessibleName = function (el) {
    var aria = attrText(el, "aria-label");
    if (aria) return aria;
    var labelledby = attrText(el, "aria-labelledby");
    if (labelledby) {
      var parts = labelledby.split(/\\s+/).map(function (id) {
        var n = document.getElementById(id);
        return n ? norm(n.innerText || n.textContent) : "";
      }).filter(Boolean);
      if (parts.length) return parts.join(" ");
    }
    if (el.labels && el.labels.length) {
      var labelText = Array.prototype.map.call(el.labels, function (l) { return norm(l.innerText || l.textContent); }).filter(Boolean).join(" ");
      if (labelText) return labelText;
    }
    var tag = el.tagName;
    if (tag === "INPUT") {
      var type = (el.getAttribute("type") || "").toLowerCase();
      if (type === "button" || type === "submit" || type === "reset") return norm(el.value || el.getAttribute("aria-label"));
      var ph = attrText(el, "placeholder");
      if (ph) return ph;
      return norm(el.value || "");
    }
    if (tag === "TEXTAREA") return attrText(el, "placeholder") || norm(el.value || "");
    if (tag === "SELECT") return norm(el.innerText || el.textContent);
    if (tag === "OPTION") return norm(el.innerText || el.textContent || el.value);
    return norm(el.innerText || el.textContent || "");
  };
  var ROLE_SELECTORS = {
    button: "button,[role=button],input[type=button],input[type=submit],input[type=reset]",
    link: "a[href],[role=link]",
    textbox: "input:not([type]),input[type=text],input[type=search],input[type=email],input[type=password],input[type=number],input[type=tel],input[type=url],textarea,[contenteditable=true],[role=textbox]",
    checkbox: "input[type=checkbox],[role=checkbox]",
    combobox: "select,[role=combobox]",
    option: "option,[role=option]",
    heading: "h1,h2,h3,h4,h5,h6,[role=heading]",
    listitem: "li,[role=listitem]",
    tab: "[role=tab]",
    radio: "input[type=radio],[role=radio]",
    switch: "input[type=checkbox],[role=switch]"
  };
  var ALL_POOL = "button,a,input,textarea,select,label,[role],li,h1,h2,h3,h4,h5,h6,span,div,p,td,th";
  // label 定位器只能落到可标注的控件：不包含 label 本身、div/span 等容器，避免命中整页 wrapper
  var LABEL_TARGET_SELECTOR = "input:not([type=hidden]),select,textarea,button,[contenteditable=true],[role=button],[role=textbox],[role=searchbox],[role=combobox],[role=checkbox],[role=radio],[role=switch],[role=listbox],[role=option],[role=slider],[role=spinbutton],[role=link]";
  var tagRank = function (el) {
    var tag = el.tagName;
    if (tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "A") return 0;
    if (el.getAttribute("role")) return 1;
    return 2;
  };
  var depthOf = function (el) { var d = 0; var p = el; while (p && p.parentElement) { d++; p = p.parentElement; } return d; };
  var matchesText = function (name, needle) {
    if (!needle) return true;
    var n = name.toLowerCase();
    var q = norm(needle).toLowerCase();
    return n === q || n.indexOf(q) >= 0;
  };
  // 控件的关联标签文本：只取 <label for>/包裹 <label>、aria-label、aria-labelledby，
  // 不用 innerText 猜容器文字（否则祖先 div 会包含所有子孙文字）
  var labelTextOf = function (el) {
    if (!el || !el.getAttribute) return "";
    var parts = [];
    var aria = attrText(el, "aria-label");
    if (aria) parts.push(aria);
    var labelledby = attrText(el, "aria-labelledby");
    if (labelledby) {
      var refs = labelledby.split(/\\s+/).map(function (id) {
        var n = document.getElementById(id);
        return n ? norm(n.innerText || n.textContent) : "";
      }).filter(Boolean);
      if (refs.length) parts.push(refs.join(" "));
    }
    if (el.labels && el.labels.length) {
      for (var i = 0; i < el.labels.length; i++) {
        var lt = norm(el.labels[i].innerText || el.labels[i].textContent || "");
        if (lt) parts.push(lt);
      }
    }
    return parts.join(" ");
  };
  var sortByLabel = function (want) {
    var q = norm(want).toLowerCase();
    return function (a, b) {
      var ta = norm(labelTextOf(a)).toLowerCase(), tb = norm(labelTextOf(b)).toLowerCase();
      var ea = ta === q ? 0 : 1, eb = tb === q ? 0 : 1;
      if (ea !== eb) return ea - eb;
      if (tagRank(a) !== tagRank(b)) return tagRank(a) - tagRank(b);
      if (ta.length !== tb.length) return ta.length - tb.length;
      return depthOf(b) - depthOf(a);
    };
  };
  var findAll = function (target) {
    target = target || {};
    var pool = [];
    if (target.testId) {
      try { pool = Array.prototype.slice.call(document.querySelectorAll('[data-testid="' + String(target.testId).replace(/"/g, '\\\\"') + '"]')); } catch (e) { pool = []; }
    } else if (target.css) {
      try { pool = Array.prototype.slice.call(document.querySelectorAll(target.css)); } catch (e) { pool = []; }
    } else {
      var selector = (target.role && ROLE_SELECTORS[target.role]) || ALL_POOL;
      try { pool = Array.prototype.slice.call(document.querySelectorAll(selector)); } catch (e) { pool = []; }
    }
    if (target.placeholder) {
      pool = pool.filter(function (el) {
        return (el.tagName === "INPUT" || el.tagName === "TEXTAREA") && matchesText(attrText(el, "placeholder"), target.placeholder);
      });
    }
    if (target.label && !target.text) {
      var labelTargets;
      if (target.testId || target.css || target.role || target.placeholder) {
        labelTargets = pool.filter(function (el) { return matchesText(labelTextOf(el), target.label); });
      } else {
        labelTargets = Array.prototype.slice.call(document.querySelectorAll(LABEL_TARGET_SELECTOR)).filter(function (el) {
          return matchesText(labelTextOf(el), target.label);
        });
      }
      labelTargets.sort(sortByLabel(target.label));
      pool = labelTargets;
    }
    if (target.text) {
      var exact = [];
      var partial = [];
      for (var i = 0; i < pool.length; i++) {
        var name = accessibleName(pool[i]);
        if (!name) continue;
        if (name.toLowerCase() === norm(target.text).toLowerCase()) exact.push(pool[i]);
        else if (name.toLowerCase().indexOf(norm(target.text).toLowerCase()) >= 0) partial.push(pool[i]);
      }
      pool = exact.concat(partial).sort(function (a, b) {
        var ea = accessibleName(a).toLowerCase() === norm(target.text).toLowerCase() ? 0 : 1;
        var eb = accessibleName(b).toLowerCase() === norm(target.text).toLowerCase() ? 0 : 1;
        if (ea !== eb) return ea - eb;
        if (tagRank(a) !== tagRank(b)) return tagRank(a) - tagRank(b);
        var la = accessibleName(a).length, lb = accessibleName(b).length;
        if (la !== lb) return la - lb;
        return depthOf(b) - depthOf(a);
      });
    } else if (target.role) {
      pool.sort(function (a, b) { return tagRank(a) - tagRank(b); });
    }
    pool = pool.filter(function (el, i) { return pool.indexOf(el) === i; });
    return pool;
  };
  // nth 要在“可见元素”里取第几个：单页应用常有隐藏视图里的同名按钮，
  // 如果先在全部匹配里取 nth，会选中隐藏视图里的按钮，误报“找不到”
  var findVisible = function (target) {
    var all = findAll(target).filter(isVisible);
    if (target && target.nth !== undefined) return all[target.nth] || null;
    return all[0] || null;
  };
  // 动作类型优先取对应控件（select 优先 SELECT、fill 优先可输入元素）；
  // 找不到对应类型时仍返回普通匹配，由调用方按 verifier 归因而不是误报应用缺陷
  var pickNth = function (list, target) {
    if (!list.length) return null;
    if (target && target.nth !== undefined) return list[target.nth] || null;
    return list[0] || null;
  };
  var findVisibleFor = function (target, kind) {
    var all = findAll(target).filter(isVisible);
    if (kind === "select") {
      var selects = all.filter(function (el) { return el.tagName === "SELECT"; });
      if (selects.length) return pickNth(selects, target);
    } else if (kind === "fill") {
      var fields = all.filter(function (el) { return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable; });
      if (fields.length) return pickNth(fields, target);
    }
    return pickNth(all, target);
  };
  // 定位失败时给出匹配证据：同名按钮在隐藏视图里也会被 findAll 找到，方便分辨“应用没有”还是“定位选错”
  var matchStats = function (target) {
    var all = findAll(target);
    var visible = all.filter(isVisible);
    var parts = ["匹配 " + all.length + " 个", "可见 " + visible.length + " 个"];
    if (target && target.nth !== undefined) parts.push("nth=" + target.nth + "（在可见元素中取第 " + (target.nth + 1) + " 个）");
    return parts.join("，");
  };
  var CONTROL_SELECTOR = "button,a[href],input,textarea,select,[role=button],[role=link],[role=tab],[role=checkbox],[role=switch],[role=combobox],[role=textbox]";
  var controlNames = function () {
    var els = document.querySelectorAll(CONTROL_SELECTOR);
    var out = [];
    for (var i = 0; i < els.length && out.length < 12; i++) {
      if (!isVisible(els[i])) continue;
      var name = accessibleName(els[i]);
      if (name) out.push(els[i].tagName.toLowerCase() + ":" + name.slice(0, 30));
    }
    return out;
  };
  var targetLabel = function (target) {
    target = target || {};
    return target.text || target.label || target.placeholder || target.testId || target.css || target.role || "元素";
  };
  var ROLE_NAMES = { button: "按钮", link: "链接", textbox: "输入框", checkbox: "复选框", combobox: "下拉框", option: "选项", heading: "标题", listitem: "列表项", tab: "标签页", radio: "单选框", switch: "开关" };
  var shortenText = function (s, max) {
    var v = norm(s);
    return v.length > max ? v.slice(0, max) + "…" : v;
  };
  // 从 DOM 推导给用户看的自然名称（按钮/弹窗/输入框等），不暴露 #id/.class
  var humanElementName = function (el) {
    if (!el || !el.tagName) return "";
    var tag = el.tagName;
    if (tag === "BODY" || tag === "HTML") return "";
    var role = (el.getAttribute("role") || "").toLowerCase();
    var rawClass = typeof el.className === "string" ? el.className : (el.getAttribute("class") || "");
    var clsId = (rawClass + " " + (el.id || "")).toLowerCase();
    var aria = attrText(el, "aria-label") || attrText(el, "title");
    if (/(^|\\s)(mask|modal|dialog|overlay|popup|drawer|toast)(\\s|$)/.test(clsId.replace(/[-_]/g, " ")) || role === "dialog" || role === "alertdialog") {
      if (aria && aria.length <= 24) return "「" + aria + "」弹窗";
      var heading = el.querySelector("h1,h2,h3,h4,h5,h6,[role=heading],.title,.modal-title");
      var htext = heading ? norm(heading.innerText || heading.textContent || "") : "";
      if (htext && htext.length <= 24) return "「" + htext + "」弹窗";
      return "弹窗";
    }
    if (tag === "BUTTON" || role === "button") {
      var bt = norm(el.innerText || el.textContent || el.value || aria);
      return bt ? "「" + shortenText(bt, 18) + "」按钮" : "按钮";
    }
    if (tag === "A" || role === "link") {
      var at = norm(el.innerText || el.textContent || aria);
      return at ? "「" + shortenText(at, 18) + "」链接" : "链接";
    }
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      var lab = aria || attrText(el, "placeholder") || (el.labels && el.labels[0] ? norm(el.labels[0].innerText || el.labels[0].textContent || "") : "");
      if (tag === "SELECT") return lab ? "「" + shortenText(lab, 18) + "」下拉框" : "下拉框";
      if (tag === "TEXTAREA") return lab ? "「" + shortenText(lab, 18) + "」输入框" : "多行输入框";
      return lab ? "「" + shortenText(lab, 18) + "」输入框" : "输入框";
    }
    if (tag === "CANVAS") return "画布";
    if (tag === "IMG") return aria ? "「" + shortenText(aria, 18) + "」图片" : "图片";
    if (aria && aria.length <= 24) return "「" + aria + "」";
    var txt = norm(el.innerText || el.textContent || "");
    if (txt && txt.length <= 20) return "「" + txt + "」";
    return "";
  };
  var targetHumanName = function (target) {
    target = target || {};
    var els = [];
    try { els = findAll(target); } catch (e) { els = []; }
    var visible = [];
    for (var i = 0; i < els.length; i++) if (isVisible(els[i])) visible.push(els[i]);
    var pick = visible[0] || els[0] || null;
    if (pick) {
      var derived = humanElementName(pick);
      if (derived) return derived;
    }
    if (target.text) return "「" + shortenText(target.text, 18) + "」";
    if (target.label) return "「" + shortenText(target.label, 18) + "」";
    if (target.placeholder) return "「" + shortenText(target.placeholder, 18) + "」输入框";
    if (target.role) return ROLE_NAMES[target.role] || "页面元素";
    return "";
  };
  var humanStepLabel = function (step, humanName) {
    if (step.desc) return step.desc;
    var t = humanName || "";
    if (step.act === "fill") return (t ? "在" + t : "") + "输入「" + step.value + "」";
    if (step.act === "click") return "点击" + (t || "页面上的元素");
    if (step.act === "press") return "按 " + step.key;
    if (step.act === "select") return (t ? "在" + t : "") + "选择「" + step.value + "」";
    if (step.act === "expectVisible") return "看到" + (t || "预期的页面内容");
    if (step.act === "expectHidden") return (t || "预期内容") + "不再显示";
    if (step.act === "expectText") return "看到文字「" + step.contains + "」";
    if (step.act === "expectCount") return (t || "页面内容") + "符合预期数量";
    if (step.act === "expectValue") return "输入框保留期望的内容「" + shortenText(step.contains, 18) + "」";
    if (step.act === "expectNonEmpty") return (t || "该区域") + "里有实际文字内容";
    if (step.act === "expectNoOverflow") return (t || "该元素") + "里的文字不超出边框";
    if (step.act === "reload") return "刷新页面";
    return "验收步骤";
  };
  var normKey = function (s) {
    return norm(s).toLowerCase().replace(/[\\s"'“”‘’·,，。.!！?？:：;；、（）()\\[\\]【】「」『』\\-_/\\\\]/g, "");
  };
  var lcsLen = function (a, b) {
    if (!a.length || !b.length) return 0;
    var dp = [];
    for (var i = 0; i <= b.length; i++) dp[i] = 0;
    for (var x = 1; x <= a.length; x++) {
      var prev = 0;
      for (var y = 1; y <= b.length; y++) {
        var tmp = dp[y];
        dp[y] = a.charCodeAt(x - 1) === b.charCodeAt(y - 1) ? prev + 1 : Math.max(dp[y], dp[y - 1]);
        prev = tmp;
      }
    }
    return dp[b.length];
  };
  var textSimilarity = function (q, key) {
    if (!q || !key) return 0;
    if (key === q) return 1;
    if (key.indexOf(q) >= 0) return 0.92;
    if (q.length >= 3 && key.length <= q.length + 8) {
      var l = lcsLen(q, key);
      if (l >= Math.min(3, q.length)) return (2 * l) / (q.length + key.length);
    }
    return 0;
  };
  // 定位失败时找一个“页面上明明存在”的相近可见控件/文案，仅用于人工复核高亮，不参与断言判定
  var findSimilarControl = function (target, name) {
    var q = normKey(name);
    if (!q) return null;
    var els = document.querySelectorAll(CONTROL_SELECTOR);
    var best = null;
    var bestScore = 0;
    for (var i = 0; i < els.length; i++) {
      if (!isVisible(els[i])) continue;
      var text = accessibleName(els[i]);
      var key = normKey(text);
      if (!key || key.length > Math.max(40, q.length + 12)) continue;
      var score = textSimilarity(q, key);
      if (score > bestScore || (score === bestScore && score > 0 && best && text.length < best.text.length)) {
        best = { el: els[i], text: norm(text), control: true };
        bestScore = score;
      }
    }
    return bestScore >= 0.62 ? best : null;
  };
  var findSimilarText = function (want) {
    var q = normKey(want);
    if (!q || q.length < 2) return null;
    var els = document.querySelectorAll("p,li,div,span,button,a,label,h1,h2,h3,h4,h5,h6,td,th,strong,em,small");
    var best = null;
    var bestScore = 0;
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!isVisible(el)) continue;
      var raw = norm(el.innerText || el.textContent || "");
      if (!raw || raw.length > Math.max(60, q.length * 4 + 8)) continue;
      var key = normKey(raw);
      var score = textSimilarity(q, key);
      if (score > bestScore || (score === bestScore && score > 0 && best && raw.length < best.text.length)) {
        best = { el: el, text: raw, control: false };
        bestScore = score;
      }
    }
    return bestScore >= 0.62 ? best : null;
  };
  // 目标找不到但页面上明明有同名可见控件/文字：优先怀疑定位约束或验收器问题，不直接判应用坏。
  // 操作类步骤只认同名可见控件；纯文字断言才看页面可见文字，避免页面残留文案掩盖“按钮真没实现”
  var suspectTarget = function (target, name, controlOnly) {
    if (!target || (!target.text && !target.placeholder && !target.label)) return false;
    if (findSimilarControl(target, name)) return true;
    if (controlOnly) return false;
    var q = norm(name).toLowerCase();
    return !!q && visibleText().toLowerCase().indexOf(q) >= 0;
  };
  var similarSpec = function (target, name, controlOnly, humanName, readyNote) {
    var hit = findSimilarControl(target, name) || (controlOnly ? null : findSimilarText(name));
    if (hit) {
      return [{ el: hit.el, kind: "similar", ...(hit.control ? {} : { text: hit.text }), label: "页面相近" + (hit.control ? "控件" : "文案") + "「" + hit.text.slice(0, 24) + "」" }];
    }
    return [{ kind: "page", label: (readyNote ? readyNote + "；" : "") + "未显示" + (humanName || "页面上的预期内容") }];
  };
  var visibleText = function () {
    var body = document.body;
    if (!body) return "";
    // body 自身被隐藏时 innerText 会退回 textContent，必须先用布局判断它是否真的渲染了
    if (!isVisible(body)) return "";
    return norm(body.innerText || "");
  };
  var hasVisibleContent = function () {
    if (!document.body) return false;
    if (visibleText().length > 0) return true;
    var els = document.querySelectorAll("canvas,svg,input,textarea,select,button,img,video,audio");
    for (var i = 0; i < els.length; i++) if (isVisible(els[i])) return true;
    return false;
  };
  // 实际绘制可见性：元素有布局尺寸还不够，还要检查文字/元素采样点没有被 clip-path/overflow 裁掉、
  // 也没有被兄弟元素盖住；elementFromPoint 命中自身/后代/祖先都算可见（兼容 pointer-events:none 标签）
  var pointSeesElement = function (el, x, y) {
    var top = document.elementFromPoint(x, y);
    if (!top) return false;
    return top === el || el.contains(top) || top.contains(el);
  };
  var samplePointsFor = function (el) {
    var points = [];
    try {
      var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
      var node;
      while ((node = walker.nextNode())) {
        var raw = node.nodeValue || "";
        if (!raw.trim()) continue;
        var range = document.createRange();
        range.selectNodeContents(node);
        var rects = range.getClientRects();
        for (var ri = 0; ri < rects.length; ri++) {
          var rr = rects[ri];
          if (rr.width > 0 && rr.height > 0) points.push([rr.left + rr.width / 2, rr.top + rr.height / 2]);
        }
      }
    } catch (e) {}
    if (!points.length) {
      var r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        points.push([r.left + r.width / 2, r.top + r.height / 2]);
        points.push([r.left + r.width * 0.25, r.top + r.height * 0.5]);
        points.push([r.left + r.width * 0.75, r.top + r.height * 0.5]);
      }
    }
    return points;
  };
  var paintCheck = function (el) {
    if (!el || !isVisible(el)) return { ok: false, occluder: null };
    var points = samplePointsFor(el);
    var vw = window.innerWidth || 1280;
    var vh = window.innerHeight || 800;
    var checked = 0;
    for (var i = 0; i < points.length; i++) {
      var x = points[i][0], y = points[i][1];
      // 视口外的点没法用 elementFromPoint 判断，先不据此判失败（保留可滚动元素语义）
      if (x < 0 || y < 0 || x >= vw || y >= vh) continue;
      checked++;
      if (!pointSeesElement(el, x, y)) {
        var top = document.elementFromPoint(x, y);
        return { ok: false, occluder: top && top !== el ? top : null };
      }
    }
    return { ok: true, occluder: null, checked: checked };
  };
  var styleSummary = function (el) {
    if (!el) return "";
    try {
      var cs = window.getComputedStyle(el);
      var parts = [];
      if (cs.clipPath && cs.clipPath !== "none") parts.push("clip-path=" + shortenText(cs.clipPath, 90));
      if (cs.overflow && cs.overflow !== "visible") parts.push("overflow=" + cs.overflow);
      if (cs.transform && cs.transform !== "none") parts.push("transform=" + shortenText(cs.transform, 80));
      if (cs.position && cs.position !== "static") parts.push("position=" + cs.position);
      if (cs.zIndex && cs.zIndex !== "auto") parts.push("z-index=" + cs.zIndex);
      if (cs.opacity && cs.opacity !== "1") parts.push("opacity=" + cs.opacity);
      return parts.join("; ");
    } catch (e) { return ""; }
  };
  var compactDiagnostics = function (el, occluder, note) {
    var out = [];
    try {
      if (note) out.push(note);
      if (el && el.getBoundingClientRect) {
        var r = el.getBoundingClientRect();
        var name = humanElementName(el) || el.tagName.toLowerCase();
        var own = styleSummary(el);
        out.push("目标 " + name + " 位置 " + Math.round(r.left) + "," + Math.round(r.top) + " 尺寸 " + Math.round(r.width) + "x" + Math.round(r.height) + (own ? "；样式 " + own : ""));
        var parent = el.parentElement;
        for (var depth = 0; parent && depth < 3; depth++, parent = parent.parentElement) {
          var ps = styleSummary(parent);
          if (ps && /clip-path|overflow|transform|position|z-index/.test(ps)) {
            var pname = humanElementName(parent) || parent.tagName.toLowerCase();
            out.push("祖先 " + pname + " 样式 " + ps);
          }
        }
      }
      if (occluder && occluder !== el && occluder.getBoundingClientRect) {
        var orect = occluder.getBoundingClientRect();
        var oname = humanElementName(occluder) || occluder.tagName.toLowerCase();
        var os = styleSummary(occluder);
        out.push("遮挡元素 " + oname + " 位置 " + Math.round(orect.left) + "," + Math.round(orect.top) + " 尺寸 " + Math.round(orect.width) + "x" + Math.round(orect.height) + (os ? "；样式 " + os : ""));
      }
    } catch (e) {}
    return out.slice(0, 5);
  };
  var findTextHolders = function (scope, want) {
    if (!scope) return [];
    var candidates = [];
    if (scope.nodeType === 1) candidates.push(scope);
    if (scope.querySelectorAll) {
      var list = scope.querySelectorAll("p,span,div,li,td,th,button,a,label,h1,h2,h3,h4,h5,h6,strong,em,small");
      for (var i = 0; i < list.length; i++) candidates.push(list[i]);
    }
    var found = [];
    var wantLen = want.length;
    for (var j = 0; j < candidates.length; j++) {
      var el = candidates[j];
      if (!isVisible(el)) continue;
      var text = norm(el.innerText || el.textContent || "");
      if (text.indexOf(want) < 0) continue;
      if (text.length > Math.max(40, wantLen + 60)) continue;
      found.push({ el: el, len: text.length });
    }
    found.sort(function (a, b) { return a.len - b.len; });
    return found;
  };
  // 同一段文字可能同时出现在弹窗和背后的列表里：只要任意一个承载元素真正绘制可见就算通过；
  // 全部被遮挡/裁切时给出最接近的承载元素和遮挡者，判定为 layout 失败
  var inspectPaintedText = function (scope, want) {
    var holders = findTextHolders(scope, want);
    if (!holders.length) return { ok: true };
    var firstFail = null;
    for (var i = 0; i < holders.length; i++) {
      var paint = paintCheck(holders[i].el);
      if (paint.ok) return { ok: true };
      if (!firstFail) firstFail = { el: holders[i].el, occluder: paint.occluder };
    }
    return { ok: false, el: firstFail.el, occluder: firstFail.occluder };
  };

  // 文案高亮尽量框住文字本身（不是整行容器）；跨节点/匹配不到时回退到元素矩形
  var tightTextRect = function (el, text) {
    try {
      var target = norm(text);
      if (!target || !el) return null;
      var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
      var node;
      while ((node = walker.nextNode())) {
        var raw = node.nodeValue || "";
        var at = raw.indexOf(target);
        if (at < 0) continue;
        var range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + target.length);
        var rect = range.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) return rect;
      }
    } catch (e) {}
    return null;
  };
  // 失败瞬间的静态页面快照：保留已渲染 DOM/CSS/表单值，剔除脚本与事件，供界面红框定位
  var captureSnapshot = function (specs) {
    try {
      var clone = document.documentElement.cloneNode(true);
      var liveFields = document.querySelectorAll("input,textarea,select,option,details");
      var clonedFields = clone.querySelectorAll("input,textarea,select,option,details");
      for (var fi = 0; fi < liveFields.length && fi < clonedFields.length; fi++) {
        var live = liveFields[fi];
        var copy = clonedFields[fi];
        var tag = live.tagName;
        if (tag === "INPUT") {
          var type = (live.getAttribute("type") || "").toLowerCase();
          if (type === "checkbox" || type === "radio") {
            if (live.checked) copy.setAttribute("checked", ""); else copy.removeAttribute("checked");
          } else {
            copy.setAttribute("value", live.value == null ? "" : String(live.value));
          }
        } else if (tag === "TEXTAREA") {
          copy.textContent = live.value == null ? "" : String(live.value);
        } else if (tag === "OPTION") {
          if (live.selected) copy.setAttribute("selected", ""); else copy.removeAttribute("selected");
        } else if (tag === "DETAILS") {
          if (live.open) copy.setAttribute("open", ""); else copy.removeAttribute("open");
        }
      }
      var dropSelectors = "script,iframe,object,embed,noscript,link,[data-atoms-probe],[data-atoms-settle]";
      var drops = clone.querySelectorAll(dropSelectors);
      for (var di = 0; di < drops.length; di++) {
        if (drops[di].parentNode) drops[di].parentNode.removeChild(drops[di]);
      }
      var metas = clone.querySelectorAll("meta");
      for (var mi = 0; mi < metas.length; mi++) {
        var he = (metas[mi].getAttribute("http-equiv") || "").toLowerCase();
        if (he === "refresh" || he === "content-security-policy") {
          if (metas[mi].parentNode) metas[mi].parentNode.removeChild(metas[mi]);
        }
      }
      var all = [clone].concat(Array.prototype.slice.call(clone.querySelectorAll("*")));
      for (var ai = 0; ai < all.length; ai++) {
        var el = all[ai];
        var attrs = el.attributes;
        if (!attrs) continue;
        for (var bi = attrs.length - 1; bi >= 0; bi--) {
          var attr = attrs[bi];
          var an = attr.name.toLowerCase();
          if (an.indexOf("on") === 0 || an === "srcdoc") { el.removeAttribute(attr.name); continue; }
          if ((an === "href" || an === "src" || an === "action" || an === "xlink:href") && /^\\s*javascript:/i.test(attr.value || "")) {
            el.setAttribute(attr.name, "#");
          }
        }
      }
      var html = "<!DOCTYPE html>" + clone.outerHTML;
      if (html.length > 80000) return null;
      var sx = Math.round(window.scrollX || window.pageXOffset || 0);
      var sy = Math.round(window.scrollY || window.pageYOffset || 0);
      var vw = Math.max(320, Math.round(window.innerWidth || 1280));
      var vh = Math.max(200, Math.round(window.innerHeight || 800));
      var pageRect = { x: Math.max(0, sx), y: Math.max(0, sy), width: vw, height: vh };
      var highlights = [];
      for (var si = 0; si < specs.length && highlights.length < 8; si++) {
        var spec = specs[si] || {};
        var kind = spec.kind || "target";
        var isPage = kind === "page";
        var rect = null;
        if (!isPage && spec.el && spec.el.getBoundingClientRect && isVisible(spec.el)) {
          var r = (spec.text ? tightTextRect(spec.el, spec.text) : null) || spec.el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            rect = {
              x: Math.max(0, Math.round(r.left + sx - 4)),
              y: Math.max(0, Math.round(r.top + sy - 4)),
              width: Math.max(4, Math.round(r.width + 8)),
              height: Math.max(4, Math.round(r.height + 8)),
            };
          }
        }
        if (!rect) { rect = { x: pageRect.x, y: pageRect.y, width: pageRect.width, height: pageRect.height }; isPage = true; }
        highlights.push({
          x: Math.min(rect.x, 200000), y: Math.min(rect.y, 200000),
          width: Math.min(rect.width, 20000), height: Math.min(rect.height, 20000),
          kind: isPage ? "page" : kind,
          ...(spec.label ? { label: String(spec.label).slice(0, 80) } : {}),
          ...(spec.step ? { step: spec.step } : {}),
        });
      }
      if (!highlights.length) highlights.push({ x: pageRect.x, y: pageRect.y, width: pageRect.width, height: pageRect.height, kind: "page" });
      return {
        html: html,
        width: vw,
        height: vh,
        ...(sx ? { scrollX: sx } : {}),
        ...(sy ? { scrollY: sy } : {}),
        highlights: highlights,
      };
    } catch (e) {
      return null;
    }
  };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var poll = function (check, timeoutMs) {
    return new Promise(function (resolve) {
      var start = Date.now();
      var tick = function () {
        var r = check();
        if (r.ok || Date.now() - start >= timeoutMs) { resolve(r); return; }
        setTimeout(tick, 60);
      };
      tick();
    });
  };

  var LOADING_TEXT_RE = /^(正在加载|加载中|载入中|请稍候|请稍等|处理中|转动中|抽奖中|loading中|loading[.…]+$)/i;
  var hasFiniteRunningAnimation = function () {
    try {
      if (!document.getAnimations) return false;
      var anims = document.getAnimations();
      for (var i = 0; i < anims.length; i++) {
        var a = anims[i];
        if (!a || a.playState !== "running") continue;
        var timing = null;
        try { timing = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null; } catch (e) {}
        if (!timing || timing.iterations !== Infinity) return true;
      }
    } catch (e) {}
    return false;
  };
  var loadingIndicator = function () {
    try {
      var marked = document.querySelectorAll("[aria-busy='true'],[role='progressbar'],[data-loading='true'],[data-state='loading'],.loading,.spinner,.skeleton");
      for (var i = 0; i < marked.length; i++) {
        if (!isVisible(marked[i])) continue;
        var txt = norm(marked[i].innerText || marked[i].textContent || "");
        return txt ? shortenText(txt, 16) : "加载指示";
      }
      var els = document.querySelectorAll("button,span,div,p,small,strong,em,li,td,th,label,h1,h2,h3,h4,h5,h6");
      for (var j = 0; j < els.length && j < 350; j++) {
        var el = els[j];
        if (!isVisible(el)) continue;
        var direct = "";
        for (var k = 0; k < el.childNodes.length; k++) {
          var node = el.childNodes[k];
          if (node.nodeType === 3) direct += node.nodeValue || "";
        }
        var t = norm(direct);
        if (!t || t.length > 24) continue;
        if (LOADING_TEXT_RE.test(t)) return t;
      }
    } catch (e) {}
    return "";
  };
  var busyReason = function () {
    if (pending.size > 0) return "正在等待数据返回";
    if (pendingNetwork > 0) return "正在等待接口返回";
    if (hasFiniteRunningAnimation()) return "页面动画尚未结束";
    var load = loadingIndicator();
    if (load) return "页面仍显示「" + load + "」";
    return "";
  };
  // 观察真实就绪状态：在途数据/接口请求、有限动画、加载指示都结束才继续；最多等 6.5 秒，超时记录原因
  var waitForReady = async function (maxMs) {
    var deadline = Date.now() + (maxMs || 6500);
    while (true) {
      var reason = busyReason();
      if (!reason) {
        await sleep(70);
        reason = busyReason();
        if (!reason) return { ok: true };
      }
      if (Date.now() >= deadline) return { ok: false, reason: reason };
      await sleep(70);
    }
  };

  var snapshot = function () {
    var bodyText = visibleText();
    return {
      title: norm(document.title),
      visible: hasVisibleContent(),
      textLength: bodyText.length,
      textSample: bodyText.slice(0, 400),
      controls: controlNames(),
      errors: errors.slice(-5),
      modals: modals.slice(-3),
      loading: loadingIndicator()
    };
  };

  var setValue = function (el, value) {
    var tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") {
      var proto = tag === "INPUT" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      var desc = Object.getOwnPropertyDescriptor(proto, "value");
      if (desc && desc.set) desc.set.call(el, value); else el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }
    if (el.isContentEditable) {
      el.focus();
      el.textContent = value;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
      return;
    }
    throw new Error("这个元素不能输入文字");
  };

  var clickElement = function (el) {
    el.scrollIntoView({ block: "center", inline: "center" });
    if (!isVisible(el)) throw new Error("元素不可见");
    if (el.disabled || el.getAttribute("aria-disabled") === "true") throw new Error("元素被禁用");
    var rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) throw new Error("元素没有可点击区域");
    var x = rect.left + rect.width / 2;
    var y = rect.top + rect.height / 2;
    var top = document.elementFromPoint(x, y);
    if (top && !(top === el || el.contains(top) || top.contains(el))) {
      var cls = typeof top.className === "string" && top.className.trim()
        ? "." + top.className.trim().split(/\s+/).slice(0, 2).join(".")
        : "";
      var coverText = norm(top.innerText || top.textContent || "").slice(0, 20);
      var cover = top.tagName.toLowerCase() + (top.id ? "#" + top.id : "") + cls + (coverText ? "「" + coverText + "」" : "");
      var blocked = new Error("元素被「" + cover + "」遮挡，无法点击");
      blocked.code = "overlay";
      blocked.targetEl = el;
      blocked.overlayEl = top;
      throw blocked;
    }
    var opts = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y };
    if (window.PointerEvent) el.dispatchEvent(new PointerEvent("pointerdown", opts));
    el.dispatchEvent(new MouseEvent("mousedown", opts));
    if (window.PointerEvent) el.dispatchEvent(new PointerEvent("pointerup", opts));
    el.dispatchEvent(new MouseEvent("mouseup", opts));
    el.click();
  };

  var runSteps = async function (steps) {
    var overall = Date.now();
    var failures = [];
    var visualSpecs = [];
    var readyNote = "";
    var assertionsTotal = 0;
    for (var ai = 0; ai < steps.length; ai++) {
      var aact = steps[ai] && steps[ai].act;
      if (aact === "expectVisible" || aact === "expectHidden" || aact === "expectText" || aact === "expectCount" || aact === "expectValue" || aact === "expectNonEmpty" || aact === "expectNoOverflow") assertionsTotal++;
    }
    var assertionsPassed = 0;
    // 断言不改变页面状态：继续执行后面的断言，把同一流程里所有未通过项一次报全，
    // 避免“修完第一条才暴露第二条”导致一轮修复永远修不完
    var pushFailure = function (stepIndex, message, code, actual, specs, label, diagnostics) {
      if (failures.length >= 8) return;
      var note = readyNote ? (actual ? "；" + readyNote : readyNote) : "";
      failures.push({
        stepIndex: stepIndex,
        message: message,
        code: code || "assertion",
        actual: (actual || "") + note,
        label: label || "",
        diagnostics: diagnostics && diagnostics.length ? diagnostics : undefined,
      });
      var chosen = specs && specs.length ? specs : [{ kind: "page", label: message }];
      for (var si = 0; si < chosen.length && visualSpecs.length < 8; si++) {
        visualSpecs.push(Object.assign({ step: stepIndex + 1 }, chosen[si]));
      }
    };
    var failureResult = function (extraErrors) {
      if (!failures.length) return null;
      var first = failures[0];
      var out = { ok: false, stepIndex: first.stepIndex, message: first.message, code: first.code, assertionsTotal: assertionsTotal, assertionsPassed: assertionsPassed };
      if (first.label) out.label = first.label;
      if (first.actual) out.actual = first.actual;
      if (first.diagnostics) out.diagnostics = first.diagnostics;
      if (failures.length > 1) {
        out.failures = failures.map(function (f) {
          return { stepIndex: f.stepIndex, message: f.message, code: f.code, actual: f.actual || undefined, label: f.label || undefined, diagnostics: f.diagnostics };
        });
      }
      if (extraErrors) out.errors = extraErrors;
      if (visualSpecs.length) {
        var visual = captureSnapshot(visualSpecs);
        if (visual) out.visual = visual;
      }
      return out;
    };
    var stopWith = function (stepIndex, message, code, actual, errs, specs, label, diagnostics) {
      pushFailure(stepIndex, message, code, actual, specs, label, diagnostics);
      return failureResult(errs);
    };
    var refreshReady = async function () {
      var ready = await waitForReady(6500);
      readyNote = ready.ok ? "" : ("等待页面加载或动画结束超时（" + ready.reason + "）");
    };
    await refreshReady();
    for (var i = 0; i < steps.length; i++) {
      await refreshReady();
      var step = steps[i] || {};
      var act = step.act;
      var target = step.target || {};
      var rawName = targetLabel(target);
      var humanName = targetHumanName(target);
      var stepLabel = humanStepLabel(step, humanName);
      var stepFailuresBefore = failures.length;
      var isAssertionStep = act === "expectVisible" || act === "expectHidden" || act === "expectText" || act === "expectCount" || act === "expectValue" || act === "expectNonEmpty" || act === "expectNoOverflow";
      try {
        if (errors.length) {
          return stopWith(i, "操作前页面已出现报错", "app-error", "", errors.slice(-3), [{ kind: "page", label: "页面已出现脚本报错" }], stepLabel);
        }
        if (act === "fill") {
          var el = await poll(function () { var e = findVisibleFor(target, "fill"); return { ok: !!e, el: e }; }, 3500);
          if (!el.ok) {
            var missFill = suspectTarget(target, rawName, true);
            return stopWith(i, "找不到可输入的元素" + (humanName || ""), missFill ? "verifier" : "target", matchStats(target) + "；页面上的控件：" + controlNames().join("、") + (missFill ? "（存在同名可见控件，疑似验收器定位误判）" : ""), null, similarSpec(target, rawName, true, humanName, readyNote), stepLabel);
          }
          if (!(el.el.tagName === "INPUT" || el.el.tagName === "TEXTAREA" || el.el.isContentEditable)) {
            return stopWith(i, (humanName || "该元素") + "不能输入文字", "verifier",
              "定位到的是" + (humanName || "非输入控件") + "；" + matchStats(target) + "；页面上的控件：" + controlNames().join("、") + "（疑似验收器定位误判）",
              null, [{ el: el.el, kind: "target", label: "定位到的不是输入框" }], stepLabel);
          }
          el.el.scrollIntoView({ block: "center" });
          el.el.focus();
          setValue(el.el, String(step.value == null ? "" : step.value));
          await refreshReady();
        } else if (act === "click") {
          var hit = await poll(function () { var e = findVisible(target); return { ok: !!e, el: e }; }, 3500);
          if (!hit.ok) {
            var missClick = suspectTarget(target, rawName, true);
            return stopWith(i, "找不到可点击的元素" + (humanName || "按钮"), missClick ? "verifier" : "target", matchStats(target) + "；页面上的控件：" + controlNames().join("、") + (missClick ? "（存在同名可见控件，疑似验收器定位误判）" : ""), null, similarSpec(target, rawName, true, humanName, readyNote), stepLabel);
          }
          clickElement(hit.el);
          await refreshReady();
        } else if (act === "press") {
          var pEl = target && Object.keys(target).length ? findVisible(target) : (document.activeElement || document.body);
          if (!pEl) {
            var missPress = suspectTarget(target, rawName, true);
            return stopWith(i, "找不到按键盘的元素" + (humanName || ""), missPress ? "verifier" : "target", matchStats(target), null, similarSpec(target, rawName, true, humanName, readyNote), stepLabel);
          }
          pEl.focus();
          var key = String(step.key || "Enter");
          var down = new KeyboardEvent("keydown", { key: key, bubbles: true, cancelable: true });
          pEl.dispatchEvent(down);
          if (key === "Enter" && !down.defaultPrevented && pEl.form && pEl.form.requestSubmit) pEl.form.requestSubmit();
          pEl.dispatchEvent(new KeyboardEvent("keyup", { key: key, bubbles: true }));
          await refreshReady();
        } else if (act === "select") {
          var sEl = await poll(function () { var e = findVisibleFor(target, "select"); return { ok: !!e, el: e }; }, 3500);
          if (!sEl.ok) {
            var missSelect = suspectTarget(target, rawName, true);
            return stopWith(i, "找不到下拉框" + (humanName || ""), missSelect ? "verifier" : "target", matchStats(target), null, similarSpec(target, rawName, true, humanName, readyNote), stepLabel);
          }
          var sel = sEl.el;
          if (sel.tagName !== "SELECT") {
            return stopWith(i, (humanName || "该元素") + "不是下拉框", "verifier",
              "定位到的是" + (humanName || "非下拉控件") + "；" + matchStats(target) + "；页面上的控件：" + controlNames().join("、") + "（疑似验收器定位误判）",
              null, [{ el: sel, kind: "target", label: "不是下拉框" }], stepLabel);
          }
          var wantSelect = String(step.value == null ? "" : step.value);
          var matchedOption = null;
          for (var oi = 0; oi < sel.options.length; oi++) {
            var opt = sel.options[oi];
            if (opt.value === wantSelect || norm(opt.textContent || opt.innerText || "") === norm(wantSelect)) { matchedOption = opt; break; }
          }
          if (matchedOption) sel.selectedIndex = matchedOption.index;
          else sel.value = wantSelect;
          sel.dispatchEvent(new Event("input", { bubbles: true }));
          sel.dispatchEvent(new Event("change", { bubbles: true }));
          await refreshReady();
        } else if (act === "expectVisible") {
          var vis = await poll(function () {
            var e = findVisible(target);
            if (!e) return { ok: false, present: false };
            var paint = paintCheck(e);
            return { ok: paint.ok, present: true, el: e, occluder: paint.occluder };
          }, 6000);
          if (!vis.ok) {
            if (vis.present) {
              var coverName = vis.occluder && !vis.el.contains(vis.occluder) && !vis.occluder.contains(vis.el)
                ? (humanElementName(vis.occluder) || "")
                : "";
              var layoutSpecs = [{ el: vis.el, kind: "target", label: "未真正显示的位置" }];
              if (vis.occluder && vis.occluder !== vis.el && !vis.el.contains(vis.occluder)) {
                layoutSpecs.push({ el: vis.occluder, kind: "overlay", label: "覆盖或裁切它的内容" });
              }
              pushFailure(
                i,
                (humanName || "目标内容") + "已经渲染，但被其他内容遮挡或裁切，页面上看不到",
                "layout",
                matchStats(target) + "；元素位置已渲染，但被其他内容遮挡或裁切" + (coverName ? "（上方被" + coverName + "覆盖）" : ""),
                layoutSpecs,
                stepLabel,
                compactDiagnostics(vis.el, vis.occluder, "目标已渲染但绘制不可见")
              );
            } else {
              var missVis = suspectTarget(target, rawName);
              pushFailure(i, "没有看到" + (humanName || "预期的页面内容"), missVis ? "verifier" : "target", matchStats(target) + "；页面文字：" + visibleText().slice(0, 360), similarSpec(target, rawName, false, humanName, readyNote), stepLabel);
            }
          }
        } else if (act === "expectHidden") {
          var hid = await poll(function () {
            var e = findVisible(target);
            if (!e) return { ok: true };
            return { ok: !paintCheck(e).ok };
          }, 6000);
          if (!hid.ok) {
            var still = findVisible(target);
            pushFailure(i, (humanName || "预期内容") + "仍然显示", "assertion", "", still ? [{ el: still, kind: "target", label: (humanName || "预期内容") + "仍然显示" }] : [{ kind: "page", label: (humanName || "预期内容") + "仍然显示" }], stepLabel);
          }
        } else if (act === "expectText") {
          var want = norm(step.contains);
          var tx = await poll(function () {
            var hasTarget = target && Object.keys(target).length;
            var scope = hasTarget ? findVisible(target) : document.body;
            if (!scope) return { ok: false, text: "", missing: true };
            var text = norm(scope.innerText || scope.textContent || "");
            if (text.indexOf(want) < 0) return { ok: false, text: text, missing: false, present: false };
            var painted = inspectPaintedText(scope, want);
            if (!painted.ok) return { ok: false, text: text, missing: false, present: true, el: painted.el, occluder: painted.occluder };
            return { ok: true, text: text, missing: false };
          }, 6000);
          if (!tx.ok) {
            if (tx.present && tx.el) {
              var tCover = tx.occluder && !tx.el.contains(tx.occluder) && !tx.occluder.contains(tx.el)
                ? (humanElementName(tx.occluder) || "")
                : "";
              var tSpecs = [{ el: tx.el, kind: "target", label: "未真正显示的文字位置" }];
              if (tx.occluder && tx.occluder !== tx.el && !tx.el.contains(tx.occluder)) {
                tSpecs.push({ el: tx.occluder, kind: "overlay", label: "覆盖或裁切它的内容" });
              }
              pushFailure(
                i,
                "文字「" + want + "」已经渲染，但被其他内容遮挡或裁切，页面上看不到",
                "layout",
                (tx.text ? "实际看到：" + tx.text.slice(0, 360) : "") + (tCover ? "；上方被" + tCover + "覆盖" : "；文字位置被遮挡或裁切"),
                tSpecs,
                stepLabel,
                compactDiagnostics(tx.el, tx.occluder, "文字已渲染但绘制不可见")
              );
            } else {
              var missTarget = tx.missing && target && Object.keys(target).length;
              var txActual = missTarget
                ? matchStats(target) + "；页面文字：" + visibleText().slice(0, 360)
                : tx.text ? "实际看到：" + tx.text.slice(0, 360) : "页面文字：" + visibleText().slice(0, 360);
              var near = findSimilarText(want);
              var scopeEl = target && Object.keys(target).length ? findVisible(target) : null;
              var textSpecs;
              if (near) {
                textSpecs = [{ el: near.el, kind: "similar", text: near.text, label: "页面相近文案「" + near.text.slice(0, 24) + "」" }];
              } else if (scopeEl) {
                textSpecs = [{ el: scopeEl, kind: "scope", label: "该区域未出现文字「" + want.slice(0, 24) + "」" }];
              } else {
                textSpecs = [{ kind: "page", label: (readyNote ? readyNote + "；" : "") + "页面未出现文字「" + want.slice(0, 24) + "」" }];
              }
              pushFailure(
                i,
                tx.missing ? ("找不到要检查的内容" + (humanName || "")) : ("没有看到文字「" + want + "」"),
                tx.missing ? (visibleText().indexOf(want) >= 0 ? "verifier" : "target") : "assertion",
                txActual,
                textSpecs,
                stepLabel
              );
            }
          }
        } else if (act === "expectNonEmpty") {
          var ne = await poll(function () {
            var els = findAll(target).filter(isVisible);
            for (var ni = 0; ni < els.length; ni++) {
              var ntxt = norm(els[ni].innerText || els[ni].textContent || "");
              if (ntxt.length > 0) return { ok: true, el: els[ni], text: ntxt };
            }
            return { ok: false, el: els[0] || null, text: "" };
          }, 6000);
          if (!ne.ok) {
            var neAll = findAll(target);
            var neScope = ne.el || neAll[0] || null;
            var neSpecs = neScope ? [{ el: neScope, kind: "target", label: stepLabel }] : [{ kind: "page", label: stepLabel }];
            pushFailure(
              i,
              (humanName || "该区域") + "里没有显示任何文字内容（内容为空或不可见）",
              "assertion",
              "实际看到：" + visibleText().slice(0, 360),
              neSpecs,
              stepLabel
            );
          }
        } else if (act === "expectNoOverflow") {
          var nof = await poll(function () {
            var e = findVisible(target);
            if (!e) return { ok: false, missing: true };
            var cw = e.clientWidth, ch = e.clientHeight;
            var sw = e.scrollWidth, sh = e.scrollHeight;
            return { ok: sw <= cw + 1 && sh <= ch + 1, missing: false, el: e, cw: cw, ch: ch, sw: sw, sh: sh };
          }, 6000);
          if (!nof.ok) {
            if (nof.missing) {
              var missNof = suspectTarget(target, rawName);
              pushFailure(
                i,
                "找不到要检查是否溢出的" + (humanName || "元素"),
                missNof ? "verifier" : "target",
                matchStats(target) + "；页面文字：" + visibleText().slice(0, 360),
                similarSpec(target, rawName, false, humanName, readyNote),
                stepLabel
              );
            } else {
              pushFailure(
                i,
                (humanName || "目标元素") + "里的文字或内容超出边界（内容溢出）",
                "assertion",
                "可视区域 " + nof.cw + "×" + nof.ch + "px，内容实际需要 " + nof.sw + "×" + nof.sh + "px",
                [{ el: nof.el, kind: "target", label: "文字超出这个元素的边框" }],
                stepLabel
              );
            }
          }
        } else if (act === "expectValue") {
          var wantVal = norm(step.contains);
          var ev = await poll(function () {
            var e = findVisible(target);
            if (!e) return { ok: false, missing: true };
            var isField = e.tagName === "INPUT" || e.tagName === "TEXTAREA" || e.tagName === "SELECT";
            var rawVal = isField ? String(e.value == null ? "" : e.value) : norm(e.innerText || e.textContent || "");
            return { ok: norm(rawVal).indexOf(wantVal) >= 0, missing: false, actual: norm(rawVal) };
          }, 6000);
          if (!ev.ok) {
            var evEl = findVisible(target);
            var evMiss = ev.missing;
            var evSpecs = evEl ? [{ el: evEl, kind: "target", label: stepLabel }] : [{ kind: "page", label: stepLabel }];
            pushFailure(
              i,
              evMiss ? "找不到要检查的输入框" + (humanName || "") : "输入框里的内容不是期望的「" + wantVal + "」",
              evMiss ? (suspectTarget(target, rawName, true) ? "verifier" : "target") : "assertion",
              evMiss ? matchStats(target) : "实际输入：" + (ev.actual || "").slice(0, 120),
              evMiss ? similarSpec(target, rawName, true, humanName, readyNote) : evSpecs,
              stepLabel
            );
          }
        } else if (act === "expectCount") {
          var cnt = await poll(function () {
            var els = findAll(target).filter(isVisible);
            if (target.nth !== undefined) els = els.slice(target.nth, target.nth + 1);
            var n = els.length;
            var ok = true;
            if (step.equals !== undefined) ok = n === step.equals;
            if (ok && step.min !== undefined) ok = n >= step.min;
            if (ok && step.max !== undefined) ok = n <= step.max;
            return { ok: ok, n: n };
          }, 6000);
          if (!cnt.ok) {
            var expected = step.equals !== undefined ? String(step.equals) : (step.min !== undefined ? "至少 " + step.min : "") + (step.max !== undefined ? " 最多 " + step.max : "");
            var cntEls = findAll(target).filter(isVisible);
            if (target.nth !== undefined) cntEls = cntEls.slice(target.nth, target.nth + 1);
            var cntSpecs = [];
            for (var ci = 0; ci < cntEls.length && ci < 3; ci++) {
              cntSpecs.push({ el: cntEls[ci], kind: "target", label: "匹配到" + (humanName || "页面元素") });
            }
            if (!cntSpecs.length) cntSpecs = [{ kind: "page", label: "未匹配到" + (humanName || "页面元素") }];
            pushFailure(i, (humanName || "页面内容") + "数量不对，期望 " + expected + "，实际 " + cnt.n, "assertion", "", cntSpecs, stepLabel);
          }
        } else {
          return stopWith(i, "不支持的验收步骤：" + act, "assertion", "", null, [{ kind: "page", label: "不支持的验收步骤" }], stepLabel);
        }
        if (isAssertionStep && failures.length === stepFailuresBefore) assertionsPassed++;
        await sleep(40);
        if (errors.length) {
          return stopWith(i, "操作后页面出现报错", "app-error", "", errors.slice(-3), [{ kind: "page", label: "操作后页面出现报错" }], stepLabel);
        }
        if (Date.now() - overall > 60000) return stopWith(i, "验收步骤执行超时", "timeout", "", null, [{ kind: "page", label: "验收步骤执行超时" }], stepLabel);
      } catch (err) {
        var errSpecs;
        if (err && err.overlayEl) {
          errSpecs = [
            { el: err.targetEl, kind: "target", label: "被遮挡的目标" },
            { el: err.overlayEl, kind: "overlay", label: "遮挡元素" },
          ];
        } else if (err && err.targetEl) {
          errSpecs = [{ el: err.targetEl, kind: "target", label: errText(err) }];
        } else {
          errSpecs = [{ kind: "page", label: errText(err) }];
        }
        return stopWith(i, errText(err), (err && err.code) || "unknown", "", errors.slice(-3), errSpecs, stepLabel, err && err.overlayEl ? compactDiagnostics(err.targetEl, err.overlayEl, "点击目标被遮挡") : undefined);
      }
    }
    if (failures.length) return failureResult();
    await sleep(120);
    if (errors.length) {
      pushFailure(steps.length - 1, "操作结束后页面出现报错", "app-error", "", [{ kind: "page", label: "操作结束后页面出现报错" }], "操作结束后页面出现报错");
      return failureResult(errors.slice(-3));
    }
    return { ok: true, steps: steps.length, assertionsTotal: assertionsTotal, assertionsPassed: assertionsPassed };
  };

  var handle = async function (command, payload) {
    if (command === "snapshot") return snapshot();
    if (command === "run") return runSteps(payload.steps || []);
    if (command === "capture") {
      return captureSnapshot([{ kind: "page", label: (payload && payload.label) ? String(payload.label).slice(0, 80) : "验收未通过" }]);
    }
    if (command === "ping") return { pong: true };
    throw new Error("未知验收指令");
  };

  post({ type: "verify-probe-ready" });
})();`;

export function withVerifyRuntime(html: string) {
  // 不再把动画/过渡时长归零：验收 iframe 在视口内正常运行，transitionend/animationend 驱动的交互必须按真实时序触发；
  // 等待就绪由探针的 waitForReady 负责（动画/加载态/数据请求结束时才继续），静态快照展示层仍单独禁用动画。
  const inject = `<meta http-equiv="Content-Security-Policy" content="${VERIFY_CSP}"><script data-atoms-probe>${SCRIPT}</script>`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => head + inject) : inject + html;
}
