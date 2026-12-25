// 视觉交互设计基座：内联 CSS token + 交互原语 + 轻量 atomsUI 运行时。
// 规范参考成熟方案（均为 MIT 或公开设计规范，代码为本仓库自写、零外部依赖）：
// - Open Props（token 体系）、Radix Colors（可访问色阶）、Material 3 / Apple HIG（状态层、动效、44px 触控）
// - WAI-ARIA APG / Radix Primitives（dialog/toast 的键盘与焦点）、Ant Design（组件状态约定）
// 注入后仍满足单文件、零外链与沙箱 CSP（style-src/script-src 'unsafe-inline'）。

export const DESIGN_BASE_ATTR = "data-atoms-design-base";

export const DESIGN_BASE_CSS = `:root{
color-scheme:light;
--font-sans:system-ui,-apple-system,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
--font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
--text-xs:.75rem;--text-sm:.875rem;--text-base:1rem;--text-lg:1.125rem;--text-xl:1.375rem;--text-2xl:1.75rem;--text-3xl:2.25rem;
--leading-tight:1.25;--leading-normal:1.5;--leading-relaxed:1.65;
--space-1:.25rem;--space-2:.5rem;--space-3:.75rem;--space-4:1rem;--space-5:1.5rem;--space-6:2rem;--space-7:3rem;--space-8:4rem;
--color-bg:#f6f7f9;--color-surface:#fff;--color-surface-2:#eef1f5;
--color-text:#1c2430;--color-muted:#5b6676;--color-border:#d9dee6;
--color-primary:#2563eb;--color-primary-ink:#fff;--color-primary-soft:#e8efff;
--color-danger:#b91c1c;--color-danger-ink:#fff;--color-danger-soft:#fdecec;
--color-success:#15803d;--color-success-soft:#e7f6ec;--color-warning:#b45309;--color-warning-soft:#fdf1dc;
--radius-sm:.375rem;--radius-md:.625rem;--radius-lg:1rem;--radius-full:999px;
--shadow-sm:0 1px 2px rgba(16,24,40,.06),0 1px 3px rgba(16,24,40,.1);
--shadow-md:0 4px 12px rgba(16,24,40,.1);--shadow-lg:0 12px 32px rgba(16,24,40,.18);
--duration-fast:120ms;--duration-base:200ms;--duration-slow:320ms;
--ease-standard:cubic-bezier(.2,0,0,1);--ease-out:cubic-bezier(0,0,.2,1);--ease-in:cubic-bezier(.4,0,1,1);
--z-header:20;--z-overlay:40;--z-toast:60}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;font-family:var(--font-sans);font-size:var(--text-base);line-height:var(--leading-normal);color:var(--color-text);background:var(--color-bg);-webkit-font-smoothing:antialiased}
h1,h2,h3,h4,p,figure{margin:0}
h1{font-size:var(--text-3xl);line-height:var(--leading-tight);letter-spacing:-.02em}
h2{font-size:var(--text-2xl);line-height:var(--leading-tight);letter-spacing:-.01em}
h3{font-size:var(--text-xl);line-height:var(--leading-tight)}
img,svg,canvas,video{display:block;max-width:100%}
button,input,select,textarea{font:inherit;color:inherit}
button{cursor:pointer}
a{color:var(--color-primary)}
:focus-visible{outline:2px solid var(--color-primary);outline-offset:2px}
[hidden]{display:none!important}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.container{width:100%;max-width:1080px;margin-inline:auto;padding-inline:var(--space-4)}
@media(min-width:768px){.container{padding-inline:var(--space-5)}}
.stack{display:flex;flex-direction:column;gap:var(--space-4)}
.row{display:flex;align-items:center;gap:var(--space-3);flex-wrap:wrap}
.grid{display:grid;gap:var(--space-4);grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr))}
.muted{color:var(--color-muted)}
.card{background:var(--color-surface);border:1px solid var(--color-border);border-radius:var(--radius-lg);padding:var(--space-4);box-shadow:var(--shadow-sm)}
.btn{--btn-ink:var(--color-text);display:inline-flex;align-items:center;justify-content:center;gap:var(--space-2);min-height:44px;padding:0 var(--space-4);border:1px solid var(--color-border);border-radius:var(--radius-md);background:var(--color-surface);color:var(--color-text);font-weight:600;line-height:1;text-decoration:none;transition:background var(--duration-fast) var(--ease-standard),border-color var(--duration-fast) var(--ease-standard),transform var(--duration-fast) var(--ease-standard),opacity var(--duration-fast) var(--ease-standard)}
.btn:hover{background:var(--color-surface-2)}
.btn:active{transform:scale(.98)}
.btn:disabled,.btn[aria-disabled="true"]{opacity:.55;cursor:not-allowed;transform:none}
.btn-primary{--btn-ink:var(--color-primary-ink);background:var(--color-primary);border-color:var(--color-primary);color:var(--color-primary-ink)}
.btn-primary:hover{background:var(--color-primary);filter:brightness(.94)}
.btn-ghost{background:transparent;border-color:transparent}
.btn-ghost:hover{background:var(--color-surface-2)}
.btn-danger{--btn-ink:var(--color-danger-ink);background:var(--color-danger);border-color:var(--color-danger);color:var(--color-danger-ink)}
.btn-danger:hover{background:var(--color-danger);filter:brightness(.94)}
.btn.is-loading{position:relative;color:transparent;pointer-events:none}
.btn.is-loading::after{content:"";position:absolute;width:1em;height:1em;border:2px solid var(--btn-ink);border-right-color:transparent;border-radius:var(--radius-full);animation:atoms-spin .7s linear infinite}
.field{display:flex;flex-direction:column;gap:var(--space-1)}
.field>label,.label{font-size:var(--text-sm);font-weight:600;color:var(--color-text)}
.input,.select,.textarea{width:100%;min-height:44px;padding:var(--space-2) var(--space-3);border:1px solid var(--color-border);border-radius:var(--radius-md);background:var(--color-surface);font-size:var(--text-base);transition:border-color var(--duration-fast) var(--ease-standard),box-shadow var(--duration-fast) var(--ease-standard)}
.input:focus,.select:focus,.textarea:focus{outline:none;border-color:var(--color-primary);box-shadow:0 0 0 3px var(--color-primary-soft)}
.textarea{min-height:96px;resize:vertical}
.input:disabled,.select:disabled,.textarea:disabled{background:var(--color-surface-2);opacity:.7}
.error-text{font-size:var(--text-xs);color:var(--color-danger)}
.hint{font-size:var(--text-xs);color:var(--color-muted)}
.badge{display:inline-flex;align-items:center;gap:var(--space-1);padding:2px var(--space-2);border-radius:var(--radius-full);font-size:var(--text-xs);font-weight:600;background:var(--color-surface-2);color:var(--color-muted)}
.badge-success{background:var(--color-success-soft);color:var(--color-success)}
.badge-danger{background:var(--color-danger-soft);color:var(--color-danger)}
.list{display:flex;flex-direction:column;gap:var(--space-2);margin:0;padding:0;list-style:none}
.list-item{display:flex;align-items:center;gap:var(--space-3);padding:var(--space-3);border:1px solid var(--color-border);border-radius:var(--radius-md);background:var(--color-surface);transition:background var(--duration-fast) var(--ease-standard),box-shadow var(--duration-fast) var(--ease-standard)}
.list-item:hover{background:var(--color-surface-2)}
.empty{display:flex;flex-direction:column;align-items:center;gap:var(--space-2);padding:var(--space-6) var(--space-4);text-align:center;color:var(--color-muted);border:1px dashed var(--color-border);border-radius:var(--radius-lg);background:var(--color-surface)}
.empty-title{font-weight:600;color:var(--color-text)}
.skeleton{position:relative;overflow:hidden;min-height:1em;border-radius:var(--radius-sm);background:var(--color-surface-2)}
.skeleton::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,transparent,rgba(255,255,255,.65),transparent);transform:translateX(-100%);animation:atoms-shimmer 1.4s infinite}
.spinner{width:1.25rem;height:1.25rem;border:2px solid var(--color-border);border-top-color:var(--color-primary);border-radius:var(--radius-full);animation:atoms-spin .7s linear infinite}
.toast-region{position:fixed;left:50%;bottom:calc(var(--space-5) + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:var(--z-toast);display:flex;flex-direction:column;gap:var(--space-2);width:min(92vw,420px);pointer-events:none}
.toast{pointer-events:auto;margin:0;padding:var(--space-3) var(--space-4);border-radius:var(--radius-md);background:#1f2937;color:#fff;box-shadow:var(--shadow-lg);font-size:var(--text-sm);animation:atoms-toast-in var(--duration-base) var(--ease-out)}
.toast-success{background:var(--color-success)}
.toast-error{background:var(--color-danger)}
.toast.is-leaving{animation:atoms-toast-out var(--duration-fast) var(--ease-in) forwards}
dialog.dialog{border:none;border-radius:var(--radius-lg);padding:0;width:min(92vw,420px);background:var(--color-surface);color:var(--color-text);box-shadow:var(--shadow-lg)}
dialog.dialog::backdrop{background:rgba(15,23,42,.5)}
dialog.dialog[open]{animation:atoms-pop-in var(--duration-base) var(--ease-out)}
.dialog-body{padding:var(--space-5);display:flex;flex-direction:column;gap:var(--space-2)}
.dialog-actions{display:flex;justify-content:flex-end;gap:var(--space-2);padding:0 var(--space-5) var(--space-5)}
.tabs{display:flex;gap:var(--space-1);padding-bottom:var(--space-1);border-bottom:1px solid var(--color-border);overflow-x:auto}
.tab{appearance:none;border:none;background:transparent;min-height:44px;padding:0 var(--space-3);border-radius:var(--radius-md);font-weight:600;color:var(--color-muted);white-space:nowrap;transition:background var(--duration-fast) var(--ease-standard),color var(--duration-fast) var(--ease-standard)}
.tab:hover{background:var(--color-surface-2);color:var(--color-text)}
.tab[aria-selected="true"],.tab.active{background:var(--color-primary-soft);color:var(--color-primary)}
@keyframes atoms-spin{to{transform:rotate(360deg)}}
@keyframes atoms-shimmer{to{transform:translateX(100%)}}
@keyframes atoms-toast-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes atoms-toast-out{to{opacity:0;transform:translateY(8px)}}
@keyframes atoms-pop-in{from{opacity:0;transform:scale(.96)}to{opacity:1;transform:none}}
@keyframes atoms-fade-in{from{opacity:0}to{opacity:1}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}`;

