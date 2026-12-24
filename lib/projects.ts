import { getDb } from "./db";
import { getProjectPublication } from "./publications";
import { getFeedbackCondition, getPendingCandidate, getVersionChecks, getWorkingDraft } from "./runs";
import { computeVerdict, slimReportForClient, type VerificationReport } from "./verify/spec";

export const MAX_PROMPT = 2000;

// runs.steps 支持两种历史格式：旧的行式字符串（无状态，UI 按位置推断）、新的步骤对象 {title, criteria?, status?}
function parseSteps(raw: unknown): { title: string; criteria?: string; status?: string }[] {
  try {
    const parsed = JSON.parse(String(raw ?? "[]"));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((s) => typeof s === "string"
        ? { title: s }
        : {
          title: String(s?.title ?? "").slice(0, 300),
          criteria: typeof s?.criteria === "string" && s.criteria ? s.criteria.slice(0, 300) : undefined,
          status: typeof s?.status === "string" ? s.status : undefined,
        })
      .filter((s) => s.title);
  } catch {
    return [];
  }
}

export function listProjects(ownerId: string) {
  return getDb()
    .prepare(`
      SELECT p.id, p.title, p.status, p.created_at,
        (SELECT COUNT(*) FROM versions v WHERE v.project_id = p.id) AS version_count,
        COALESCE((SELECT MAX(m.created_at) FROM messages m WHERE m.project_id = p.id), p.created_at) AS updated_at
      FROM projects p
      WHERE p.owner_id = ?
      ORDER BY updated_at DESC, p.created_at DESC
    `)
    .all(ownerId);
}

export function createProject(ownerId: string, prompt: string) {
  const db = getDb();
  const id = crypto.randomUUID();
  const now = Date.now();
  db.exec("BEGIN");
  try {
    db.prepare("INSERT INTO projects (id, owner_id, title, created_at) VALUES (?, ?, ?, ?)")
      .run(id, ownerId, prompt.slice(0, 30), now);
    db.prepare("INSERT INTO messages (id, project_id, role, content, created_at) VALUES (?, ?, 'user', ?, ?)")
      .run(crypto.randomUUID(), id, prompt, now);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return id;
}

function parseReport(raw: unknown): VerificationReport | null {
  try {
    if (!raw) return null;
    const report = JSON.parse(String(raw)) as VerificationReport;
    if (!Array.isArray(report?.checks)) return null;
    if (!report.verdict) report.verdict = computeVerdict(report.checks);
    report.ok = report.verdict === "passed";
    return report;
  } catch {
    return null;
  }
}

// 归属校验放在查询条件里：别人的项目按不存在处理
export function getProject(ownerId: string, id: string) {
  const db = getDb();
  const project = db
    .prepare("SELECT id, title, status, current_version_id, created_at FROM projects WHERE id = ? AND owner_id = ?")
    .get(id, ownerId);
  if (!project) return null;
  const messages = db
    .prepare("SELECT id, role, content, created_at FROM messages WHERE project_id = ? ORDER BY created_at, rowid")
    .all(id);
  const versions = db
    .prepare(`
      SELECT v.id, v.seq, v.run_id, v.summary, v.html, v.created_at, vc.report AS verification
      FROM versions v LEFT JOIN version_checks vc ON vc.version_id = v.id
      WHERE v.project_id = ? ORDER BY v.seq
    `)
    .all(id)
    .map((version) => ({ ...version, verification: parseReport(version.verification) }));
  const runs = db
    .prepare(`
      SELECT r.id, r.kind, r.status, r.steps, r.error, r.created_at,
        COALESCE(
          (SELECT vc.report FROM versions v JOIN version_checks vc ON vc.version_id = v.id WHERE v.run_id = r.id LIMIT 1),
          (SELECT c.report FROM candidates c WHERE c.run_id = r.id ORDER BY c.attempt DESC, c.created_at DESC LIMIT 1)
        ) AS verification,
        (SELECT c.id FROM candidates c WHERE c.run_id = r.id ORDER BY c.attempt DESC, c.created_at DESC LIMIT 1) AS latest_candidate_id,
        (SELECT c.attempt FROM candidates c WHERE c.run_id = r.id ORDER BY c.attempt DESC, c.created_at DESC LIMIT 1) AS latest_candidate_attempt,
        (SELECT c.status FROM candidates c WHERE c.run_id = r.id ORDER BY c.attempt DESC, c.created_at DESC LIMIT 1) AS latest_candidate_status
      FROM runs r WHERE r.project_id = ? ORDER BY r.created_at, r.rowid
    `)
    .all(id)
    .map((run) => {
      const {
        verification: raw,
        latest_candidate_id: candidateId,
        latest_candidate_attempt: candidateAttempt,
        latest_candidate_status: candidateStatus,
        ...rest
      } = run as Record<string, unknown>;
      return {
        ...rest,
        steps: parseSteps(run.steps),
        verification: parseReport(raw),
        latestCandidate: candidateId
          ? { id: String(candidateId), attempt: Number(candidateAttempt ?? 0), status: String(candidateStatus ?? "pending") }
          : null,
      };
    });
  const currentVersionId = (project as { current_version_id?: string | null }).current_version_id ?? null;
  const draft = getWorkingDraft(id, currentVersionId);
  const pending = getPendingCandidate(id);
  let pendingCandidate: (NonNullable<typeof pending> & {
    conditionId?: string; baselinePassed?: number; baselineTotal?: number; baseReport?: VerificationReport | null;
  }) | null = pending;
  if (pending?.condition_id) {
    const condition = getFeedbackCondition(pending.condition_id);
    if (condition) {
      pendingCandidate = {
        ...pending,
        conditionId: condition.id,
        baselinePassed: condition.baseline_passed,
        baselineTotal: condition.baseline_total,
        baseReport: slimReportForClient(getVersionChecks(condition.base_version_id ?? "").report),
      };
    }
  }
  return {
    project,
    messages,
    versions,
    runs,
    pendingCandidate,
    workingDraft: draft ? {
      id: draft.id,
      runId: draft.run_id,
      instruction: draft.instruction,
      attempt: draft.attempt,
      createdAt: draft.created_at,
    } : null,
    publication: getProjectPublication(id),
  };
}
