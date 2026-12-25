// 生成质量基准：5 条示例需求跑完整 pipeline（规划 → 生成），记录每次模型调用的
// token/耗时/成功/标记合规/补丁路径，与 README 基线（5/5 成功、86.5s、31,005 tokens）对比。
// 用法：
//   node scripts/bench-gen.mjs            # mock 确定性场景（含失败注入/补丁/回退）
//   node scripts/bench-gen.mjs --real     # 真实模型（读 .env.local 的 LLM_* 配置）
// 产物：scripts/bench/outputs/bench-<ts>.json（事件与用量明细）+ 每次尝试的原始输出
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applyPatch, PATCH_SYSTEM } from "../lib/agent/patch.ts";

const REAL = process.argv.includes("--real");

// 读 .env.local（Next 启动器之外的脚本需要自己加载）
function loadEnv() {
  const file = join(process.cwd(), ".env.local");
  if (!existsSync(file)) return {};
  const env = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) env[m[1]] = m[2];
  }
  return env;
}

const freePort = () => new Promise((resolve, reject) => {
  const srv = createServer();
  srv.on("error", reject);
  srv.listen(0, "127.0.0.1", () => {
    const { port } = srv.address();
    srv.close(() => resolve(port));
  });
});

const children = [];
function start(cmd, args, options) {
  const child = spawn(cmd, args, { detached: true, stdio: ["ignore", "pipe", "pipe"], ...options });
  child.stdout.on("data", (d) => process.stdout.write(d));
  child.stderr.on("data", (d) => process.stderr.write(d));
  children.push(child);
  return child;
}
const stop = (child) => {
  if (!child || child.exitCode !== null) return;
  try { process.kill(-child.pid, "SIGTERM"); } catch {}
};
async function waitFor(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`等待服务超时：${url}`);
}

const EXAMPLES = [
  "做一个记账应用，可以添加、删除支出并统计总额",
  "做一个番茄钟，带任务清单",
  "做一个习惯打卡工具，按天记录",
  "做一个待办清单，可以勾选完成和按状态筛选",
  "做一个体重记录工具，记录每天体重并显示变化",
];
// mock 模式追加的失败注入场景
const MOCK_SCENARIOS = ["失败修复应用（补丁路径）", "失败回退应用（回退路径）", "双失败应用（整体失败）"];

const appPort = await freePort();
const mockPort = await freePort();
const baseUrl = `http://127.0.0.1:${appPort}`;
const dbPath = join(tmpdir(), `atoms-bench-${process.pid}.db`);
const outDir = join(process.cwd(), "scripts/bench/outputs", `bench-${Date.now()}`);
mkdirSync(outDir, { recursive: true });
const cleanup = () => {
  for (const child of children) stop(child);
  for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
};

// 本地 next start 会关闭空闲 keep-alive 连接；长流程后复用连接偶发 ECONNRESET，重试一次即可
async function fetchWithRetry(url, init) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fetch(url, init);
    } catch (error) {
      const code = error?.cause?.code || error?.code || "";
      if (attempt === 2 || !/ECONNRESET|EPIPE|UND_ERR_SOCKET/.test(String(code))) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
    }
  }
}

// 每个场景独立的 owner Cookie（UUID 合法），互不共享每日额度
function session() {
  const jar = new Map();
  const cookie = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  return {
    cookie: cookie,
    async post(path, body) {
      const res = await fetchWithRetry(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: cookie() },
        body: JSON.stringify(body),
      });
      for (const set of res.headers.getSetCookie?.() ?? []) {
        const [pair] = set.split(";");
        const idx = pair.indexOf("=");
        jar.set(pair.slice(0, idx), pair.slice(idx + 1));
      }
      return res;
    },
    async get(path) {
      const res = await fetchWithRetry(`${baseUrl}${path}`, { headers: { cookie: cookie() } });
      return res;
    },
  };
}