export const DESIGN_BASE_JS = `(function(){
"use strict";
if(window.atomsUI)return;
var doc=document;
function esc(v){return String(v==null?"":v).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]})}
function ensureRegion(){
var el=doc.getElementById("atoms-toast-region");
if(!el){el=doc.createElement("div");el.id="atoms-toast-region";el.className="toast-region";el.setAttribute("aria-live","polite");el.setAttribute("aria-atomic","false");(doc.body||doc.documentElement).appendChild(el)}
return el
}
function toast(message,opts){
opts=opts||{};
var type=opts.type==="error"?"error":opts.type==="success"?"success":"info";
var region=ensureRegion();
var item=doc.createElement("div");
item.className="toast toast-"+type;
item.setAttribute("role",type==="error"?"alert":"status");
item.textContent=String(message==null?"":message);
region.appendChild(item);
var duration=typeof opts.duration==="number"?opts.duration:(type==="error"?4000:2600);
var timer=setTimeout(remove,duration);
function remove(){clearTimeout(timer);if(!item.parentNode)return;item.classList.add("is-leaving");setTimeout(function(){if(item.parentNode)item.parentNode.removeChild(item)},160)}
item.addEventListener("click",remove);
return remove
}
function confirmDialog(opts){
opts=opts||{};
return new Promise(function(resolve){
var dlg=doc.createElement("dialog");
dlg.className="dialog";
var danger=!!opts.danger;
var confirmText=opts.confirmText||(danger?"确认删除":"确认");
var cancelText=opts.cancelText||"取消";
var title=opts.title||"请确认";
var message=opts.message||"";
dlg.innerHTML='<div class="dialog-body"><h3>'+esc(title)+'</h3>'+(message?'<p class="muted">'+esc(message)+'</p>':'')+'</div><div class="dialog-actions"><button type="button" class="btn btn-ghost" data-atoms-cancel>'+esc(cancelText)+'</button><button type="button" class="btn '+(danger?"btn-danger":"btn-primary")+'" data-atoms-confirm>'+esc(confirmText)+'</button></div>';
var prev=doc.activeElement;
var settled=false;
function finish(result){
if(settled)return;
settled=true;
try{if(dlg.open)dlg.close()}catch(e){}
if(dlg.parentNode)dlg.parentNode.removeChild(dlg);
if(prev&&typeof prev.focus==="function"){try{prev.focus()}catch(e){}}
resolve(result)
}
dlg.addEventListener("cancel",function(e){e.preventDefault();finish(false)});
dlg.addEventListener("click",function(e){
var t=e.target;
if(t===dlg){finish(false);return}
if(t&&t.closest&&t.closest("[data-atoms-confirm]"))finish(true);
else if(t&&t.closest&&t.closest("[data-atoms-cancel]"))finish(false)
});
(doc.body||doc.documentElement).appendChild(dlg);
if(typeof dlg.showModal==="function")dlg.showModal();else dlg.setAttribute("open","");
var c=dlg.querySelector("[data-atoms-confirm]");
if(c)c.focus()
})
}
function setBusy(el,busy){
if(!el)return;
if(busy){el.classList.add("is-loading");el.setAttribute("aria-busy","true");if("disabled" in el)el.disabled=true}
else{el.classList.remove("is-loading");el.removeAttribute("aria-busy");if("disabled" in el)el.disabled=false}
}
window.atomsUI={toast:toast,confirm:confirmDialog,setBusy:setBusy};
})();`;

