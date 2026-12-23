// 一键端到端测试：构建 → 启动模拟模型 → 启动应用（临时数据库）→ 运行 Playwright 脚本
// 需要：Node 24、Python 3 + Playwright（python3 -m playwright install chromium）
import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const freePort = () =>
  new Promise((resolve, reject) => {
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

function stop(child) {
  if (!child || child.exitCode !== null) return;
  try { process.kill(-child.pid, "SIGTERM"); } catch {}
}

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

function runPython(script, env) {
  const result = spawnSync("python3", [script], { stdio: "inherit", env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${script} 失败（退出码 ${result.status}）`);
}

const appPort = await freePort();
const mockPort = await freePort();
const baseUrl = `http://127.0.0.1:${appPort}`;
const mockUrl = `http://127.0.0.1:${mockPort}`;
const dbPath = join(tmpdir(), `atoms-e2e-${process.pid}.db`);
const cleanup = () => {
  for (const child of children) stop(child);
  for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
};

try {
  if (!process.env.SKIP_BUILD) {
    const build = spawnSync("pnpm", ["run", "build"], { stdio: "inherit" });
    if (build.status !== 0) throw new Error("构建失败");
  }

  start(process.execPath, ["scripts/mock-llm.mjs"], { env: { ...process.env, MOCK_PORT: String(mockPort) } });
  await waitFor(`${mockUrl}/__requests`);

  start(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(appPort)], {
    env: {
      ...process.env,
      DB_PATH: dbPath,
      LLM_BASE_URL: `${mockUrl}/v1`,
      LLM_API_KEY: "test",
      LLM_MODEL: "mock",
      LLM_REASONING_EFFORT: "",
      // 故障注入场景会多次触发验证/修复调用，测试环境放宽限额，避免互相影响
      LIMIT_PER_OWNER: "100",
      LIMIT_PER_IP: "1000",
      LIMIT_TOTAL: "1000",
    },
  });
  await waitFor(baseUrl);

  const env = { ...process.env, BASE_URL: baseUrl, MOCK_URL: mockUrl };
  runPython("scripts/e2e/flows.py", env);
  runPython("scripts/e2e/steps.py", env);
  runPython("scripts/e2e/features.py", env);
  runPython("scripts/e2e/verify.py", env);
  runPython("scripts/e2e/publish.py", env);
  runPython("scripts/e2e/versions.py", env);
  runPython("scripts/e2e/a11y.py", env);
  console.log("\n全部 e2e 测试通过");
} finally {
  cleanup();
}
