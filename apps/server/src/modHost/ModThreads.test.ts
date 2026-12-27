import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import { modEventOf } from "./ModThreads.ts";

const run = (status: string) =>
  ({
    type: "run.updated",
    payload: { id: "run-beds", threadId: "thread-beds", status },
  }) as unknown as OrchestrationV2DomainEvent;
const reply = (fields: object) =>
  ({
    type: "turn-item.updated",
    payload: {
      type: "assistant_message",
      threadId: "thread-beds",
      runId: "run-beds",
      status: "completed",
      streaming: false,
      text: "Watered",
      ...fields,
    },
  }) as unknown as OrchestrationV2DomainEvent;

describe("modEventOf", () => {
  it("tells mods of turns and finished messages, and of nothing half done", () => {
    expect(modEventOf(run("running"))?.event).toBe("turn.start");
    expect(modEventOf(run("completed"))).toEqual({
      event: "turn.end",
      e: { thread: "thread-beds", turn: "run-beds", status: "completed" },
    });
    expect(modEventOf(run("queued"))).toBeUndefined();
    expect(modEventOf(reply({}))?.e).toMatchObject({ from: "assistant", text: "Watered" });
    expect(modEventOf(reply({ streaming: true }))).toBeUndefined();
    expect(modEventOf(reply({ status: "running" }))).toBeUndefined();
  });
});