// 给模型的基座清单：与上面的 CSS/JS 保持同步（scripts/test-design-base.mjs 校验）。
export const DESIGN_BASE_GUIDE = `页面会自动注入一份视觉交互设计基座（CSS + window.atomsUI 运行时），不要重复写基座 CSS/JS，优先使用下面的类名、token 与助手：
- 布局类：.container .stack .row .grid .sr-only .muted
- 组件类：.btn（默认次级按钮；变体 .btn-primary / .btn-ghost / .btn-danger；加载态加 .is-loading 或调用 atomsUI.setBusy）、.card、.field（label + .input/.select/.textarea + .error-text/.hint）、.badge/.badge-success/.badge-danger、.list/.list-item、.empty/.empty-title、.skeleton、.spinner、.toast、dialog.dialog（.dialog-body/.dialog-actions）、.tabs/.tab（选中态 aria-selected="true" 或 .active）
- 交互助手：atomsUI.toast(message, { type: "success"|"error"|"info", duration })、atomsUI.confirm({ title, message, confirmText, cancelText, danger }) → Promise<boolean>（用于删除等危险操作）、atomsUI.setBusy(el, true/false)
- 主题 token（在 :root 覆盖即可换肤）：--color-bg/--color-surface/--color-surface-2/--color-text/--color-muted/--color-border/--color-primary/--color-primary-ink/--color-primary-soft/--color-danger/--color-success/--color-warning；--space-1..--space-8（4/8/12/16/24/32/48/64）；--text-xs..--text-3xl；--radius-sm/md/lg/full；--shadow-sm/md/lg；--duration-fast/base/slow；--ease-standard/out/in
- 基座已处理：reset、系统字体、:focus-visible 焦点环、44px 触控目标、reduced-motion、safe-area；不需要也不应重写这些基础样式。`;

