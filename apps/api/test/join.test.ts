import { beforeEach, describe, expect, it, vi } from "vitest";

Object.assign(process.env, {
  PUBLIC_URL: "https://example.test", DATABASE_URL: "postgres://x", RETELL_API_KEY: "k",
  DEV_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"), KMS_KEY_ID: "",
});

type Rec = Record<string, unknown>;
const outCalls: Rec[] = [];
vi.mock("drizzle-orm", () => ({ eq: (c: string, v: unknown) => (r: Rec) => r[c] === v }));
vi.mock("../src/db/client.ts", () => ({
  schema: { outCalls: new Proxy({}, { get: (_, k) => k }) },
  db: { update: () => ({ set: (v: Rec) => ({ where: async (f: (r: Rec) => boolean) => outCalls.filter(f).forEach((r) => Object.assign(r, v)) }) }) },
}));
const updateLive = vi.fn(async (_id: string, _body: unknown) => ({ success: true }));
const publish = vi.fn();
vi.mock("../src/services/retell.ts", () => ({ retell: { call: { updateLive } } }));
vi.mock("../src/services/live.ts", () => ({ publish }));
vi.mock("../src/lib/audit.ts", () => ({ audit: vi.fn(async () => undefined) }));

const { joinCall, JoinError, JOIN_NOW_CONTEXT } = await import("../src/services/join.ts");

const user = { id: "u1", phone: "+14155550100" };
const call = (over: Rec = {}) => {
  const row = { id: "c1", userId: "u1", status: "in_progress", stage: "talk", retellCallId: "r1", holdForMe: false, ...over };
  outCalls.splice(0, Infinity, row);
  return row as never;
};

beforeEach(() => vi.clearAllMocks());

describe("join the call", () => {
  it("tells the live agent to conference the user when a person is on the line", async () => {
    expect(await joinCall(call(), user)).toEqual({ when: "now" });
    expect(updateLive).toHaveBeenCalledWith("r1", {
      fields_to_override: { override_dynamic_variables: { user_phone: "+14155550100" } },
      call_control: { additional_context: JOIN_NOW_CONTEXT, trigger_response: true },
    });
    expect(JOIN_NOW_CONTEXT).toContain("conference_user");
    expect(publish).toHaveBeenCalledWith("u1", expect.objectContaining({ type: "call.stage", callId: "c1", stage: "talk" }));
  });

  it("waits for a person when still in the phone menu or on hold", async () => {
    for (const stage of ["dial", "menu", "hold"]) {
      const row = call({ stage }) as unknown as Rec;
      expect(await joinCall(row as never, user)).toEqual({ when: "when_answered" });
      expect(row.holdForMe).toBe(true);
    }
    expect(updateLive).not.toHaveBeenCalled();
  });

  it("works while the agent is waiting on an answer", async () => {
    expect(await joinCall(call({ status: "awaiting_user" }), user)).toEqual({ when: "now" });
  });

  it("refuses calls that aren't live, or users without a phone", async () => {
    for (const over of [{ status: "completed" }, { status: "queued" }, { retellCallId: null }]) {
      await expect(joinCall(call(over), user)).rejects.toMatchObject({ status: 409 });
    }
    await expect(joinCall(call(), { id: "u1", phone: null })).rejects.toBeInstanceOf(JoinError);
    expect(updateLive).not.toHaveBeenCalled();
  });

  it("reports a 502 when Retell can't be reached", async () => {
    updateLive.mockRejectedValueOnce(new Error("call not ongoing"));
    await expect(joinCall(call(), user)).rejects.toMatchObject({ status: 502 });
    expect(publish).not.toHaveBeenCalled();
  });
});