// 读取 SSE：收集事件与关键指标（跨 chunk 缓冲，事件块可能被 TCP 切分）
async function sse(res) {
  const stats = { runId: null, done: false, candidate: false, error: "", version: null, markers: 0, retried: false, patchUsed: false, patchOk: false, fallback: false, steps: [] };
  let buffer = "";
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop();
    for (const block of blocks) {
      const [, event, json] = block.match(/^event: (\w+)\ndata: (.*)$/) ?? [];
      if (!event) continue;
      const data = JSON.parse(json);
      if (event === "run") stats.runId = data.id;
      if (event === "step" && typeof data.text === "string") {
        stats.steps.push(data.text);
        if (data.text.includes("最小修复补丁") || data.text.includes("最小修改补丁")) stats.patchUsed = true;
        if (data.text.includes("补丁修复完成") || data.text.includes("补丁应用成功")) stats.patchOk = true;
        if (data.text.includes("重新生成完整应用")) stats.fallback = true;
      }
      if (event === "step_progress") stats.markers = Math.max(stats.markers, (data.index ?? -1) + 1);
      if (event === "step_retrying") stats.retried = true;
      if (event === "candidate") stats.candidate = true;
      if (event === "version") stats.version = data;
      if (event === "error") stats.error = data.message;
      if (event === "done") stats.done = true;
    }
  }
  return stats;
}

// 打开项目页面，让真实浏览器里的自动验收把候选判断完（必要时会触发修复）
function verifyPending(projectId, cookie) {
  const res = spawnSync("python3", ["scripts/verify_pending.py"], {
    stdio: "inherit",
    env: { ...process.env, BASE_URL: baseUrl, PROJECT_ID: projectId, OWNER_COOKIE: cookie },
    timeout: 300_000,
  });
  return res.status === 0;
}

async function runScenario(label) {
  const s = session();
  const t0 = Date.now();
  const create = await s.post("/api/projects", { prompt: label });
  const created = await create.json().catch(() => null);
  if (!create.ok) return { label, error: created?.error ?? `创建失败 ${create.status}`, duration: Date.now() - t0 };
  const planRes = await s.post(`/api/projects/${created.id}/runs`, { kind: "plan" });
  const planStats = await sse(planRes);
  if (planStats.error) return { label, error: `规划失败：${planStats.error}`, duration: Date.now() - t0 };
  const detail = await (await s.get(`/api/projects/${created.id}`)).json();
  const planRun = detail.runs.filter((r) => r.kind === "plan" && r.status === "succeeded").at(-1);
  if (!planRun?.steps?.length) return { label, error: "规划步骤为空", duration: Date.now() - t0 };
  const genRes = await s.post(`/api/projects/${created.id}/runs`, { kind: "generate", plan: planRun.steps });
  const stats = await sse(genRes);
  if (!stats.error && stats.candidate && !stats.version) {
    const verified = verifyPending(created.id, s.cookie());
    const detail = await (await s.get(`/api/projects/${created.id}`)).json();
    const version = detail.versions?.at(-1);
    if (verified && version) stats.version = { id: version.id, seq: version.seq };
    else stats.error = detail.runs?.at(-1)?.error || "自动验收未通过";
  }
  return {
    label,
    projectId: created.id,
    session: s,
    success: Boolean(stats.version),
    error: stats.error || (stats.done ? "" : "连接中断"),
    markers: stats.markers,
    patchUsed: stats.patchUsed,
    patchOk: stats.patchOk,
    fallback: stats.fallback,
    retried: stats.retried,
    runIds: [planStats.runId, stats.runId].filter(Boolean),
    duration: Date.now() - t0,
  };
}

function readUsage() {
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare("SELECT run_id, prompt_tokens, completion_tokens, duration_ms FROM usage_log ORDER BY created_at").all();
    db.close();
    return rows;
  } catch {
    return [];
  }
}

// 真实模型的单次补丁请求（流式，OpenAI 兼容）
async function realChat(env, messages) {
  const effort = env.LLM_BASE_URL.includes("deepseek") ? "none" : "";
  const res = await fetch(`${env.LLM_BASE_URL.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env.LLM_API_KEY}` },
    body: JSON.stringify({ model: env.LLM_MODEL, messages, stream: true, stream_options: { include_usage: true }, max_tokens: 4000, ...(effort && { reasoning_effort: effort }) }),
  });
  if (!res.ok) throw new Error(`模型接口返回 ${res.status}`);
  let text = "", buffer = "";
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      const data = line.startsWith("data:") ? line.slice(5).trim() : "";
      if (!data || data === "[DONE]") continue;
      const json = JSON.parse(data);
      const delta = json.choices?.[0]?.delta?.content ?? "";
      if (delta) text += delta;
    }
  }
  return text;
}

