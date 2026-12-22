import { listSeeds } from "@/lib/seeds";

export async function GET() {
  return Response.json({ seeds: listSeeds() });
}
