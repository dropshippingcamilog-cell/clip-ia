import { setupOwner } from "@/lib/owner-access";
import { ownerPost } from "@/lib/owner-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** First visit: chooses the administrator's password and security questions. Afterwards it refuses (the account already has a password). */
export async function POST(request: Request) {
  return ownerPost(request, "setup", 10, async (body) => {
    await setupOwner({ email: body.email, password: body.password, questions: body.questions, answers: body.answers, setupCode: body.setupCode });
  });
}