const STYLE_RE = /<style\b[^>]*\bdata-atoms-design-base\b[^>]*>[\s\S]*?<\/style>\s*/i;
const SCRIPT_RE = /<script\b[^>]*\bdata-atoms-design-base\b[^>]*>[\s\S]*?<\/script>\s*/i;
const VIEWPORT_RE = /<meta\b[^>]*\bdata-atoms-viewport\b[^>]*>\s*/i;
const VIEWPORT_ATTR = "data-atoms-viewport";
const VIEWPORT_TAG = `<meta ${VIEWPORT_ATTR} name="viewport" content="width=device-width, initial-scale=1">`;

export function hasDesignBase(html: string) {
  return STYLE_RE.test(html) && SCRIPT_RE.test(html);
}

// 供验收流程编译/测试使用：去掉基座，避免基座类名干扰页面标识提取
export function stripDesignBase(html: string) {
  return html.replace(STYLE_RE, "").replace(SCRIPT_RE, "").replace(VIEWPORT_RE, "");
}

function baseBlock() {
  return `<style ${DESIGN_BASE_ATTR}="1">${DESIGN_BASE_CSS}</style>\n<script ${DESIGN_BASE_ATTR}="1">${DESIGN_BASE_JS}</script>`;
}

// 幂等注入：基座放在 <head> 开头、模型样式之前，模型可通过自己的 CSS 覆盖；缺失 viewport 时补上。
export function ensureDesignBase(html: string) {
  if (process.env.ATOMS_DESIGN_BASE === "off") return html;
  const out = stripDesignBase(html);
  const needsViewport = !/<meta\b[^>]*\bname\s*=\s*["']?viewport\b/i.test(out);
  const inject = `${needsViewport ? `${VIEWPORT_TAG}\n` : ""}${baseBlock()}`;
  if (/<head\b[^>]*>/i.test(out)) {
    return out.replace(/<head\b[^>]*>\s*/i, (head) => `${head.replace(/\s+$/, "")}\n${inject}`);
  }
  if (/<html\b[^>]*>/i.test(out)) {
    return out.replace(/<html\b[^>]*>\s*/i, (tag) => `${tag.replace(/\s+$/, "")}\n<head>${inject}</head>`);
  }
  return `${inject}\n${out}`;
}
