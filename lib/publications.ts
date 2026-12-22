import { randomBytes } from "node:crypto";
import { getDb } from "./db";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function makeSlug() {
  return Array.from(randomBytes(10), (b) => ALPHABET[b % ALPHABET.length]).join("");
}

export type PublicationMeta = {
  slug: string;
  version_id: string;
  version_seq: number;
  published_at: number;
  updated_at: number;
};

export type PublishResult =
  | { publication: PublicationMeta; created: boolean }
  | { error: "not_found" | "no_version" | "conflict" };

export function getProjectPublication(projectId: string): PublicationMeta | null {
  const row = getDb()
    .prepare(`
      SELECT p.slug, p.version_id, p.published_at, p.updated_at, v.seq AS version_seq
      FROM publications p
      JOIN versions v ON v.id = p.version_id AND v.project_id = p.project_id
      WHERE p.project_id = ? AND p.updated_at > 0
    `)
    .get(projectId) as PublicationMeta | undefined;
  return row ?? null;
}

export function publishProject(ownerId: string, projectId: string, versionId?: string): PublishResult {
  const db = getDb();
  const project = db
    .prepare("SELECT id, current_version_id FROM projects WHERE id = ? AND owner_id = ?")
    .get(projectId, ownerId) as { id: string; current_version_id: string | null } | undefined;
  if (!project) return { error: "not_found" };
  const targetId = versionId || project.current_version_id;
  if (!targetId) return { error: "no_version" };
  const version = db
    .prepare("SELECT id FROM versions WHERE id = ? AND project_id = ?")
    .get(targetId, projectId);
  if (!version) return { error: "not_found" };

  const now = Date.now();
  // 取消发布时保留记录并把 updated_at 置 0，重新发布复用原 slug
  const existing = db.prepare("SELECT slug FROM publications WHERE project_id = ?").get(projectId) as { slug: string } | undefined;
  if (existing) {
    db.prepare("UPDATE publications SET version_id = ?, updated_at = ? WHERE project_id = ?").run(targetId, now, projectId);
    return { publication: getProjectPublication(projectId)!, created: false };
  }

  let slug = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = makeSlug();
    if (!db.prepare("SELECT 1 FROM publications WHERE slug = ?").get(candidate)) {
      slug = candidate;
      break;
    }
  }
  if (!slug) return { error: "conflict" };
  db.prepare(
    "INSERT INTO publications (project_id, slug, version_id, published_at, updated_at) VALUES (?, ?, ?, ?, ?)",
  ).run(projectId, slug, targetId, now, now);
  return { publication: getProjectPublication(projectId)!, created: true };
}

export function unpublishProject(ownerId: string, projectId: string): { ok: true } | { error: "not_found" } {
  const db = getDb();
  const project = db.prepare("SELECT id FROM projects WHERE id = ? AND owner_id = ?").get(projectId, ownerId);
  if (!project) return { error: "not_found" };
  db.prepare("UPDATE publications SET updated_at = 0 WHERE project_id = ?").run(projectId);
  return { ok: true };
}

export type PublishedApp = {
  slug: string;
  project_id: string;
  owner_id: string;
  title: string;
  html: string;
  version_seq: number;
  published_at: number;
  updated_at: number;
};

export function getPublishedApp(slug: string): PublishedApp | null {
  const row = getDb()
    .prepare(`
      SELECT p.slug, p.project_id, pr.owner_id, pr.title, v.html, v.seq AS version_seq, p.published_at, p.updated_at
      FROM publications p
      JOIN projects pr ON pr.id = p.project_id
      JOIN versions v ON v.id = p.version_id AND v.project_id = p.project_id
      WHERE p.slug = ? AND p.updated_at > 0
    `)
    .get(slug) as PublishedApp | undefined;
  return row ?? null;
}

export function getPublicationTarget(slug: string) {
  const row = getDb()
    .prepare(`
      SELECT p.project_id, pr.owner_id, p.slug
      FROM publications p
      JOIN projects pr ON pr.id = p.project_id
      WHERE p.slug = ? AND p.updated_at > 0
    `)
    .get(slug) as { project_id: string; owner_id: string; slug: string } | undefined;
  return row ?? null;
}