// 对每个成功产物注入 localStorage 违规 → 请求补丁 → 应用 → 统计应用成功率
async function measurePatchRate(results, env) {
  let applied = 0, tried = 0;
  for (const r of results) {
    const detail = await (await r.session.get(`/api/projects/${r.projectId}`)).json();
    const html = detail.versions?.at(-1)?.html;
    if (!html) continue;
    const injected = html.replace("</body>", `<script>localStorage.setItem("x", "1");</script>\n</body>`);
    try {
      const patchText = await realChat(env, [
        { role: "system", content: PATCH_SYSTEM },
        { role: "user", content: `现有应用 HTML：\n${injected}\n\n问题：使用了浏览器存储，应改用 window.appStorage\n请输出修复补丁。` },
      ]);
      tried += 1;
      const patched = applyPatch(injected, patchText);
      if (patched && !patched.includes("localStorage")) applied += 1;
      // 留存补丁输出，失败样例可复盘
      writeFileSync(join(outDir, `patch-${tried}${patched && !patched.includes("localStorage") ? "-ok" : "-fail"}.txt`), patchText);
    } catch (error) {
      console.log(`补丁测量失败：${error.message}`);
    }
  }
  return { applied, tried };
}

// 真实模型第三阶段：修改流补丁化测量。每个产物发一次修改指令，
// 统计补丁直接成功率（patchOk）、语义生效（新版本 HTML 含目标文案）、每次修改 token
async function measureModify(results) {
  const stats = { tried: 0, patchOk: 0, fallback: 0, semanticOk: 0, runIds: [], errors: [] };
  for (const r of results) {
    try {
      const res = await r.session.post(`/api/projects/${r.projectId}/runs`, { kind: "modify", prompt: "把页面主标题改成「ROOT 演示」" });
      const s = await sse(res);
      stats.tried += 1;
      stats.runIds.push(s.runId);
      if (s.patchOk) stats.patchOk += 1;
      if (s.fallback) stats.fallback += 1;
      let ok = !s.error;
      if (ok && s.candidate && !s.version) ok = verifyPending(r.projectId, r.session.cookie());
      if (ok) {
        const detail = await (await r.session.get(`/api/projects/${r.projectId}`)).json();
        const html = detail.versions?.at(-1)?.html ?? "";
        if (html.includes("ROOT 演示")) stats.semanticOk += 1;
        else stats.errors.push("新版本不含目标文案");
      } else {
        stats.errors.push(s.error || "验收未通过");
      }
    } catch (error) {
      stats.errors.push(error.message);
    }
  }
  return stats;
}

// 汇总 usage_log：每个 run 的调用次数与 token
function usageByRun(rows) {
  const map = new Map();
  for (const r of rows) {
    const cur = map.get(r.run_id) ?? { calls: 0, prompt: 0, completion: 0, ms: 0 };
    cur.calls += 1;
    cur.prompt += r.prompt_tokens ?? 0;
    cur.completion += r.completion_tokens ?? 0;
    cur.ms += r.duration_ms ?? 0;
    map.set(r.run_id, cur);
  }
  return map;
}

