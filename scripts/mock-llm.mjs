// 本地模拟 OpenAI 兼容流式接口，供 e2e 测试使用，不依赖真实模型密钥
import http from "node:http";

const PORT = Number(process.env.MOCK_PORT || 3199);
const requests = [];

const page = (label) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>test</title></head>
<body>
<h1>${label}</h1>
<p id="out">loading</p>
<button id="save">save</button>
<script>
(async () => {
  const out = document.getElementById("out");
  const show = (v) => { out.textContent = "loaded:" + JSON.stringify(v); };
  show(await window.appStorage.get("notes"));
  document.getElementById("save").onclick = async () => {
    await window.appStorage.set("notes", { text: "hello", count: 1 });
    out.textContent = "saved";
  };
})();
</script>
</body></html>`;

function sse(res, content) {
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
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
  const user = body.messages[1]?.content ?? "";
  res.writeHead(200, { "content-type": "text/event-stream" });

  // 规划请求：返回 3 条步骤
  if (system.includes("产品经理")) {
    return sse(res, "添加记录\n展示统计\n删除记录");
  }

  const isFix = system.includes("运行时错误");
  const isModify = system.includes("修改要求");
  const broken = `<!DOCTYPE html><html><body><h1>broken</h1><script>throw new Error("测试报错")</script></body></html>`;
  const html = isFix ? page("fixed") : isModify ? page("modified") : user.includes("出错应用") ? broken : page("v1");

  // 慢速请求：用于测试停止生成
  if (user.includes("慢速应用")) {
    const chunks = html.match(/[\s\S]{1,20}/g) ?? [];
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
    }, 100);
    req.on("close", () => clearInterval(timer));
    return;
  }

  sse(res, html);
}).listen(PORT, () => console.log(`mock llm on ${PORT}`));
