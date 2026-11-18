import { resetOwnerPassword } from "@/lib/owner-access";
import { ownerPost } from "@/lib/owner-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Forgotten password: three right answers choose a new one (wrong answers lock the recovery for a while). */
export async function POST(request: Request) {
  return ownerPost(request, "reset", 10, async (body) => {
    await resetOwnerPassword({ email: body.email, answers: body.answers, password: body.password });
  });
}
