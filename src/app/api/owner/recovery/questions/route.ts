import { ownerRecoveryQuestions } from "@/lib/owner-access";
import { ownerPost } from "@/lib/owner-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return ownerPost(request, "questions", 10, async (body) => ({ questions: await ownerRecoveryQuestions(body.email) }));
}
