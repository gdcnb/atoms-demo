// 一键端到端测试：构建 → 启动模拟模型 → 启动应用（临时数据库）→ 运行 Playwright 场景
// 支持按脚本/标签/关键字/改动范围/上次失败筛选；详细用法见 --help
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ALL_SCRIPTS, isNoBuildFile, mapChangedFiles } from "./impact.mjs";

const HELP = `用法：node scripts/e2e/run.mjs [选项] [脚本名...]

脚本名：${ALL_SCRIPTS.join(", ")}（默认全部）

选项：
  --only <list>     只跑指定脚本，逗号分隔（同位置参数脚本名）
  --tag <list>      只跑带这些标签的场景，逗号分隔（如 smoke,verify）
  --grep <text>     只跑场景 id 或标题包含该文本的场景
  --names <list>    只跑指定场景 id，逗号分隔
  --changed         按 git 改动选择：受影响脚本全部场景 + 其他脚本的 smoke 场景
  --base <ref>      --changed 时按分支基准比较（默认只比较相对 HEAD 的改动与未跟踪文件）
  --level <1|2>     分级门禁：1=按改动选测（默认提交档，同 --changed），2=全量门禁（合并/部署前）
  --failed          只重跑上次失败的场景
  --list            只列出匹配的场景，不构建、不启动服务
  --fail-fast       第一个失败后停止
  --skip-build      跳过 next build（复用现有 .next 构建产物）
  --force           --changed 时即使只改了文档/测试脚本也强制运行
  -h, --help        显示帮助

示例：
  node scripts/e2e/run.mjs verify
  node scripts/e2e/run.mjs --only verify --grep 下拉框
  node scripts/e2e/run.mjs --tag smoke
  node scripts/e2e/run.mjs --changed
  node scripts/e2e/run.mjs --failed
  node scripts/e2e/run.mjs --list --tag smoke
`;

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      only: { type: "string" },
      tag: { type: "string" },
      grep: { type: "string" },
      names: { type: "string" },
      changed: { type: "boolean", default: false },
      base: { type: "string" },
      level: { type: "string" },
      failed: { type: "boolean", default: false },
      list: { type: "boolean", default: false },
      "fail-fast": { type: "boolean", default: false },
      "skip-build": { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  console.error("使用 --help 查看用法");
  process.exit(2);
}
const { values, positionals } = parsed;
if (values.help) {
  console.log(HELP);
  process.exit(0);
}

const splitList = (value) => String(value || "").split(",").map((s) => s.trim()).filter(Boolean);
const scriptPath = (name) => `scripts/e2e/${name}.py`;
const onlyArg = [...splitList(values.only), ...positionals.flatMap((item) => item.split(",").map((s) => s.trim()))].filter(Boolean);
const unknownScripts = onlyArg.filter((name) => !ALL_SCRIPTS.includes(name));
if (unknownScripts.length) {
  console.error(`未知脚本：${unknownScripts.join(", ")}（可选：${ALL_SCRIPTS.join(", ")}）`);
  process.exit(2);
}
if (values.changed && values.failed) {
  console.error("--changed 与 --failed 不能同时使用");
  process.exit(2);
}
if ((values.changed || values.failed) && (onlyArg.length || values.tag || values.grep || values.names)) {
  console.error(`--${values.changed ? "changed" : "failed"} 不能与 --only/--tag/--grep/--names 同时使用`);
  process.exit(2);
}
if (values.level !== undefined && !["1", "2"].includes(values.level)) {
  console.error("--level 只支持 1（按改动选测）或 2（全量门禁）");
  process.exit(2);
}
if (values.level !== undefined && (values.changed || values.failed || onlyArg.length || values.tag || values.grep || values.names)) {
  console.error("--level 不能与 --changed/--failed/--only/--tag/--grep/--names 同时使用");
  process.exit(2);
}

