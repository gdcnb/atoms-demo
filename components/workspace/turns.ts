import type { Message, PlanStep, ProjectDetail, Run, Version } from "./types";

export type AssistantBlock =
  | { type: "plan"; run: Run; steps: PlanStep[]; confirmed: boolean }
  | { type: "run"; run: Run; version?: Version }
  | { type: "version"; version: Version; kind: "seed" | "rollback" }
  | { type: "message"; message: Message };

export type Turn = {
  key: string;
  createdAt: number;
  user?: Message;
  blocks: AssistantBlock[];
};

const SUMMARY_RE = /^已(?:生成版本|根据要求修改并生成版本|修复报错并生成版本)/;

// 把 messages / runs / versions 还原成可渲染的对话轮次，刷新后仍能展示过程与产物
export function buildTurns(detail: ProjectDetail): Turn[] {
  const turns: Turn[] = [];
  let current: Turn | null = null;

  for (const m of detail.messages) {
    if (m.role === "user") {
      current = { key: `user-${m.id}`, createdAt: m.created_at, user: m, blocks: [] };
      turns.push(current);
    } else if (m.content.startsWith("已回滚到版本")) {
      const turn: Turn = {
        key: `msg-${m.id}`,
        createdAt: m.created_at,
        blocks: [{ type: "message", message: m }],
      };
      turns.push(turn);
      current = null;
    } else if (SUMMARY_RE.test(m.content)) {
      // 版本摘要由版本卡片展示，避免重复
    } else {
      if (!current) {
        current = { key: `msg-${m.id}`, createdAt: m.created_at, blocks: [] };
        turns.push(current);
      }
      current.blocks.push({ type: "message", message: m });
    }
  }

  const runs = [...(detail.runs ?? [])].sort((a, b) => a.created_at - b.created_at);
  const versionByRun = new Map<string, Version>();
  const standaloneVersions: Version[] = [];
  for (const v of detail.versions) {
    if (v.run_id) versionByRun.set(v.run_id, v);
    else standaloneVersions.push(v);
  }
  const runIds = new Set(runs.map((r) => r.id));
  const initialTurn = turns.find((t) => t.user);

  const newStandalone = (key: string, createdAt: number): Turn => {
    const turn: Turn = { key, createdAt, blocks: [] };
    turns.push(turn);
    return turn;
  };

  for (const run of runs) {
    const version = versionByRun.get(run.id);
    let turn: Turn | undefined;

    if (run.kind === "plan") {
      turn = turns.find((t) => t.user && !t.blocks.some((b) => b.type === "plan" || b.type === "run"))
        ?? initialTurn;
    } else if (run.kind === "modify" || run.kind === "fix") {
      const summary = version?.summary ?? "";
      const prefix = run.kind === "modify" ? summary.replace(/^修改：/, "") : summary.replace(/^修复：/, "");
      const candidates = turns.filter((t) => t.user && !t.blocks.some((b) => b.type === "run"));
      const normalized = (content: string) =>
        run.kind === "fix" ? content.replace(/^修复运行报错：/, "") : content;
      turn = candidates.find((t) => t.user!.created_at === run.created_at)
        ?? (prefix ? candidates.find((t) => normalized(t.user!.content).slice(0, 40) === prefix) : undefined)
        ?? candidates
          .filter((t) => Math.abs(t.user!.created_at - run.created_at) < 3000)
          .sort((a, b) => Math.abs(a.createdAt - run.created_at) - Math.abs(b.createdAt - run.created_at))[0];
    } else {
      // generate：首次生成并入初始需求轮次；之后“从头重新生成”独立成轮
      if (initialTurn && !initialTurn.blocks.some((b) => b.type === "run")) {
        turn = initialTurn;
      } else {
        const free = turns.filter((t) => t.user && !t.blocks.some((b) => b.type === "run"));
        turn = free.find((t) => t.user!.created_at <= run.created_at);
      }
    }

    if (!turn) turn = newStandalone(`run-${run.id}`, run.created_at);

    if (run.kind === "plan" && run.status === "succeeded" && run.steps.length >= 2) {
      turn.blocks = turn.blocks.filter((b) => b.type !== "plan");
      const confirmed = detail.versions.length > 0
        || runs.some((r) => r.kind === "generate" && r.status === "succeeded");
      turn.blocks.push({ type: "plan", run, steps: run.steps, confirmed });
    } else {
      turn.blocks.push({ type: "run", run, version });
    }
  }

  const attachVersion = (version: Version, kind: "seed" | "rollback") => {
    const turn = turns.find((t) => t.user) ?? newStandalone(`ver-${version.id}`, version.created_at);
    turn.blocks.push({ type: "version", version, kind });
  };

  for (const v of standaloneVersions) {
    if (v.summary.startsWith("回滚自版本")) {
      const target = turns.find((t) =>
        t.blocks.some((b) => b.type === "message" && b.message.content.includes(`当前为版本 ${v.seq}`)),
      ) ?? turns.find((t) => t.createdAt === v.created_at);
      if (target) target.blocks.push({ type: "version", version: v, kind: "rollback" });
      else newStandalone(`ver-${v.id}`, v.created_at).blocks.push({ type: "version", version: v, kind: "rollback" });
    } else {
      attachVersion(v, "seed");
    }
  }

  for (const v of detail.versions) {
    if (v.run_id && !runIds.has(v.run_id)) {
      attachVersion(v, v.summary.startsWith("回滚自版本") ? "rollback" : "seed");
    }
  }

  return turns.sort((a, b) => a.createdAt - b.createdAt);
}
