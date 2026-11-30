import { ApiFailure } from "../api/manifest";
import type { ApiEnv } from "../api/query";
import { sendPrintEmail } from "./print-email";
import { generateExamQuestion } from "./exam-question";
import { syncHolidaysFn } from "./holidays";
import { posPin } from "./pos";
import type { StoreEnv } from "../storage/store";
import { deleteUser, inviteUser, resetPassword, updateUserPhone } from "./users";

type Env = ApiEnv & Partial<StoreEnv> & { SIGNING_SECRET?: string };
const FUNCTIONS: Record<string, (req: Request, env: Env) => Promise<unknown>> = {
  "invite-user": inviteUser,
  "delete-user": deleteUser,
  "update-user-phone": updateUserPhone,
  "reset-password": resetPassword,
  "pos-pin": posPin,
  "sync-holidays": syncHolidaysFn,
  "generate-exam-question": generateExamQuestion,
  "send-print-email": (req, env) => sendPrintEmail(req, env as Parameters<typeof sendPrintEmail>[1]),
};

export const FUNCTION_NAMES = Object.keys(FUNCTIONS).sort();

/** POST /fn/<name>: the edge functions, same bodies and same `{ error }` replies as before (supabase.functions.invoke callers read `error.context.json()`). */
export async function handleFn(req: Request, env: Env, name: string): Promise<Response> {
  const fn = FUNCTIONS[name];
  if (!fn) return Response.json({ error: "function not found" }, { status: 404 });
  try {
    return Response.json(await fn(req, env));
  } catch (e) {
    if (e instanceof ApiFailure) return Response.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
