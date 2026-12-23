// 注入 CSP 和 appStorage 桥接脚本：iframe 无 allow-same-origin，通过 postMessage 向父页面读写项目数据
export const APP_KEY_MAX = 100;
export const APP_VALUE_MAX = 32_000;

const INJECT = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">
<script>(()=>{const pending=new Map();let seq=0;addEventListener("message",e=>{if(e.source!==window.parent)return;const d=e.data;if(!d||d.type!=="app-storage-result")return;const p=pending.get(d.id);if(!p)return;pending.delete(d.id);d.ok?p.resolve(d.value):p.reject(new Error(d.error||"保存失败"))});const request=(type,payload)=>new Promise((resolve,reject)=>{const id=++seq;setTimeout(()=>{if(pending.delete(id))reject(new Error("数据读写超时"))},8000);pending.set(id,{resolve,reject});window.parent.postMessage({type,id,...payload},"*")});window.appStorage={get:key=>request("app-storage-get",{key}),set:(key,value)=>request("app-storage-set",{key,value})};addEventListener("load",()=>setTimeout(()=>{const b=document.body;if(b&&!b.innerText.trim()&&![...b.querySelectorAll("canvas,input,button,select,textarea,svg,img")].some(el=>el.getClientRects().length))report("页面加载后没有任何可见内容")},1500));const report=m=>{try{window.parent.postMessage({type:"app-error",message:String(m).slice(0,500)},"*")}catch{}};addEventListener("error",e=>{if(e&&e.message)report(e.message)});addEventListener("unhandledrejection",e=>{const r=e&&e.reason;report(r&&r.message?r.message:r||"未处理的错误")})})()</script>`;

export function withRuntime(html: string) {
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => head + INJECT) : INJECT + html;
}
