// 注入 CSP 和临时的内存版 appStorage（第 5 步换成持久化桥接）
const INJECT = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">
<script>(()=>{const m=new Map();window.appStorage={get:async k=>m.has(k)?m.get(k):null,set:async(k,v)=>{m.set(k,v)}}})()</script>`;

export function withRuntime(html: string) {
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => head + INJECT) : INJECT + html;
}