// 清除外部环境里可能残留的 E2E_* 筛选变量，统一由本次计划注入
const baseEnv = { ...process.env };
for (const key of Object.keys(baseEnv)) {
  if (key.startsWith("E2E_")) delete baseEnv[key];
}
const filterEnv = (filter) => ({
  ...(filter.tag ? { E2E_TAG: filter.tag } : {}),
  ...(filter.grep ? { E2E_GREP: filter.grep } : {}),
  ...(filter.names ? { E2E_NAMES: filter.names } : {}),
});

function gitLines(gitArgs) {
  const result = spawnSync("git", gitArgs, { encoding: "utf8" });
  if (result.status !== 0) return [];
  return result.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
}

function changedFiles(base) {
  const files = new Set(gitLines(["diff", "--name-only", "HEAD"]));
  if (base) {
    for (const file of gitLines(["diff", "--name-only", `${base}...HEAD`])) files.add(file);
  }
  for (const file of gitLines(["ls-files", "--others", "--exclude-standard"])) files.add(file);
  return [...files].sort();
}

// 改动行数（新增+删除），用于规模提示；未跟踪文件不计入
function changedLineCount(base) {
  let total = 0;
  for (const args of [["diff", "--numstat"], ...(base ? [["diff", "--numstat", `${base}...HEAD`]] : [])]) {
    for (const line of gitLines(args)) {
      const [add, del] = line.split("\t").map((n) => parseInt(n, 10));
      if (!Number.isNaN(add)) total += add;
      if (!Number.isNaN(del)) total += del;
    }
  }
  return total;
}

const stateFile = join(".next", "e2e-last-failed.json");

function readLastFailed() {
  try {
    return JSON.parse(readFileSync(stateFile, "utf8"));
  } catch {
    return null;
  }
}

function writeLastFailed(failed) {
  try {
    mkdirSync(".next", { recursive: true });
    writeFileSync(stateFile, JSON.stringify({ at: Date.now(), failed }));
  } catch {}
}

// 构建本次要执行的计划：plan 每项 = { script, filter }
let plan = [];
let skipBuild = Boolean(values["skip-build"]) || Boolean(process.env.SKIP_BUILD);

if (values.failed) {
  const state = readLastFailed();
  const failed = state && typeof state.failed === "object" && state.failed ? state.failed : {};
  const entries = Object.entries(failed).filter(([script, ids]) => ALL_SCRIPTS.includes(script) && Array.isArray(ids) && ids.length);
  if (!entries.length) {
    console.log("没有上次失败的场景，无需重跑（可直接运行全量或指定脚本）。");
    process.exit(0);
  }
  plan = entries.map(([script, ids]) => ({
    script,
    filter: ids.includes("*") ? {} : { names: ids.join(",") },
  }));
  console.log(`只重跑上次失败的场景：${plan.map((p) => `${p.script}(${p.filter.names ?? "全部"})`).join("，")}`);
} else if (values.changed || values.level === "1") {
  const files = changedFiles(values.base);
  console.log(`改动文件（${files.length}）：${files.length ? files.join("，") : "无"}`);
  const impact = mapChangedFiles(files);
  const onlyNonE2e = files.length > 0 && impact.matched.length === 0 && impact.fullReasons.length === 0;
  if (!values.force && (files.length === 0 || onlyNonE2e)) {
    console.log(files.length === 0
      ? "没有检测到未提交改动，跳过 e2e（可用 --base <ref> 比较分支，或 --force 强制运行）。"
      : "改动只涉及文档/测试脚本，跳过 e2e（可用 --force 强制运行）。");
    process.exit(0);
  }
  if (impact.full) {
    console.log(`改动影响公共核心或未映射路径，运行全量 e2e：${impact.fullReasons.join("；")}`);
    console.log("⚠ 命中公共核心/未映射路径——建议等级 L2；合并 main / 部署前必须跑 L2");
    plan = ALL_SCRIPTS.map((script) => ({ script, filter: {} }));
  } else {
    const mapped = new Set(impact.scripts);
    for (const item of impact.matched) {
      console.log(`  ${item.file} → ${item.scripts.join(", ")}（${item.note}）`);
    }
    console.log(`映射脚本：${impact.scripts.length ? impact.scripts.join(", ") : "无"}；其余脚本只跑 smoke 场景`);
    const changedLines = changedLineCount(values.base);
    if (changedLines > 500) {
      console.log(`⚠ 本次改动约 ${changedLines} 行（>500），规模较大——建议补充 L2 全量验证`);
    }
    plan = ALL_SCRIPTS.map((script) => ({
      script,
      filter: mapped.has(script) ? {} : { tag: "smoke" },
    }));
  }
  if (files.length && files.every(isNoBuildFile)) skipBuild = true;
} else if (values.level === "2") {
  console.log("L2 全量门禁：运行全部 e2e 场景（合并 dev→main / 部署前必跑）");
  plan = ALL_SCRIPTS.map((script) => ({ script, filter: {} }));
} else {
  const scripts = onlyArg.length ? ALL_SCRIPTS.filter((name) => onlyArg.includes(name)) : ALL_SCRIPTS;
  const filter = {
    ...(values.tag ? { tag: values.tag } : {}),
    ...(values.grep ? { grep: values.grep } : {}),
    ...(values.names ? { names: values.names } : {}),
  };
  plan = scripts.map((script) => ({ script, filter }));
}

