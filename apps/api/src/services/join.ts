import { eq } from "drizzle-orm";
import { db, schema } from "../db/client.ts";
import { audit } from "../lib/audit.ts";
import { retell } from "./retell.ts";
import { publish } from "./live.ts";

// "Join the call": the user taps Join while HoldMeNot is on a call, and the agent conferences them in
// with the same warm transfer it uses for "Hold for me" (conference_user in scripts/setup-retell.ts).

type OutCall = typeof schema.outCalls.$inferSelect;
type User = { id: string; phone: string | null; name?: string | null };

export class JoinError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const JOIN_NOW_CONTEXT =
  'The account holder just tapped "Join the call" in the app and wants to talk to the rep themselves. ' +
  'At the next natural pause (don\'t cut the rep off mid-sentence), say: "The account holder would like to join us, I\'m bringing them on the line now, one moment," ' +
  "then call conference_user. If they don't pick up, carry on with the goal yourself.";

/**
 * Talking to a person: tell the live agent to conference the user now.
 * Still in the phone menu or on hold: there's nobody to talk to yet, so turn on "Hold for me" and the agent
 * connects them when a person answers (report_status in routes/retell.ts).
 */
export async function joinCall(row: OutCall, user: User): Promise<{ when: "now" | "when_answered" }> {
  if (!["in_progress", "awaiting_user"].includes(row.status) || !row.retellCallId) throw new JoinError(409, "This call isn't live right now");
  if (!user.phone) throw new JoinError(409, "Add your phone number in Settings so HoldMeNot can call you in");

  if (row.stage !== "talk") {
    await db.update(schema.outCalls).set({ holdForMe: true }).where(eq(schema.outCalls.id, row.id));
    publish(user.id, { type: "call.stage", callId: row.id, stage: row.stage, line: "HoldMeNot will call you in as soon as a person answers." });
    await audit(user.id, "call.join", { outCallId: row.id, when: "when_answered" });
    return { when: "when_answered" };
  }

  await retell.call.updateLive(row.retellCallId, {
    // The number may have changed since the call was placed; conference_user dials {{user_phone}}.
    fields_to_override: { override_dynamic_variables: { user_phone: user.phone } },
    call_control: { additional_context: JOIN_NOW_CONTEXT, trigger_response: true },
  }).catch(() => {
    throw new JoinError(502, "Couldn't reach the call to bring you in. Try again in a moment.");
  });
  publish(user.id, { type: "call.stage", callId: row.id, stage: "talk", line: "Calling you now to join. Pick up!" });
  await audit(user.id, "call.join", { outCallId: row.id, when: "now" });
  return { when: "now" };
}
