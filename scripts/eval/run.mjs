// 真实模型修复收敛评测入口：加载 .env.local → 构建 → 用隔离临时 DB 启动应用 → 跑 Playwright 用例。
// 不打印、不写入任何密钥；报告只记录模型名、轮数、耗时、token 与独立判定结果。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function parseArgs(argv) {
  const opts = {
    runs: 3,
    timeout: 300,
    cases: [],
    outJson: join(ROOT, "docs", "eval", "baseline.json"),
    outMd: join(ROOT, "docs", "eval", "baseline.md"),
    label: "阶段一基线（当前 dev + 默认模型）",
    skipBuild: false,
    validateOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} 需要参数`);
      return value;
    };
    if (arg === "--runs") opts.runs = Number(next());
    else if (arg === "--timeout") opts.timeout = Number(next());
    else if (arg === "--case") opts.cases.push(next());
    else if (arg === "--cases") opts.cases.push(...next().split(",").map((s) => s.trim()).filter(Boolean));
    else if (arg === "--out-json") opts.outJson = resolve(next());
    else if (arg === "--out-md") opts.outMd = resolve(next());
    else if (arg === "--label") opts.label = next();
    else if (arg === "--skip-build") opts.skipBuild = true;
    else if (arg === "--validate-only") opts.validateOnly = true;
    else throw new Error(`未知参数: ${arg}`);
  }
  if (!Number.isInteger(opts.runs) || opts.runs < 1) throw new Error("--runs 需要正整数");
  if (!Number.isFinite(opts.timeout) || opts.timeout <= 0) throw new Error("--timeout 需要正数秒");
  return opts;
}

const freePort = () =>
  new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });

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

function maskStream(stream, prefix) {
  stream.on("data", (chunk) => {
    const text = String(chunk);
    // Next 启动日志不含密钥；仍避免把整段环境打印出来
    process.stdout.write(`${prefix}${text}`);
  });
}

const opts = parseArgs(process.argv.slice(2));
const envFile = join(ROOT, ".env.local");
if (existsSync(envFile) && typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    console.warn(`读取 .env.local 失败（不会打印内容）：${error instanceof Error ? error.message : "unknown"}`);
  }
} else if (existsSync(join(ROOT, ".env"))) {
  try {
    process.loadEnvFile?.(join(ROOT, ".env"));
  } catch {}
}

if (opts.validateOnly) {
  const result = spawnSync(
    "python3",
    ["scripts/eval/run_cases.py", "--validate-only", ...opts.cases.flatMap((c) => ["--case", c])],
    { cwd: ROOT, stdio: "inherit" },
  );
  process.exit(result.status ?? 1);
}

for (const key of ["LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL"]) {
  if (!process.env[key]) {
    console.error(`缺少环境变量 ${key}（请在 .env.local 或环境变量中配置真实模型，不会打印具体值）`);
    process.exit(1);
  }
}
console.log(`真实模型：${process.env.LLM_MODEL}（评测脚本不会输出地址与密钥）`);

let appProcess = null;
const dbPath = join(tmpdir(), `atoms-eval-${process.pid}.db`);
const cleanup = () => {
  if (appProcess && appProcess.exitCode === null) {
    try {
      process.kill(-appProcess.pid, "SIGTERM");
    } catch {}
  }
  for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
};

try {
  if (!opts.skipBuild) {
    const build = spawnSync("pnpm", ["run", "build"], { cwd: ROOT, stdio: "inherit" });
    if (build.status !== 0) throw new Error("构建失败");
  }

  const appPort = await freePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const env = {
    ...process.env,
    DB_PATH: dbPath,
    EVAL_BASE_URL: baseUrl,
    EVAL_DB_PATH: dbPath,
    EVAL_CASES_DIR: join(ROOT, "scripts", "eval", "cases"),
    EVAL_RUNS: String(opts.runs),
    EVAL_TIMEOUT_SEC: String(opts.timeout),
    EVAL_OUT_JSON: opts.outJson,
    EVAL_OUT_MD: opts.outMd,
    EVAL_LABEL: opts.label,
    EVAL_MODEL_NAME: process.env.LLM_MODEL,
    // 评测会在一轮里多次调用真实模型，调高限流但不绕过；全部调用仍真实记录到 usage_log
    LIMIT_PER_OWNER: "100000",
    LIMIT_PER_IP: "100000",
    LIMIT_TOTAL: "1000000",
    NEXT_TELEMETRY_DISABLED: "1",
  };

  appProcess = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "-p", String(appPort)],
    { cwd: ROOT, env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  maskStream(appProcess.stdout, "[app] ");
  maskStream(appProcess.stderr, "[app] ");
  await waitFor(baseUrl, 45000);

  const args = ["scripts/eval/run_cases.py"];
  for (const c of opts.cases) args.push("--case", c);
  const result = spawnSync("python3", args, { cwd: ROOT, env, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`评测脚本失败（退出码 ${result.status}）`);
  console.log(`\n报告已写入：\n- ${opts.outJson}\n- ${opts.outMd}`);
} finally {
  cleanup();
}