// 先通过脚本的 --list 模式拿到实际选中的场景，空选择时不必启动服务
function listSelected(entries) {
  const selected = [];
  for (const entry of entries) {
    const result = spawnSync("python3", [scriptPath(entry.script)], {
      encoding: "utf8",
      env: { ...baseEnv, ...filterEnv(entry.filter), E2E_LIST: "1" },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      console.error(`读取场景列表失败：${entry.script}\n${result.stderr || result.stdout || ""}`);
      process.exit(1);
    }
    for (const line of (result.stdout || "").split("\n")) {
      if (!line.startsWith("E2E-SCENARIO\t")) continue;
      const [, script, id, tags, title] = line.split("\t");
      selected.push({ script, id, tags: (tags || "").split(",").filter(Boolean), title: title || "" });
    }
  }
  return selected;
}

const selected = listSelected(plan);
if (values.list) {
  if (!selected.length) {
    console.log("没有匹配的 e2e 场景。");
    process.exit(0);
  }
  for (const item of selected) {
    console.log(`${item.script.padEnd(9)} ${item.id.padEnd(30)} [${item.tags.join(",")}] ${item.title}`);
  }
  console.log(`\n共 ${selected.length} 个场景`);
  process.exit(0);
}
if (!selected.length) {
  console.log("没有匹配的 e2e 场景，无需运行。");
  process.exit(0);
}
const selectedByScript = new Map();
for (const item of selected) {
  if (!selectedByScript.has(item.script)) selectedByScript.set(item.script, []);
  selectedByScript.get(item.script).push(item.id);
}
console.log(`选中 ${selected.length} 个场景：${[...selectedByScript].map(([script, ids]) => `${script}(${ids.length})`).join("，")}`);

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
function start(cmd, cmdArgs, options) {
  const child = spawn(cmd, cmdArgs, { detached: true, stdio: ["ignore", "pipe", "pipe"], ...options });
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

const appPort = await freePort();
const mockPort = await freePort();
const baseUrl = `http://127.0.0.1:${appPort}`;
const mockUrl = `http://127.0.0.1:${mockPort}`;
const dbPath = join(tmpdir(), `atoms-e2e-${process.pid}.db`);
const resultDir = mkdtempSync(join(tmpdir(), "atoms-e2e-results-"));
const cleanup = () => {
  for (const child of children) stop(child);
  for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
  rmSync(resultDir, { recursive: true, force: true });
};

let exitCode = 0;
let buildSec = null;
try {
  if (skipBuild && !existsSync(join(".next", "BUILD_ID"))) {
    console.log("未找到可复用的生产构建产物，仍执行构建");
    skipBuild = false;
  }
  if (skipBuild) {
    console.log("跳过构建（复用现有 .next 构建产物）");
  } else {
    const buildStart = Date.now();
    const build = spawnSync("pnpm", ["run", "build"], { stdio: "inherit" });
    buildSec = Math.round((Date.now() - buildStart) / 100) / 10;
    console.log(`构建用时 ${buildSec}s`);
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
      LLM_ESCALATION_MODEL: "mock-pro",
      LLM_ESCALATION_REASONING_EFFORT: "",
      MAX_RUN_TOKENS: "200000",
      // 故障注入场景会多次触发验证/修复调用，测试环境放宽限额，避免互相影响
      LIMIT_PER_OWNER: "100",
      LIMIT_PER_IP: "1000",
      LIMIT_TOTAL: "1000",
    },
  });
  await waitFor(baseUrl);

  const failedByScript = {};
  const scriptResults = [];
  let totalPassed = 0;
  let totalFailed = 0;
  for (const entry of plan) {
    const selectedIds = selectedByScript.get(entry.script);
    if (!selectedIds || !selectedIds.length) continue;
    const resultFile = join(resultDir, `${entry.script}.json`);
    const result = spawnSync("python3", [scriptPath(entry.script)], {
      stdio: "inherit",
      env: {
        ...baseEnv,
        BASE_URL: baseUrl,
        MOCK_URL: mockUrl,
        ...filterEnv(entry.filter),
        E2E_RESULT_FILE: resultFile,
        ...(values["fail-fast"] ? { E2E_FAIL_FAST: "1" } : {}),
      },
    });
    if (result.error) throw result.error;
    let payload = null;
    try {
      payload = JSON.parse(readFileSync(resultFile, "utf8"));
    } catch {}
    const failedIds = payload && Array.isArray(payload.failed)
      ? payload.failed
      : (result.status !== 0 ? ["*"] : []);
    const passedCount = payload && Array.isArray(payload.passed) ? payload.passed.length : 0;
    const failedCount = payload && Array.isArray(payload.failed) ? payload.failed.length : (result.status !== 0 ? 1 : 0);
    if (failedIds.length) failedByScript[entry.script] = failedIds;
    totalPassed += passedCount;
    totalFailed += failedCount;
    scriptResults.push({
      script: entry.script,
      passed: passedCount,
      failed: failedCount,
      failedIds,
      code: result.status,
      sec: payload && typeof payload.sec === "number" ? payload.sec : null,
      scenarios: payload && payload.durations && typeof payload.durations === "object" ? payload.durations : {},
    });
    if (values["fail-fast"] && (result.status !== 0 || failedIds.length)) break;
  }

  writeLastFailed(failedByScript);

  // 计时历史（成本画像数据源，保留最近 20 次）
  {
    const historyFile = join(".next", "e2e-timing-history.json");
    try {
      let history = [];
      try {
        history = JSON.parse(readFileSync(historyFile, "utf8")).history ?? [];
      } catch {}
      const level = values.level ?? (values.changed ? "1" : values.failed ? "failed" : "full");
      const entry = {
        at: Date.now(),
        level,
        buildSec,
        scripts: scriptResults.map((item) => ({
          script: item.script,
          sec: item.sec,
          passed: item.passed,
          failed: item.failed,
          scenarios: item.scenarios,
        })),
      };
      history.push(entry);
      mkdirSync(".next", { recursive: true });
      writeFileSync(historyFile, JSON.stringify({ history: history.slice(-20) }));
    } catch {}
  }

  console.log("\n===== e2e 汇总 =====");
  for (const item of scriptResults) {
    const ok = item.code === 0 && item.failed === 0;
    const failedNote = item.failedIds.length ? `（失败：${item.failedIds.join(", ")}）` : "";
    console.log(`${ok ? "✓" : "✗"} ${item.script.padEnd(9)} 通过 ${item.passed}，失败 ${item.failed}${failedNote}`);
  }
  console.log(`合计：通过 ${totalPassed} 个场景，失败 ${totalFailed} 个场景`);
  if (totalFailed > 0 || scriptResults.some((item) => item.code !== 0)) {
    exitCode = 1;
    console.log("e2e 存在失败；可用 --failed 只重跑失败场景");
  } else {
    console.log("\n全部 e2e 测试通过");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  exitCode = 1;
} finally {
  cleanup();
}
process.exit(exitCode);