try {
  const realEnv = REAL ? loadEnv() : {};
  if (REAL) {
    if (!realEnv.LLM_BASE_URL || !realEnv.LLM_API_KEY || !realEnv.LLM_MODEL) {
      throw new Error("--real 模式需要 .env.local 里配置 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL");
    }
    console.log(`真实模型：${realEnv.LLM_MODEL}`);
  }

  if (!process.env.SKIP_BUILD && !existsSync(join(process.cwd(), ".next"))) {
    console.log("==> 构建应用（后续可用 SKIP_BUILD=1 跳过）");
    const build = spawnSync("pnpm", ["run", "build"], { stdio: "inherit" });
    if (build.status !== 0) throw new Error("构建失败");
  }

  if (!REAL) {
    start(process.execPath, ["scripts/mock-llm.mjs"], { env: { ...process.env, MOCK_PORT: String(mockPort) } });
    await waitFor(`http://127.0.0.1:${mockPort}/__requests`);
  }

  start(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(appPort)], {
    env: {
      ...process.env,
      ...(REAL ? realEnv : { LLM_BASE_URL: `http://127.0.0.1:${mockPort}/v1`, LLM_API_KEY: "test", LLM_MODEL: "mock" }),
      LLM_REASONING_EFFORT: REAL ? realEnv.LLM_REASONING_EFFORT ?? "none" : "",
      DB_PATH: dbPath,
      BENCH_OUTPUT_DIR: outDir,
    },
  });
  await waitFor(baseUrl);

  const scenarios = REAL ? EXAMPLES : [...EXAMPLES, ...MOCK_SCENARIOS];
  const results = [];
  for (const label of scenarios) {
    process.stdout.write(`跑 ${label.slice(0, 24)}${label.length > 24 ? "…" : ""} ... `);
    const result = await runScenario(label);
    results.push(result);
    console.log(result.success ? "成功" : `失败：${result.error}`);
  }

  // 真实模型第二阶段：补丁应用率测量。5 条示例都一次过、没有自然重试，
  // 于是把每个生成产物注入 localStorage 违规后，直接测模型输出的 SEARCH/REPLACE 能否应用
  let patchRate = null;
  if (REAL) {
    patchRate = await measurePatchRate(results.filter((r) => r.success), realEnv);
    console.log(`\n补丁应用率：${patchRate.applied}/${patchRate.tried}（盈亏平衡门槛 74%）`);
  }

  // 真实模型第三阶段：修改补丁化测量（每条示例发一次修改指令，统计补丁成功率与 token）
  let modifyStats = null;
  if (REAL) {
    modifyStats = await measureModify(results.filter((r) => r.success));
    console.log(`修改补丁：${modifyStats.patchOk}/${modifyStats.tried} 补丁直接成功，${modifyStats.semanticOk}/${modifyStats.tried} 语义生效`);
  }

  const usage = usageByRun(readUsage());
  for (const r of results) {
    const own = (r.runIds ?? []).map((id) => usage.get(id)).filter(Boolean);
    r.calls = own.reduce((a, b) => a + b.calls, 0);
    r.prompt = own.reduce((a, b) => a + b.prompt, 0);
    r.completion = own.reduce((a, b) => a + b.completion, 0);
    r.modelMs = own.reduce((a, b) => a + b.ms, 0);
  }
  const totalTokens = results.reduce((a, b) => a + (b.prompt ?? 0) + (b.completion ?? 0), 0);
  const totalCalls = results.reduce((a, b) => a + (b.calls ?? 0), 0);

  console.log("\n===== bench 结果 =====");
  console.table(results.map((r) => ({
    需求: r.label.slice(0, 20),
    结果: r.success ? "✓" : `✗ ${(r.error ?? "").slice(0, 30)}`,
    调用: r.calls,
    输入token: r.prompt,
    输出token: r.completion,
    墙钟s: (r.duration / 1000).toFixed(1),
    标记: r.markers,
    补丁: r.patchUsed ? (r.patchOk ? "补丁成功" : "回退全量") : "-",
  })));

  const ok = results.filter((r) => r.success).length;
  const patchTried = results.filter((r) => r.patchUsed).length;
  const patchOkCount = results.filter((r) => r.patchOk).length;
  console.log(`\n成功 ${ok}/${results.length}，模型调用 ${totalCalls} 次，token ${totalTokens}，墙钟 ${(results.reduce((a, b) => a + b.duration, 0) / 1000).toFixed(1)}s`);
  if (patchTried) console.log(`补丁应用率：${patchOkCount}/${patchTried}（盈亏平衡门槛 74%）`);
  console.log(`基线（真实模型，2026-12-22）：5/5 成功，31,005 tokens，86.5s（墙钟）`);

  if (modifyStats) {
    const m = (modifyStats.runIds ?? []).map((id) => usage.get(id)).filter(Boolean);
    modifyStats.calls = m.reduce((a, b) => a + b.calls, 0);
    modifyStats.prompt = m.reduce((a, b) => a + b.prompt, 0);
    modifyStats.completion = m.reduce((a, b) => a + b.completion, 0);
    modifyStats.avgTokens = modifyStats.tried ? Math.round((modifyStats.prompt + modifyStats.completion) / modifyStats.tried) : 0;
    console.log(`修改补丁化：每次修改平均 ${modifyStats.avgTokens} tokens（改造前 ~23k/次，演示数据实测）`);
  }

  writeFileSync(join(outDir, "result.json"), JSON.stringify({ results, patchRate, modifyStats, usage: [...usage.values()], totalTokens, totalCalls, real: REAL, at: new Date().toISOString() }, null, 2));
  console.log(`\n明细已写入 ${outDir}`);
} finally {
  cleanup();
}
