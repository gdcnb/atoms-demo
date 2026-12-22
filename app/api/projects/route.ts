import { getOwnerId } from "@/lib/auth";
import { createProject, listProjects, MAX_PROMPT } from "@/lib/projects";

export async function GET() {
  const ownerId = await getOwnerId();
  return Response.json({ projects: listProjects(ownerId) });
}

export async function POST(request: Request) {
  const ownerId = await getOwnerId();
  const body = await request.json().catch(() => null);
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt || prompt.length > MAX_PROMPT) {
    return Response.json({ error: `请输入 1–${MAX_PROMPT} 字的需求` }, { status: 400 });
  }
  return Response.json({ id: createProject(ownerId, prompt) }, { status: 201 });
}
