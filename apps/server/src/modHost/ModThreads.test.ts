import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeModEvents, makeSendLimit } from "./ModThreads.ts";

const since = DateTime.makeUnsafe("2030-01-01T00:00:00.000Z");
const later = DateTime.makeUnsafe("2030-01-01T00:01:00.000Z");
const earlier = DateTime.makeUnsafe("2029-12-31T00:00:00.000Z");
const run = (id: string, status: string, completedAt: DateTime.Utc | null = later) =>
  ({
    type: "run.updated",
    payload: {
      id,
      threadId: "thread-beds",
      status,
      startedAt: status === "cancelled" ? null : since,
      completedAt,
    },
  }) as unknown as OrchestrationV2DomainEvent;
const reply = (id: string, fields: object = {}) =>
  ({
    type: "turn-item.updated",
    payload: {
      id,
      type: "assistant_message",
      threadId: "thread-beds",
      runId: "run-beds",
      status: "completed",
      completedAt: later,
      streaming: false,
      text: "Watered",
      ...fields,
    },
  }) as unknown as OrchestrationV2DomainEvent;

describe("makeModEvents", () => {
  it("tells mods of each turn and message once, however often it is stored", () => {
    const hear = makeModEvents(since);
    expect(hear(run("one", "running", null))?.event).toBe("turn.start");
    expect(hear(run("one", "running", null))).toBeUndefined();
    expect(hear(run("one", "completed"))).toEqual({
      event: "turn.end",
      e: { thread: "thread-beds", turn: "one", status: "completed" },
    });
    // Its checkpoint is stored on the finished run.
    expect(hear(run("one", "completed"))).toBeUndefined();
    expect(hear(reply("a"))?.e).toMatchObject({ from: "assistant", text: "Watered" });
    expect(hear(reply("a"))).toBeUndefined();
    expect(hear(run("two", "completed"))?.event).toBe("turn.end");
  });

  it("stays silent about what is unfinished, or ended before the server started", () => {
    const hear = makeModEvents(since);
    expect(hear(run("one", "queued", null))).toBeUndefined();
    expect(hear(run("one", "cancelled"))).toBeUndefined();
    expect(hear(run("old", "completed", earlier))).toBeUndefined();
    expect(hear(reply("a", { streaming: true }))).toBeUndefined();
    expect(hear(reply("old", { completedAt: earlier }))).toBeUndefined();
  });

  it("tells what threads, subagents and tools did, once each", () => {
    const hear = makeModEvents(since);
    const thread = (title: string, settledAt: unknown = null) =>
      ({
        type: "thread.metadata-updated",
        payload: {
          id: "thread-beds",
          projectId: "garden",
          title,
          branch: null,
          archivedAt: null,
          settledAt,
          deletedAt: null,
        },
      }) as unknown as OrchestrationV2DomainEvent;
    expect(hear(thread("Beds"))?.e).toMatchObject({ title: "Beds", settled: false });
    expect(hear(thread("Beds"))).toBeUndefined();
    expect(hear(thread("Beds", later))?.event).toBe("thread.changed");

    const agent = (status: string) =>
      ({
        type: "subagent.updated",
        payload: { id: "agent-1", threadId: "thread-beds", runId: "one", status, startedAt: since },
      }) as unknown as OrchestrationV2DomainEvent;
    expect(hear(agent("pending"))).toBeUndefined();
    expect(hear(agent("running"))?.event).toBe("agent.spawn");
    expect(hear(agent("running"))).toBeUndefined();

    const command = { type: "command_execution", input: "water bed one", exitCode: 1 };
    expect(hear(reply("tool", { ...command, status: "running" }))).toBeUndefined();
    expect(hear(reply("tool", { ...command, status: "failed" }))?.e).toMatchObject({
      kind: "command_execution",
      command: "water bed one",
      exitCode: 1,
    });
    expect(hear(reply("tool", { ...command, status: "failed" }))).toBeUndefined();
  });
});

describe("makeSendLimit", () => {
  it("stops a mod that keeps sending one thread messages, for ten minutes", () => {
    const maySend = makeSendLimit();
    const sent = Array.from({ length: 21 }, (_, at) => maySend("beds", "thread-one", at));
    expect(sent.filter(Boolean)).toHaveLength(20);
    expect(maySend("beds", "thread-two", 21)).toBe(true);
    expect(maySend("other", "thread-one", 21)).toBe(true);
    expect(maySend("beds", "thread-one", 11 * 60_000)).toBe(true);
  });
});
