import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, test, vi } from "vitest";
import type { ChannelView, Settings } from "./contract";
import { timing } from "./review";
import type { PullRequest } from "./review/protocol";
import plugin from "./server";
import { MIGRATIONS } from "./store";
import { taskState } from "./tasks";

const settings: Settings = {
  name: "Travel",
  purpose: "Plan trips",
  color: "#3b82f6",
  icon: "Globe",
  providerId: "claude-code",
  model: "sonnet",
  reasoningLevel: "medium",
  permissionMode: "accept-edits",
  projectId: "proj_personal",
  machineId: null,
  closeFinished: false,
};

let dispose: (() => Promise<void>) | undefined;
afterEach(async () => {
  await dispose?.();
  dispose = undefined;
});

async function setup() {
  let count = 0;
  const statuses = new Map<string, string>();
  const pending = new Set<string>();
  /** What bb has queued for a chat. */
  const queues = new Map<string, any[]>();
  const providerOf = new Map<string, string>();
  const listQueue = vi.fn(async ({ threadId }: any): Promise<any> => queues.get(threadId) ?? []);
  const unqueue = vi.fn(async ({ threadId, queuedMessageId }: any): Promise<any> => {
    queues.set(threadId, (queues.get(threadId) ?? []).filter((row) => row.id !== queuedMessageId));
    return {};
  });
  const chats = new Map<string, any[]>();
  const disk = new Map<string, string>();
  const found: any[] = [];
  const git: { files?: any; path?: string } = {};
  const markRead = vi.fn(async (_args: any): Promise<any> => ({}));
  const archive = vi.fn(async (_args: any): Promise<any> => ({}));
  const metadata = new Map<string, any>();
  const tracker = new Map<string, any>();
  const projects: any[] = [];
  const callRpc = vi.fn(async ({ method, input }: any): Promise<any> => {
    if (method === "files" && git.files) return { outcome: "available", ...git.files };
    if (method === "listProjects") return { projects };
    if (method === "createProject") {
      projects.push({ id: `p${projects.length + 1}`, ...input });
      return { project: projects.at(-1) };
    }
    if (method === "createTask") {
      const id = `t${tracker.size + 1}`;
      const prefix = projects.find((p) => p.id === input.projectId).prefix;
      tracker.set(id, { ...input, id, key: `${prefix}-${tracker.size + 1}`, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      return { ok: true, task: tracker.get(id) };
    }
    if (method === "listTasks") return { tasks: [...tracker.values()] };
    if (method === "getTask") return { task: tracker.get(input.taskId) ?? null };
    if (method === "updateTask") {
      tracker.set(input.taskId, { ...tracker.get(input.taskId), status: input.status });
      return { ok: true, task: tracker.get(input.taskId) };
    }
    return {};
  });
  const spawn = vi.fn(async (args: any) => {
    const thread = makeThreadResponse({ id: `thr_${++count}` });
    metadata.set(thread.id, { parent: args.parentThreadId, ...args.pluginMetadata });
    statuses.set(thread.id, "idle");
    providerOf.set(thread.id, args.providerId);
    return thread;
  });
  const fork = vi.fn((args: any) => spawn(args));
  const stop = vi.fn(async (_args: any): Promise<any> => ({}));
  const update = vi.fn(async (_args: any) => makeThreadResponse());
  const retry = vi.fn(async (_args: any): Promise<any> => ({}));
  const send = vi.fn(async ({ threadId }: any): Promise<any> => {
    void harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: threadId }),
      lastAssistantText: "SUMMARY",
    });
    return {};
  });
  const { bb, harness } = createFakePluginHost({
    pluginId: "channels",
    sdk: {
      threads: {
        spawn,
        update,
        send,
        stop,
        fork,
        archive,
        markRead,
        get: async ({ threadId }: any) => ({ id: threadId, environmentId: "env_1" }),
        storageLocation: async ({ threadId }: any) => ({ hostId: "host_1", storageRootPath: `/store/${threadId}` }),
        search: async () => ({ active: { results: found }, archived: { results: [] } }),
        timeline: async ({ threadId }: any) => ({ rows: chats.get(threadId) ?? [] }),
        output: async ({ threadId }: any) => ({ output: chats.get(threadId)?.at(-1)?.text ?? null }),
        retry,
        queuedMessages: { list: listQueue, delete: unqueue },
        getPluginMetadata: async ({ threadId }: any) => metadata.get(threadId),
        list: async ({ threadIds, parentThreadId }: any) =>
          (threadIds ?? [...metadata].filter(([, m]) => m.parent === parentThreadId).map(([id]) => id))
            .filter((id: string) => statuses.has(id))
            .map((id: string) => ({ id, status: statuses.get(id), providerId: providerOf.get(id), queuedWork: queues.get(id)?.length ? "waiting" : "none", hasPendingInteraction: pending.has(id), latestAttentionAt: 0, lastReadAt: 1 })),
      },
      environments: { get: async () => ({ id: "env_1", hostId: "host_1", path: git.path ?? "/work", branchName: "bb/fix", mergeBaseBranch: "main" }) },
      projects: {
        list: async () => [{ id: "proj_app", sources: [{ hostId: "host_1", path: git.path ?? "/work/app" }] }],
        get: async () => ({ sources: [{ hostId: "host_1", isDefault: true }] }),
        branches: async ({ projectId }: any) => {
          if (projectId !== "proj_git") throw new Error("Not a repository");
          return { checkout: { kind: "branch" } };
        },
      },
      files: {
        read: async ({ path, rootPath }: any) => {
          if (!disk.has(path) || (rootPath && !path.startsWith(`${rootPath}/`))) throw new Error("ENOENT");
          return { path, content: disk.get(path), contentEncoding: "utf8", sizeBytes: 1, sha256: disk.get(path) };
        },
      },
      plugins: { callRpc: async (args: any) => args.outputSchema.parse(await callRpc(args)) },
      providers: {
        list: async () => [
          { id: "claude-code", displayName: "Claude", capabilities: { permissionModes: ["accept-edits", "auto", "full"] } },
          { id: "codex", displayName: "Codex", capabilities: { permissionModes: ["full"] } },
          { id: "pi", displayName: "Pi", capabilities: { permissionModes: ["full"] } },
        ],
        models: async ({ providerId }: any) => ({
          models: [{ model: `${providerId}-default`, displayName: "Default", isDefault: true, defaultReasoningEffort: "low", supportedReasoningEfforts: [] }],
          modelLoadError: null,
        }),
      },
    } as any,
  });
  await plugin(bb);
  dispose = () => harness.lifecycle.dispose();
  const call = (method: string, input: unknown): Promise<any> => harness.behavior.callRpc(method, input as any);
  const channels = async (): Promise<ChannelView[]> => (await call("list", null)).channels;
  const find = async (id: string) => (await channels()).find((c) => c.id === id)!;
  const create = async (patch: Partial<Settings> = {}): Promise<string> =>
    (await call("save", { id: null, settings: { ...settings, ...patch }, newChat: false })).id;
  const instructions = async (pluginMetadata: any, threadId = "thr_x") =>
    JSON.stringify(
      await harness.behavior.resolveAgentConfiguration(
        makePluginAgentConfigurationContext({ pluginMetadata, thread: { id: threadId } } as any),
      ),
    );
  /** Gives Everything a chat on the given settings and returns a way to call tools from any chat. */
  const tool = async (name: string, input: unknown, threadId: string) =>
    JSON.stringify(await harness.behavior.callAgentTool(name, input as any, { threadId } as any));
  const startEverything = async (patch: Partial<Settings> = {}) => {
    await call("save", { id: "everything", settings: { ...settings, ...patch }, newChat: false });
    await call("start_chat", { id: "everything" });
    return (await find("everything")).threadId!;
  };
  const tasks = async () => (await call("tasks", null)).tasks;
    /** The user says something in a chat and it answers. */
  const talk = async (threadId: string, ask: string, answer: string) => {
    chats.set(threadId, [
      ...(chats.get(threadId) ?? []),
      { kind: "conversation", role: "user", initiator: "user", text: ask },
      { kind: "conversation", role: "assistant", text: answer },
    ]);
    await harness.behavior.emitThreadEvent("thread.idle", { thread: makeThreadResponse({ id: threadId }), lastAssistantText: answer });
  };
  /** Runs the summary schedule, with the hidden worker answering `reply`. */
  const summarize = async (reply: string | null) => {
    const run = harness.behavior.runSchedule("summarize-channels");
    const from = spawn.mock.calls.length;
    await vi.waitFor(() => expect(spawn.mock.calls.length).toBeGreaterThan(from), { timeout: 200 }).catch(() => {});
    if (spawn.mock.calls.length > from) {
      const thread = makeThreadResponse({ id: `thr_${count}` });
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (reply === null) await harness.behavior.emitThreadEvent("thread.failed", { thread, error: "x" } as any);
      else await harness.behavior.emitThreadEvent("thread.idle", { thread, lastAssistantText: reply });
    }
    await run;
    return spawn.mock.calls.length - from;
  };
  const greet = (threadId: string) =>
    harness.behavior.emitThreadEvent("thread.idle", { thread: makeThreadResponse({ id: threadId }), lastAssistantText: "Ready" });
  const rows = (threadId: string, all: any[]) => chats.set(threadId, all);
    const verdicts = () => bb.storage.database().prepare("SELECT review_id AS id, round, level, would_approve AS would, did FROM verdicts").all();
  /** The chat hit a limit, and bb queued a retry. */
  const limit = (threadId: string, sendAt = Date.now() + 3_600_000) => {
    statuses.set(threadId, "error");
    queues.set(threadId, [{ id: `q_${threadId}`, payload: { kind: "retry", reason: "Rate limited", attempt: 1 }, sendAt, state: "scheduled", systemNotice: null }]);
    return sendAt;
  };
  return { queues, listQueue, unqueue, limit, verdicts, git, disk, found, rows, talk, greet, markRead, summarize, archive, retry, tasks, tracker, callRpc, tool, startEverything, harness, statuses, pending, spawn, fork, stop, update, send, call, channels, find, create, instructions };
}

test("starts with one Everything, which cannot be archived", async () => {
  const t = await setup();
  await t.call("archive", { id: "everything", archived: true });
  expect(await t.channels()).toMatchObject([{ id: "everything", archived: false, providerId: null }]);
});

test("creating a channel starts its chat with its own agent settings", async () => {
  const t = await setup();
  const id = await t.create();
  expect(t.spawn.mock.calls[0]![0]).toMatchObject({
    providerId: "claude-code",
    model: "sonnet",
    permissionMode: "accept-edits",
    pluginMetadata: { role: "channel", channelId: id },
  });
  expect(await t.find(id)).toMatchObject({ threadId: "thr_1", status: "idle" });
});

test("instructions come from the stored channel, never from metadata", async () => {
  const t = await setup();
  const id = await t.create();
  expect(await t.instructions({ channelId: id, purpose: "EVIL" })).toContain("Plan trips");
  expect(await t.instructions({ channelId: id, purpose: "EVIL" })).not.toContain("EVIL");
  expect(await t.instructions({ channelId: "EVIL" })).not.toContain("EVIL");
});

test("a model change updates the current chat", async () => {
  const t = await setup();
  const id = await t.create();
  const saved = await t.call("save", { id, settings: { ...settings, model: "opus" }, newChat: false });
  expect(saved.result).toBe("saved");
  expect(t.update).toHaveBeenCalledWith(expect.objectContaining({ threadId: "thr_1", model: "opus" }));
  expect(t.spawn).toHaveBeenCalledTimes(1);
  expect(await t.find(id)).toMatchObject({ model: "opus", threadId: "thr_1" });
});

test("a provider change asks first, then hands over a summary and keeps the old chat", async () => {
  const t = await setup();
  const id = await t.create();
  const next = { ...settings, providerId: "pi", permissionMode: "full", purpose: "Book trips" };
  expect((await t.call("save", { id, settings: next, newChat: false })).result).toBe("needs-new-chat");
  expect(await t.find(id)).toMatchObject({ providerId: "claude-code", threadId: "thr_1" });

  // The replacement resolves its instructions while the old settings are still saved.
  let seen = "";
  const start = t.spawn.getMockImplementation()!;
  t.spawn.mockImplementationOnce(async (args) => {
    seen = await t.instructions(args.pluginMetadata, "thr_2");
    return start(args);
  });
  expect((await t.call("save", { id, settings: next, newChat: true })).result).toBe("switching");
  await vi.waitFor(async () => expect((await t.find(id)).threadId).toBe("thr_2"));
  expect(seen).toContain("Book trips");
  expect(t.spawn.mock.calls[1]![0].input[0].text).toContain("SUMMARY");
  expect(await t.find(id)).toMatchObject({ providerId: "pi", pastChats: [{ threadId: "thr_1" }] });
});

test("a failed handover leaves the channel on its old chat and settings", async () => {
  const t = await setup();
  const id = await t.create();
  t.spawn.mockRejectedValueOnce(new Error("no quota"));
  await t.call("save", { id, settings: { ...settings, providerId: "pi", permissionMode: "full" }, newChat: true });
  await vi.waitFor(async () => expect((await t.find(id)).error).toContain("no quota"));
  expect(await t.find(id)).toMatchObject({ providerId: "claude-code", threadId: "thr_1", pastChats: [], status: "idle" });
});

test("a broken old chat can still be replaced", async () => {
  const t = await setup();
  const id = await t.create();
  t.statuses.set("thr_1", "error");
  t.send.mockRejectedValueOnce(new Error("provider down"));
  await t.call("save", { id, settings, newChat: true });
  await vi.waitFor(async () => expect((await t.find(id)).threadId).toBe("thr_2"));
  expect(t.spawn.mock.calls[1]![0].input[0].text).toContain("no summary could be made");
});

test("a working chat is not replaced", async () => {
  const t = await setup();
  const id = await t.create();
  t.statuses.set("thr_1", "active");
  await expect(t.call("save", { id, settings, newChat: true })).rejects.toThrow("still working");
});

test("only the agents set up here can be used", async () => {
  const t = await setup();
  await t.create({ providerId: "codex", permissionMode: "full" }).catch(() => {});
  expect(await t.channels()).toHaveLength(1);
  const main = await t.startEverything();
  const about = await t.tool("list_channels", {}, main);
  expect(about).toContain("Pi");
  expect(about).not.toContain("Codex");
});

test("an unsupported permission mode is refused", async () => {
  const t = await setup();
  await expect(t.create({ providerId: "pi" })).rejects.toThrow("does not support");
  expect(await t.channels()).toHaveLength(1);
});

test("a second Start tap does not start a second chat", async () => {
  const t = await setup();
  t.spawn.mockRejectedValueOnce(new Error("offline"));
  const id = await t.create();
  expect(await t.find(id)).toMatchObject({ status: "none", threadId: null });
  await t.call("start_chat", { id });
  await t.call("start_chat", { id });
  expect(t.spawn).toHaveBeenCalledTimes(2);
});

test("order and settings survive a reload", async () => {
  const t = await setup();
  const a = await t.create({ name: "A", closeFinished: true });
  const b = await t.create({ name: "B" });
  await t.call("move", { id: b, by: -1 });
  const reloaded = await t.harness.lifecycle.reload(plugin);
  dispose = () => reloaded.harness.lifecycle.dispose();
  const { channels } = (await reloaded.harness.behavior.callRpc("list", null)) as { channels: ChannelView[] };
  expect(channels.map((c) => c.id)).toEqual(["everything", b, a]);
  expect(channels[1]).toMatchObject({ closeFinished: false });
  expect(channels[2]).toMatchObject({ purpose: "Plan trips", threadId: "thr_1", closeFinished: true });
});

test("groups keep their channels together and their place, and moving a channel leaves its chat alone", async () => {
  const t = await setup();
  const [a, b, c, d] = [await t.create({ name: "A" }), await t.create({ name: "B" }), await t.create({ name: "C" }), await t.create({ name: "D" })];
  const layout = async () => (await t.channels()).slice(1).map((ch) => `${ch.group ?? "-"}:${ch.name}`).join(" ");
  const chat = (await t.find(a)).threadId;
  await t.call("set_group", { id: b, group: "Work" });
  await t.call("set_group", { id: c, group: "Home" });
  // Spelled differently, still the same group.
  await t.call("set_group", { id: a, group: "work" });
  expect(await layout()).toBe("-:D Work:B Work:A Home:C");
  expect((await t.find(a)).threadId).toBe(chat);
  await t.call("move", { id: a, by: -1 });
  // Never out of its group.
  await t.call("move", { id: a, by: -1 });
  expect(await layout()).toBe("-:D Work:A Work:B Home:C");
  await t.call("move_group", { group: "Home", by: -1 });
  expect(await layout()).toBe("-:D Home:C Work:A Work:B");
  await t.call("set_group", { id: d, group: "Home" });
  await t.call("set_group", { id: c, group: null });
  expect(await layout()).toBe("-:C Home:D Work:A Work:B");
  await t.call("rename_group", { group: "Home", name: "House" });
  await t.call("rename_group", { group: "House", name: "work" });
  expect(await layout()).toBe("-:C Work:A Work:B Work:D");
  await t.call("rename_group", { group: "Work", name: null });
  expect(await layout()).toBe("-:C -:A -:B -:D");
  await t.call("set_group", { id: "everything", group: "Work" });
  expect((await t.find("everything")).group).toBeNull();
});

test("a dragged channel lands where it was dropped", async () => {
  const t = await setup();
  const [a, b, c] = [await t.create({ name: "A" }), await t.create({ name: "B" }), await t.create({ name: "C" })];
  const layout = async () => (await t.channels()).slice(1).map((ch) => `${ch.group ?? "-"}:${ch.name}`).join(" ");
  await t.call("place", { id: c, group: null, before: a });
  expect(await layout()).toBe("-:C -:A -:B");
  await t.call("place", { id: c, group: null, before: null });
  expect(await layout()).toBe("-:A -:B -:C");
  await t.call("place", { id: b, group: "Work", before: null });
  await t.call("place", { id: a, group: "Work", before: b });
  expect(await layout()).toBe("-:C Work:A Work:B");
  // Dropped on itself.
  await t.call("place", { id: a, group: "Work", before: a });
  expect((await layout()).split(" ")).toHaveLength(3);
});

test("Everything can group channels when asked", async () => {
  const t = await setup();
  const main = await t.startEverything();
  await t.tool("create_channel", { name: "Garden", purpose: "Plants", group: "Home" }, main);
  expect((await t.channels())[1]!.group).toBe("Home");
  expect(await t.tool("list_channels", {}, main)).toContain("Home");
  await t.tool("update_channel", { channel: "Garden", group: "" }, main);
  expect((await t.channels())[1]!.group).toBeNull();
});

test("Everything is briefed on the workspace and can create a channel like itself", async () => {
  const t = await setup();
  const main = await t.startEverything();
  expect(await t.instructions({ channelId: "everything" })).toMatch(/create_channel/);
  await t.tool("create_channel", { name: "bb plugins", purpose: "Build bb plugins", icon: "Code" }, main);
  expect((await t.channels())[1]).toMatchObject({
    name: "bb plugins", purpose: "Build bb plugins", icon: "Code", providerId: "claude-code", model: "sonnet", status: "idle",
  });
  expect(await t.tool("list_channels", {}, main)).toContain("Build bb plugins");
  // A repeated call must not make a second one.
  await t.tool("create_channel", { name: "BB Plugins", purpose: "x" }, main).catch(() => {});
  expect(await t.channels()).toHaveLength(2);
});

test("only the real Everything chat can create channels", async () => {
  const t = await setup();
  await t.startEverything();
  const id = await t.create();
  const channelThread = (await t.find(id)).threadId!;
  for (const threadId of [channelThread, "thr_forged"])
    await t.tool("create_channel", { name: "Nope", purpose: "x" }, threadId).catch(() => {});
  expect(await t.channels()).toHaveLength(2);
});

test("Everything cannot create a channel with more access than it has", async () => {
  const t = await setup();
  const main = await t.startEverything();
  await t.tool("create_channel", { name: "Risky", purpose: "x", agent: "Pi" }, main).catch(() => {});
  expect(await t.channels()).toHaveLength(1);
});

test("a full-access Everything can create a channel on a more careful agent", async () => {
  const t = await setup();
  const main = await t.startEverything({ providerId: "pi", permissionMode: "full" });
  await t.tool("create_channel", { name: "Careful", purpose: "x", agent: "claude" }, main);
  expect((await t.channels())[1]).toMatchObject({ providerId: "claude-code", permissionMode: "accept-edits", model: "claude-code-default" });
});

test("changing a purpose by tool waits for the user's agreement", async () => {
  const t = await setup();
  const main = await t.startEverything();
  const id = await t.create();
  const change = { channel: "travel", purpose: "Trains only" };
  expect(await t.tool("update_channel", change, main)).toContain("Nothing was changed");
  expect(await t.find(id)).toMatchObject({ purpose: "Plan trips" });
  await t.tool("update_channel", { ...change, user_agreed_to_new_chat: true }, main);
  await vi.waitFor(async () => expect((await t.find(id)).purpose).toBe("Trains only"));
  await t.tool("update_channel", { channel: "Travel", archived: true }, main);
  expect(await t.find(id)).toMatchObject({ archived: true });
});

const job = { title: "Compare trains", instructions: "Paris to Rome", done_when: "A table exists" };

test("a request becomes one task on the channel's agent, and a retried call adds nothing", async () => {
  const t = await setup();
  const id = await t.create();
  const [a, b] = await Promise.all([t.tool("create_task", job, "thr_1"), t.tool("create_task", job, "thr_1")]);
  expect(a).toContain("Started TRAVEL-1");
  expect(b).toContain("already exists");
  expect(t.tracker.size).toBe(1);
  expect(t.spawn).toHaveBeenCalledTimes(2);
  expect(t.spawn.mock.calls[1]![0]).toMatchObject({ parentThreadId: "thr_1", providerId: "claude-code", model: "sonnet" });
  expect(t.tracker.get("t1").status).toBe("in_progress");
  t.statuses.set("thr_2", "active");
  expect(await t.tasks()).toMatchObject([{ key: "TRAVEL-1", channelId: id, state: "working", threadId: "thr_2" }]);
});

test("a task chat can finish its task but never start one", async () => {
  const t = await setup();
  await t.create();
  await t.tool("create_task", job, "thr_1");
  const briefing = await t.instructions(t.spawn.mock.calls[1]![0].pluginMetadata, "thr_2");
  expect(briefing).toContain("finish_task");
  expect(briefing).not.toContain("create_task");
  await t.tool("create_task", { ...job, title: "More" }, "thr_2").catch(() => {});
  await t.tool("finish_task", { summary: "x" }, "thr_1").catch(() => {});
  expect(t.tracker.size).toBe(1);
  expect(t.tracker.get("t1").status).toBe("in_progress");

  await t.tool("finish_task", { summary: "Night train wins" }, "thr_2");
  expect(await t.tasks()).toMatchObject([{ state: "review", summary: "Night train wins" }]);
  // Asking for the same thing again later is a new task.
  await t.tool("create_task", job, "thr_1");
  expect(t.tracker.size).toBe(2);
});

test("a task reports its plan, and handing in ends only the current step", async () => {
  const t = await setup();
  await t.create();
  await t.tool("create_task", job, "thr_1");
  const steps = [{ title: "List", state: "done" }, { title: "Compare", state: "now", note: "2 of 3" }, { title: "Pick", state: "next" }];
  await t.tool("update_plan", { steps }, "thr_2");
  expect(await t.tasks()).toMatchObject([{ steps }]);
  await expect(t.tool("update_plan", { steps }, "thr_1")).rejects.toThrow("Only a task has a plan");
  await t.tool("finish_task", { summary: "Night train wins" }, "thr_2");
  expect((await t.tasks())[0]!.steps.map((s: any) => s.state)).toEqual(["done", "done", "next"]);
});

test("a task added by hand is handed to the channel's chat, and waits its turn there", async () => {
  const t = await setup();
  await t.create();
  const channel = (await t.channels()).find((c: any) => c.kind === "channel")!;
  await t.call("add_task", { channelId: channel.id, text: "Compare trains" });
  expect(t.send).toHaveBeenLastCalledWith({
    threadId: channel.threadId,
    mode: "queue-if-active",
    input: [{ type: "text", text: "Start this as a task: Compare trains", mentions: [] }],
  });
});

test("only the user closes a task, and an agent cannot reopen it", async () => {
  const t = await setup();
  await t.create();
  await t.tool("create_task", job, "thr_1");
  const [task] = await t.tasks();
  await t.call("task_action", { id: task.id, action: "done" });
  await t.tool("finish_task", { summary: "late" }, "thr_2").catch(() => {});
  expect(t.tracker.get("t1").status).toBe("done");
  expect(await t.tasks()).toMatchObject([{ state: "done" }]);
});

test("a closed task takes a new result once the user wrote in its chat again", async () => {
  const t = await setup();
  await t.create();
  await t.tool("create_task", job, "thr_1");
  await t.call("task_action", { id: (await t.tasks())[0].id, action: "done" });
  const closed = Date.parse(t.tracker.get("t1").updatedAt);
  const said = (initiator: string, createdAt: number) => ({ kind: "conversation", role: "user", initiator, text: "One change", createdAt });
  t.rows("thr_2", [said("user", closed - 1), said("system", closed + 1)]);
  await expect(t.tool("finish_task", { summary: "Two" }, "thr_2")).rejects.toThrow("Leave it that way");
  t.rows("thr_2", [said("user", closed + 1)]);
  await t.tool("finish_task", { summary: "Two" }, "thr_2");
  expect(await t.tasks()).toMatchObject([{ state: "review", summary: "Two" }]);
});

test("finished simple tasks close themselves only in a channel that asks for it", async () => {
  const t = await setup();
  const id = await t.create();
  expect(await t.find(id)).toMatchObject({ closeFinished: false });
  await t.tool("create_task", job, "thr_1");
  expect(await t.tool("finish_task", { summary: "Night train wins" }, "thr_2")).toContain("ready for the user to review");
  expect(t.tracker.get("t1").status).toBe("in_review");
  expect(await t.tasks()).toMatchObject([{ state: "review", summary: "Night train wins" }]);

  await t.call("save", { id, settings: { ...settings, closeFinished: true }, newChat: false });
  await t.tool("create_task", { ...job, title: "Count platforms" }, "thr_1");
  const answer = await t.tool("finish_task", { summary: "There are 12", decisions: ["Used the timetable"], files: ["count.md"] }, "thr_3");
  expect(answer).toContain("TRAVEL-2 is done");
  expect(t.tracker.get("t2").status).toBe("done");
  const closed = (await t.tasks()).find((task: any) => task.key === "TRAVEL-2");
  expect(closed).toMatchObject({ state: "done", summary: "There are 12" });
  expect((await t.call("task_details", { id: closed.id })).decisions).toEqual(["Used the timetable"]);
  expect(t.callRpc).toHaveBeenCalledWith(
    expect.objectContaining({ method: "createComment", input: expect.objectContaining({ taskId: "t2", body: "There are 12" }) }),
  );
});

test("coding tasks wait for review even when the channel closes simple tasks", async () => {
  const t = await setup();
  await t.create({ projectId: "proj_git", closeFinished: true });
  await t.tool("create_task", job, "thr_1");
  const answer = await t.tool("finish_task", { summary: "Refactored" }, "thr_2");
  expect(answer).toContain("ready for the user to review");
  expect(t.tracker.get("t1").status).toBe("in_review");
  expect(await t.tasks()).toMatchObject([{ state: "review", code: true, summary: "Refactored" }]);
});

test("a task with something left for the user waits for review", async () => {
  const t = await setup();
  await t.create({ closeFinished: true });
  await t.tool("create_task", job, "thr_1");
  const answer = await t.tool("finish_task", { summary: "Run these steps on the server", left_for_user: true }, "thr_2");
  expect(answer).toContain("ready for the user to review");
  expect(t.tracker.get("t1").status).toBe("in_review");
  expect(await t.tasks()).toMatchObject([{ state: "review", summary: "Run these steps on the server" }]);
});

test("a helper still closes itself in a channel that closes finished tasks", async () => {
  const t = await setup();
  await t.create({ closeFinished: true });
  await t.tool("create_task", job, "thr_1");
  const lead = (await t.tasks())[0];
  await t.tool("create_subtask", part("Hero"), lead.threadId);
  const helper = (await t.tasks()).find((task: any) => task.parentId === lead.id)!;
  expect(helper.threadId).toBeTruthy();
  expect(await t.tool("finish_task", { summary: "Hero done" }, helper.threadId)).toContain("ready for the user to review");
  expect(t.tracker.get("t2").status).toBe("done");
  expect((await t.tasks()).find((task: any) => task.id === helper.id)).toMatchObject({ state: "done", summary: "Hero done" });
});

test("an automatically closed task reopens for a change and takes a follow-up after the user wrote in its chat", async () => {
  const t = await setup();
  await t.create({ closeFinished: true });
  await t.tool("create_task", job, "thr_1");
  await t.tool("finish_task", { summary: "Night train wins" }, "thr_2");
  expect(t.tracker.get("t1").status).toBe("done");
  expect(await t.tasks()).toMatchObject([{ state: "done" }]);
  await expect(t.tool("finish_task", { summary: "Again" }, "thr_2")).rejects.toThrow("Leave it that way");

  const closed = Date.parse(t.tracker.get("t1").updatedAt);
  t.rows("thr_2", [{ kind: "conversation", role: "user", initiator: "user", text: "Check the weekend too", createdAt: closed + 1 }]);
  await t.tool("finish_task", { summary: "Weekend too" }, "thr_2");
  expect(await t.tasks()).toMatchObject([{ state: "done", summary: "Weekend too" }]);

  const reopened = await t.tool("change_task", { task: "TRAVEL-1", change: "Include buses" }, "thr_1");
  expect(reopened).toContain("Reopened TRAVEL-1 for the change.");
  expect(t.tracker.get("t1").status).toBe("in_progress");
  expect((await t.tasks())[0].state).not.toBe("done");
  await t.tool("finish_task", { summary: "Buses included" }, "thr_2");
  expect(t.tracker.get("t1").status).toBe("done");
  expect(await t.tasks()).toMatchObject([{ state: "done", summary: "Buses included" }]);
});

test("Everything can switch whether a channel closes finished tasks automatically", async () => {
  const t = await setup();
  const main = await t.startEverything();
  const id = await t.create();
  const chat = (await t.find(id)).threadId!;
  expect(await t.instructions({ role: "channel", channelId: id }, chat)).not.toContain("close themselves");
  expect(await t.tool("update_channel", { channel: "Travel", close_finished: true }, main)).toContain("Finished simple tasks will close automatically");
  expect(await t.find(id)).toMatchObject({ closeFinished: true, name: "Travel", purpose: "Plan trips" });
  expect(await t.instructions({ role: "channel", channelId: id }, chat)).toContain("close themselves");
  expect(await t.tool("update_channel", { channel: "Travel", close_finished: false }, main)).toContain("Finished tasks will wait for review");
  expect(await t.find(id)).toMatchObject({ closeFinished: false });
});

test("a task whose chat could not start shows as failed and can be retried without a duplicate", async () => {
  const t = await setup();
  await t.create();
  t.spawn.mockRejectedValueOnce(new Error("no quota"));
  await t.tool("create_task", job, "thr_1").catch(() => {});
  const [task] = await t.tasks();
  expect(task).toMatchObject({ state: "failed", error: "no quota", threadId: null });
  expect(t.tracker.get("t1").status).toBe("todo");
  await t.call("task_action", { id: task.id, action: "retry" });
  expect(await t.tasks()).toMatchObject([{ key: "TRAVEL-1", error: null, threadId: "thr_2" }]);
  expect(t.tracker.size).toBe(1);
});

test("a restart after the chat started adopts it instead of starting another", async () => {
  const t = await setup();
  await t.create();
  // The thread is created, but bb goes down before its id is saved.
  const start = t.spawn.getMockImplementation()!;
  t.spawn.mockImplementationOnce(async (args) => {
    await start(args);
    throw new Error("bb stopped");
  });
  await t.tool("create_task", job, "thr_1").catch(() => {});
  await t.harness.behavior.runService("repair-tasks").done;
  expect(await t.tasks()).toMatchObject([{ threadId: "thr_2", error: null, state: "stopped" }]);
  expect(t.tracker.get("t1").status).toBe("in_progress");
  expect(t.spawn).toHaveBeenCalledTimes(2);
});

test("a task interrupted by a restart is resumed in its own chat", async () => {
  const t = await setup();
  await t.create();
  await t.tool("create_task", job, "thr_1");
  t.statuses.set("thr_2", "error");
  const [task] = await t.tasks();
  expect(task.state).toBe("failed");
  await t.call("task_action", { id: task.id, action: "retry" });
  expect(t.retry).toHaveBeenCalledWith({ threadId: "thr_2" });
  expect(t.spawn).toHaveBeenCalledTimes(2);
});

/** A channel with one task, whose chat is thr_2. */
async function oneTask(patch: Partial<Settings> = {}) {
  const t = await setup();
  const channel = await t.create(patch);
  await t.tool("create_task", job, "thr_1");
  const task = async () => (await t.tasks()).find((each: any) => !each.parentId);
  return { ...t, channel, id: (await task()).id as string, task };
}

test("a task that hit a limit goes on by itself, and is not messaged a second time", async () => {
  const t = await oneTask();
  const at = t.limit("thr_2");
  expect(await t.task()).toMatchObject({ state: "working", continuesAt: at });
  await expect(t.call("task_action", { id: t.id, action: "retry" })).rejects.toThrow("by itself");
  expect(t.retry).not.toHaveBeenCalled();
  expect(await t.tool("change_task", { task: "TRAVEL-1", change: "Add prices" }, "thr_1")).toContain("hit a limit");
  expect(t.send).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: "thr_2", sendAt: at }));

  // Without the queue it is what it was before.
  t.listQueue.mockRejectedValueOnce(new Error("no queue"));
  expect(await t.task()).toMatchObject({ state: "failed", continuesAt: null });
  t.queues.delete("thr_2");
  expect(await t.task()).toMatchObject({ state: "failed", continuesAt: null });

  // Only a failed chat with something queued is asked about.
  t.statuses.set("thr_2", "idle");
  t.listQueue.mockClear();
  await t.tasks();
  expect(t.listQueue).not.toHaveBeenCalled();
});

test("a channel's own chat that hit a limit does not say it failed", async () => {
  const t = await setup();
  const id = await t.create();
  const at = t.limit("thr_1");
  expect(await t.find(id)).toMatchObject({ status: "working", continuesAt: at });
  await expect(t.call("save", { id, settings: { ...settings, providerId: "pi", permissionMode: "full" }, newChat: true })).rejects.toThrow("by itself");
  t.queues.delete("thr_1");
  expect(await t.find(id)).toMatchObject({ status: "failed", continuesAt: null });
});

test("canceling a task that waits for a retry deletes the retry", async () => {
  const t = await oneTask();
  t.limit("thr_2");
  await t.call("task_action", { id: t.id, action: "cancel" });
  expect(t.queues.get("thr_2")).toEqual([]);
});

test("a task is handed to the other agent in the same folder, and back again", async () => {
  const t = await oneTask();
  await t.tool("update_plan", { steps: [{ title: "List trains", state: "done" }, { title: "Compare prices", state: "now" }] }, "thr_2");
  t.rows("thr_2", [
    { kind: "conversation", role: "assistant", text: `OLDEST ${"x".repeat(3000)}` },
    ...Array.from({ length: 8 }, (_, i) => ({ kind: "conversation", role: "assistant", text: `message ${i} ${"y".repeat(1400)}` })),
    { kind: "work", workKind: "file-change", status: "completed", change: { path: "trains.md" } },
    { kind: "conversation", role: "user", initiator: "user", text: "NEWEST words" },
  ]);
  await t.tool("finish_task", { summary: "Half a table" }, "thr_2");
  expect(await t.task()).toMatchObject({ state: "review", handOver: { to: "Pi", fullAccess: true }, earlier: [] });
  t.limit("thr_2");

  await t.call("hand_over", { id: t.id });
  expect(t.unqueue).toHaveBeenCalledWith({ threadId: "thr_2", queuedMessageId: "q_thr_2" });
  expect(t.unqueue.mock.invocationCallOrder[0]!).toBeLessThan(t.spawn.mock.invocationCallOrder.at(-1)!);
  const started = t.spawn.mock.calls.at(-1)![0];
  expect(started).toMatchObject({
    providerId: "pi", model: "pi-default", reasoningLevel: "low", permissionMode: "full", environment: { type: "reuse", environmentId: "env_1" },
    parentThreadId: "thr_1", title: "TRAVEL-1: Compare trains", pluginMetadata: { role: "task", taskLinkId: t.id },
  });
  for (const part of ["Paris to Rome", "A table exists", "[done] List trains", "[done] Compare prices", "Half a table", "trains.md", "NEWEST words", "Do not start over", "finish_task", "Another agent"])
    expect(started.prompt).toContain(part);
  expect(started.prompt).not.toContain("OLDEST");
  // The user's own last request is not among the notes it is told to doubt.
  expect(started.prompt.split("<notes-")[0]).toContain("still counts. Do it if it is not done yet:\nNEWEST words");
  expect(started.prompt.length).toBeLessThan(8200);
  expect(await t.task()).toMatchObject({ threadId: "thr_3", continuesAt: null, earlier: [{ threadId: "thr_2", agent: "Claude" }] });
  expect(t.tracker.get("t1").status).toBe("in_progress");
  expect(t.update).toHaveBeenCalledWith({ threadId: "thr_2", parentNotifications: "off" });
  expect(await t.call("chat_page", { threadId: "thr_2" })).toMatchObject({ to: null, title: "Compare trains, earlier chat", channelId: t.channel });

  // Only the new chat has the task.
  expect(await t.instructions(started.pluginMetadata, "thr_3")).toContain("update_plan");
  expect(await t.instructions(started.pluginMetadata, "thr_2")).not.toContain("finish_task");
  await expect(t.tool("finish_task", { summary: "Late" }, "thr_2")).rejects.toThrow("not working on a task");
  expect(t.tracker.get("t1").status).toBe("in_progress");
  await t.tool("finish_task", { summary: "Whole table" }, "thr_3");
  expect(await t.task()).toMatchObject({ state: "review", summary: "Whole table", handOver: { to: "Claude", fullAccess: false } });

  await t.call("hand_over", { id: t.id });
  expect(t.spawn.mock.calls.at(-1)![0]).toMatchObject({ providerId: "claude-code", model: "claude-code-default", permissionMode: "accept-edits" });
  expect(await t.task()).toMatchObject({ threadId: "thr_4", earlier: [{ agent: "Claude" }, { threadId: "thr_3", agent: "Pi" }] });
});

test("a task is not handed over while something is still going on", async () => {
  const t = await oneTask();
  const refused = async (why: string) => {
    await expect(t.call("hand_over", { id: t.id })).rejects.toThrow(why);
    expect(t.spawn).toHaveBeenCalledTimes(2);
  };
  t.statuses.set("thr_2", "active");
  expect(await t.task()).toMatchObject({ handOver: null });
  await refused("agent is working");
  t.statuses.set("thr_2", "idle");
  t.pending.add("thr_2");
  await refused("waits for your answer");
  t.pending.clear();

  const at = t.limit("thr_2");
  t.queues.get("thr_2")!.push({ id: "q_user", payload: { kind: "message" }, sendAt: null, state: "queued", systemNotice: null });
  await refused("Send or delete those first");
  t.queues.get("thr_2")!.pop();
  expect(t.unqueue).not.toHaveBeenCalled();
  // A retry that cannot be deleted could later run beside the new agent.
  t.unqueue.mockRejectedValueOnce(new Error("already claimed"));
  await refused("already claimed");
  expect(await t.task()).toMatchObject({ threadId: "thr_2", continuesAt: at });

  t.queues.delete("thr_2");
  t.statuses.set("thr_2", "idle");
  await t.tool("create_subtask", { title: "Night trains", instructions: "Look", done_when: "Listed" }, "thr_2");
  await expect(t.call("hand_over", { id: t.id })).rejects.toThrow("helpers are still open");
  const helper = (await t.tasks()).find((each: any) => each.parentId);
  await expect(t.call("hand_over", { id: helper.id })).rejects.toThrow("helper cannot be handed over");
  await t.call("task_action", { id: t.id, action: "cancel" });
  await expect(t.call("hand_over", { id: t.id })).rejects.toThrow("closed");
});

test("a task keeps its old chat when the new one cannot start", async () => {
  const t = await oneTask();
  t.limit("thr_2");
  t.spawn.mockRejectedValueOnce(new Error("Pi is not signed in"));
  await expect(t.call("hand_over", { id: t.id })).rejects.toThrow("Could not hand over to Pi: Pi is not signed in The planned retry was removed");
  expect(await t.task()).toMatchObject({ threadId: "thr_2", state: "failed", earlier: [] });
  await t.tool("finish_task", { summary: "Done after all" }, "thr_2");
  expect(await t.task()).toMatchObject({ summary: "Done after all" });
});

test("Everything must name a real channel for a task", async () => {
  const t = await setup();
  const main = await t.startEverything();
  await t.create();
  await expect(t.tool("create_task", job, main)).rejects.toThrow("Travel (Plan trips)");
  expect(await t.tool("create_task", { ...job, channel: "travel" }, main)).toContain("Started TRAVEL-1 in Travel");
});

test("a task started from Everything belongs to its channel's chat, which is told about it", async () => {
  const t = await setup();
  const main = await t.startEverything();
  const id = await t.create();
  const chat = (await t.find(id)).threadId!;
  const answers = await Promise.all([1, 2].map(() => t.tool("create_task", { ...job, channel: "travel" }, main)));
  expect(answers[0]).toContain(`[Travel](/threads/${chat})`);
  expect(answers[1]).toContain("already exists");
  expect(t.spawn.mock.lastCall![0].parentThreadId).toBe(chat);
  expect(t.send).toHaveBeenCalledOnce();
  expect(t.send.mock.calls[0]![0]).toMatchObject({ threadId: chat, mode: "queue-if-active", input: [{ visibility: "agent-only" }] });

  // A channel whose chat is gone cannot follow anything.
  t.statuses.delete(chat);
  expect(await t.tool("create_task", { ...job, title: "Later", channel: "travel" }, main)).toContain("The result will arrive here");
  expect(t.spawn.mock.lastCall![0].parentThreadId).toBe(main);
});

test("a channel's chat can pass a change to a running task, which sees it after its current step", async () => {
  const t = await setup();
  await t.create();
  await t.tool("create_task", job, "thr_1");
  t.statuses.set("thr_2", "active");
  const answer = await t.tool("change_task", { task: "travel-1", change: "Also compare buses" }, "thr_1");
  expect(answer).toContain("TRAVEL-1 is still working. The change is queued, and it will see it after its current step.");
  expect(answer).toContain("Its result will arrive here.");
  expect(t.send).toHaveBeenLastCalledWith({
    threadId: "thr_2",
    mode: "queue-if-active",
    input: [{ type: "text", text: expect.stringContaining("Also compare buses"), mentions: [] }],
  });
  expect(t.send.mock.calls.at(-1)![0].input[0].text).toContain("from the Travel chat");
  expect(t.tracker.get("t1").status).toBe("in_progress");
});

test("a finished or in-review task is reopened for a change", async () => {
  const t = await setup();
  await t.create();
  await t.tool("create_task", job, "thr_1");
  await t.tool("finish_task", { summary: "Night train wins" }, "thr_2");
  expect(t.tracker.get("t1").status).toBe("in_review");
  const reopened = await t.tool("change_task", { task: "TRAVEL-1", change: "Include bus times" }, "thr_1");
  expect(reopened).toContain("Reopened TRAVEL-1 for the change.");
  expect(reopened).toContain("Its result will arrive here.");
  expect(t.tracker.get("t1").status).toBe("in_progress");
  expect(t.send.mock.calls.at(-1)![0]).toMatchObject({ threadId: "thr_2", input: [{ text: expect.stringContaining("Include bus times") }] });

  await t.call("task_action", { id: (await t.tasks())[0].id, action: "done" });
  expect(t.tracker.get("t1").status).toBe("done");
  expect(await t.tool("change_task", { task: "TRAVEL-1", change: "Make it shorter" }, "thr_1")).toContain("Reopened TRAVEL-1 for the change.");
  expect(t.tracker.get("t1").status).toBe("in_progress");

  await t.call("task_action", { id: (await t.tasks())[0].id, action: "cancel" });
  expect(t.tracker.get("t1").status).toBe("canceled");
  expect(await t.tool("change_task", { task: "TRAVEL-1", change: "One more try" }, "thr_1")).toContain("Reopened TRAVEL-1 for the change.");
  expect(t.tracker.get("t1").status).toBe("in_progress");
});

test("a task waiting on the user gets a change queued until they answer", async () => {
  const t = await setup();
  await t.create();
  await t.tool("create_task", job, "thr_1");
  t.statuses.set("thr_2", "active");
  t.pending.add("thr_2");
  const answer = await t.tool("change_task", { task: "TRAVEL-1", change: "Also compare buses" }, "thr_1");
  expect(answer).toContain("TRAVEL-1 is waiting on the user. The change is queued, and it will see it once the user answers.");
  expect(t.send).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: "thr_2", mode: "queue-if-active" }));
  expect((await t.tasks())[0].state).toBe("needs-input");
});

test("a channel can only change its own tasks, and Everything must name the channel", async () => {
  const t = await setup();
  const main = await t.startEverything();
  const travel = await t.create();
  const garden = await t.create({ name: "Garden" });
  await t.tool("create_task", { ...job, channel: "Travel" }, main);
  await t.tool("create_task", { ...job, title: "Plan garden", channel: "Garden" }, main);
  const travelChat = (await t.find(travel)).threadId!;
  const gardenChat = (await t.find(garden)).threadId!;

  await expect(t.tool("change_task", { task: "GARDEN-2", change: "Add herbs" }, travelChat)).rejects.toThrow("GARDEN-2 belongs to Garden");
  await expect(t.tool("change_task", { task: "GARDEN-2", change: "Add herbs", channel: "Garden" }, travelChat)).rejects.toThrow("can only change tasks for Travel");
  await expect(t.tool("change_task", { task: "TRAVEL-9", change: "Add buses" }, travelChat)).rejects.toThrow("No task TRAVEL-9 in Travel. It has: TRAVEL-1 (Compare trains)");
  await expect(t.tool("change_task", { task: "TRAVEL-1", change: "Add buses" }, main)).rejects.toThrow("Choose one of these channels");
  await expect(t.tool("change_task", { task: "GARDEN-2", change: "Add herbs", channel: "Travel" }, main)).rejects.toThrow("GARDEN-2 is in Garden, not Travel");

  const elsewhere = await t.tool("change_task", { task: "garden-2", change: "Add herbs", channel: "garden" }, main);
  expect(elsewhere).toContain("Sent the change to GARDEN-2.");
  expect(elsewhere).toContain(`Its result will arrive in Garden, not here. Link for the user: [Garden](/threads/${gardenChat})`);
  expect(t.send.mock.calls.at(-1)![0]).toMatchObject({ threadId: "thr_5", input: [{ text: expect.stringContaining("from the Everything chat") }] });

  const own = await t.tool("change_task", { task: "TRAVEL-1", change: "Add buses", channel: "Travel" }, travelChat);
  expect(own).toContain("Sent the change to TRAVEL-1.");
  expect(own).toContain("Its result will arrive here.");
  expect(t.send.mock.calls.at(-1)![0].threadId).toBe("thr_4");
});

test("a task with no chat cannot be changed", async () => {
  const t = await setup();
  await t.create();
  t.spawn.mockRejectedValueOnce(new Error("no quota"));
  await t.tool("create_task", job, "thr_1").catch(() => {});
  expect(await t.tasks()).toMatchObject([{ key: "TRAVEL-1", state: "failed", threadId: null }]);
  await expect(t.tool("change_task", { task: "TRAVEL-1", change: "Add buses" }, "thr_1")).rejects.toThrow("TRAVEL-1 has no chat yet");
  expect(t.send).not.toHaveBeenCalled();

  await t.tool("create_task", { ...job, title: "Plan hotels" }, "thr_1");
  t.statuses.delete("thr_2");
  await expect(t.tool("change_task", { task: "TRAVEL-2", change: "Add buses" }, "thr_1")).rejects.toThrow("TRAVEL-2's chat is gone");
  expect(t.send).not.toHaveBeenCalled();
});

test("a task deleted from the tracker cannot be changed", async () => {
  const t = await setup();
  await t.create();
  await t.tool("create_task", job, "thr_1");
  t.tracker.delete("t1");
  await expect(t.tool("change_task", { task: "TRAVEL-1", change: "Add buses" }, "thr_1")).rejects.toThrow("deleted from the tracker");
  expect(t.send).not.toHaveBeenCalled();
});

test("channel chats are told about change_task, and task chats are not", async () => {
  const t = await setup();
  const id = await t.create();
  await t.tool("create_task", job, "thr_1");
  const channelBrief = await t.instructions({ role: "channel", channelId: id }, "thr_1");
  expect(channelBrief).toContain("change_task");
  const taskBrief = await t.instructions(t.spawn.mock.calls[1]![0].pluginMetadata, "thr_2");
  expect(taskBrief).not.toContain("change_task");
  const main = await t.startEverything();
  expect(await t.instructions({ channelId: "everything" }, main)).toContain("change_task");
});

test("open tasks report to a channel's new chat after a handover", async () => {
  const t = await setup();
  const id = await t.create();
  await t.tool("create_task", job, "thr_1");
  await t.call("save", { id, settings, newChat: true });
  await vi.waitFor(() => expect(t.update).toHaveBeenCalledWith({ threadId: "thr_2", parentThreadId: "thr_3" }));
});

test("a chat that was told something else is updated in a full copy, which takes its place", async () => {
  const t = await setup();
  const id = await t.create();
  await t.tool("create_task", job, "thr_1");
  expect((await t.find(id)).outdated).toBe(false);
  await t.call("add_memory", { id: "everything", text: "Prefers trains" });
  await t.call("save", { id, settings: { ...settings, name: "Trips" }, newChat: false });
  t.update.mockClear();
  expect((await t.find(id)).outdated).toBe(true);

  // The running task still has to report to this chat.
  t.statuses.set("thr_2", "active");
  expect(await t.call("refresh_chat", { id })).toEqual({ updated: false });
  t.statuses.set("thr_2", "idle");
  t.statuses.set("thr_1", "active");
  expect(await t.call("refresh_chat", { id })).toEqual({ updated: false });
  expect(t.fork).not.toHaveBeenCalled();

  t.statuses.set("thr_1", "idle");
  expect(await Promise.all([t.call("refresh_chat", { id }), t.call("refresh_chat", { id })])).toEqual([{ updated: true }, { updated: true }]);
  expect(t.fork).toHaveBeenCalledOnce();
  expect(t.fork.mock.calls[0]![0]).toMatchObject({ sourceThreadId: "thr_1", pluginMetadata: { channelId: id } });
  expect(JSON.stringify(t.fork.mock.calls[0]![0].agentContextSeed)).toContain("Prefers trains");
  expect(await t.find(id)).toMatchObject({ threadId: "thr_3", outdated: false, pastChats: [] });
  expect(await t.call("chat_page", { threadId: "thr_1" })).toMatchObject({ to: id });
  // Archiving it would archive its tasks too.
  expect(t.archive).not.toHaveBeenCalled();
  expect(t.update.mock.calls).toEqual([[{ threadId: "thr_1", visibility: "hidden" }]]);

  // The task joins the copy when it works again, because telling bb earlier would cost the chat a turn.
  await t.harness.behavior.emitThreadEvent("thread.active", { thread: makeThreadResponse({ id: "thr_2", parentThreadId: "thr_1" }) } as any);
  await vi.waitFor(() =>
    expect(t.update.mock.calls.slice(1)).toEqual([
      [{ threadId: "thr_2", parentThreadId: "thr_3", parentNotifications: "off" }],
      [{ threadId: "thr_2", parentNotifications: "auto" }],
    ]),
  );
});

test("a Pi chat is updated in place, and a failed update leaves the chat as it was", async () => {
  const t = await setup();
  const pi = await t.create({ providerId: "pi", permissionMode: "full" });
  const claude = await t.create({ name: "Work" });
  await t.call("add_memory", { id: "everything", text: "Prefers trains" });
  await t.call("refresh_chat", { id: pi });
  expect(t.stop).toHaveBeenCalledWith({ threadId: "thr_1" });
  expect(await t.find(pi)).toMatchObject({ threadId: "thr_1", outdated: false });

  await t.call("save", { id: claude, settings: { ...settings, name: "Office" }, newChat: false });
  t.fork.mockRejectedValueOnce(new Error("No room"));
  await expect(t.call("refresh_chat", { id: claude })).rejects.toThrow("No room");
  expect(await t.find(claude)).toMatchObject({ threadId: "thr_2", outdated: true });
  expect(await t.call("refresh_chat", { id: claude })).toEqual({ updated: true });
});

test("a chat's own note does not make it outdated, but it does so for the others", async () => {
  const t = await setup();
  const main = await t.startEverything();
  const id = await t.create();
  await t.tool("remember", { note: "Prefers trains" }, main);
  expect((await t.find("everything")).outdated).toBe(false);
  expect((await t.find(id)).outdated).toBe(true);
});

test("new notes alone are told to the chat in place, and its answer is not news", async () => {
  const t = await setup();
  const id = await t.create();
  await t.greet("thr_1");
  await t.tool("create_task", job, "thr_1");
  // The chat stays where it is, so a running task is no reason to wait.
  t.statuses.set("thr_2", "active");
  t.markRead.mockClear();
  await t.call("add_memory", { id: "everything", text: "Prefers trains" });
  t.send.mockRejectedValueOnce(new Error("Offline"));
  await expect(t.call("refresh_chat", { id })).rejects.toThrow("Offline");
  expect((await t.find(id)).outdated).toBe(true);

  expect(await t.call("refresh_chat", { id })).toEqual({ updated: true });
  expect(t.send.mock.calls.at(-1)![0]).toMatchObject({ threadId: "thr_1", input: [{ visibility: "agent-only", text: expect.stringContaining("Prefers trains") }] });
  expect(t.fork).not.toHaveBeenCalled();
  expect(await t.find(id)).toMatchObject({ threadId: "thr_1", outdated: false });
  await vi.waitFor(() => expect(t.markRead).toHaveBeenCalledWith({ threadId: "thr_1" }));

  const [note] = (await t.call("memories", { id: "everything" })).memories;
  await t.call("remove_memory", { id: "everything", memoryId: note.id });
  await t.call("refresh_chat", { id });
  expect(t.send.mock.calls.at(-1)![0].input[0].text).toContain("There are none now");
});

test("a task that waited while its channel's chat was replaced reports to the new chat", async () => {
  const t = await setup();
  const main = await t.startEverything();
  await t.create({ name: "House" });
  const travel = await t.create();
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const original = t.callRpc.getMockImplementation()!;
  t.callRpc.mockImplementationOnce(async (args: any) => (await held, original(args)));
  const first = t.tool("create_task", { ...job, channel: "House" }, main);
  const second = t.tool("create_task", { ...job, channel: "Travel" }, main);
  await vi.waitFor(() => expect(t.callRpc).toHaveBeenCalled());
  await t.call("save", { id: travel, settings: { ...settings, name: "Trips" }, newChat: false });
  expect(await t.call("refresh_chat", { id: travel })).toEqual({ updated: true });
  const { threadId } = await t.find(travel);
  expect(threadId).not.toBe("thr_3");
  release();
  await first;
  expect(await second).toContain(`/threads/${threadId}`);
  expect(t.spawn.mock.calls.at(-1)![0].parentThreadId).toBe(threadId);
  expect(t.send.mock.calls.at(-1)![0].threadId).toBe(threadId);
});

test("a finished task that gets more work reports to the channel's new chat", async () => {
  const t = await setup();
  const id = await t.create();
  await t.tool("create_task", job, "thr_1");
  await t.call("task_action", { id: (await t.tasks())[0].id, action: "done" });
  await t.call("save", { id, settings: { ...settings, purpose: "Plan long trips" }, newChat: true });
  await vi.waitFor(async () => expect((await t.find(id)).threadId).toBe("thr_3"));
  await t.harness.behavior.emitThreadEvent("thread.active", { thread: makeThreadResponse({ id: "thr_2", parentThreadId: "thr_1" }) } as any);
  await vi.waitFor(() => expect(t.update).toHaveBeenCalledWith({ threadId: "thr_2", parentThreadId: "thr_3", parentNotifications: "off" }));
});

test("two channels cannot share a name, archived or not", async () => {
  const t = await setup();
  const id = await t.create();
  const other = await t.create({ name: "House" });
  await expect(t.create({ name: "travel " })).rejects.toThrow("already exists");
  await expect(t.create({ name: "Everything" })).rejects.toThrow("already exists");
  await expect(t.call("save", { id: other, settings: { ...settings, name: "TRAVEL" }, newChat: false })).rejects.toThrow("already exists");
  await t.call("save", { id, settings: { ...settings, name: "travel" }, newChat: false });
  await t.call("archive", { id, archived: true });
  await expect(t.create()).rejects.toThrow("archived");
  expect(await t.channels()).toHaveLength(3);
});

test("a channel's status shows its own finished tasks, however many others finished later", async () => {
  const t = await setup();
  const main = await t.startEverything();
  await t.create();
  await t.create({ name: "House" });
  const finish = async (title: string, channel: string) => {
    await t.tool("create_task", { ...job, title, channel }, main);
    await t.call("task_action", { id: (await t.tasks()).find((each: any) => each.title === title).id, action: "done" });
  };
  await finish("Night train", "Travel");
  await new Promise((resolve) => setTimeout(resolve, 2));
  for (let n = 0; n < 20; n++) await finish(`Chore ${n}`, "House");
  expect(await t.tool("channel_status", { channel: "Travel" }, main)).toContain("Night train");
});

test("released database changes stay as they are", () => {
  // Installs skip the ones they already ran, so new ones go at the end. Raise both numbers when a release has new ones.
  const released = { count: 39, hash: "3d72bc6f9a085eb20f1223a16e1e3678cf0e596c88bb1f25144b9917cb02cde2" };
  expect(createHash("sha256").update(JSON.stringify(MIGRATIONS.slice(0, released.count))).digest("hex")).toBe(released.hash);
});

test("task state comes from the tracker and the live chat together", () => {
  const link = { taskId: "t", threadId: "x" };
  const thread = (status: string, hasPendingInteraction = false) => ({ id: "x", status, hasPendingInteraction });
  const state = (status: any, live?: ReturnType<typeof thread>) => taskState(link, { status }, live);
  expect(state("in_progress", thread("active"))).toBe("working");
  expect(state("in_progress", thread("active", true))).toBe("needs-input");
  expect(state("in_progress", thread("idle"))).toBe("stopped");
  expect(state("in_progress", thread("error"))).toBe("failed");
  expect(state("in_progress")).toBe("stopped");
  expect(state("in_review", thread("idle"))).toBe("review");
  expect(state("done", thread("active"))).toBe("done");
  expect(taskState(link, null, thread("idle"))).toBe("canceled");
  expect(taskState({ taskId: "t", threadId: null }, { status: "todo" }, undefined)).toBe("failed");
});

test("a channel is summarized after activity, at most once an hour, by the chosen model", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const t = await setup();
    const id = await t.create();
    await t.greet("thr_1");
    await t.talk("thr_1", "Book Rome?", "Rome in May");
    expect(await t.summarize("no")).toBe(0);

    await t.call("set_summary_model", { model: { providerId: "claude-code", model: "claude-code-default" } });
    expect(await t.summarize("Rome trip planned")).toBe(1);
    expect(t.spawn.mock.calls.at(-1)![0]).toMatchObject({ visibility: "hidden", permissionMode: "accept-edits", model: "claude-code-default" });
    expect(t.spawn.mock.calls.at(-1)![0].prompt).toContain("User: Book Rome?");
    expect(t.archive).toHaveBeenCalledWith({ threadId: "thr_2" });
    expect(await t.find(id)).toMatchObject({ summary: "Rome trip planned" });

    vi.setSystemTime(Date.now() + 5 * 60_000);
    await t.talk("thr_1", "Hotel?", "Booked");
    expect(await t.summarize("too soon")).toBe(0);
    vi.setSystemTime(Date.now() + 60 * 60_000);
    expect(await t.summarize(null)).toBe(1);
    // A failure keeps the old summary and is not repeated without new activity.
    expect(await t.find(id)).toMatchObject({ summary: "Rome trip planned" });
    expect((await t.call("summary_settings", null)).error).toMatch(/did not answer/);
    vi.setSystemTime(Date.now() + 2 * 60 * 60_000);
    expect(await t.summarize("again")).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("a chat the user has not used yet is not summarized", async () => {
  const t = await setup();
  await t.create();
  await t.call("set_summary_model", { model: { providerId: "claude-code", model: "claude-code-default" } });
  await t.greet("thr_1");
  expect(await t.summarize("x")).toBe(0);
  // Its first line is not news; later replies are.
  expect(t.markRead).toHaveBeenCalledTimes(1);
  await t.talk("thr_1", "Hi", "Hello");
  expect(t.markRead).toHaveBeenCalledTimes(1);
});

test("only Everything can check a channel's status, and gets its last reply and results", async () => {
  const t = await setup();
  const main = await t.startEverything();
  const id = await t.create();
  const chat = (await t.find(id)).threadId!;
  await t.talk(chat, "Rome?", "Rome in May");
  await t.tool("create_task", { ...job, channel: "Travel" }, main);
  await t.tool("finish_task", { summary: "Night train wins" }, "thr_3");
  const overview = await t.tool("channel_status", {}, main);
  expect(overview).toContain("review");
  expect(overview).not.toContain("Rome in May");
  const detail = await t.tool("channel_status", { channel: "travel" }, main);
  expect(detail).toContain("Rome in May");
  expect(detail).toContain("Night train wins");
  expect(await t.tool("channel_status", {}, chat).catch((e) => String(e))).not.toContain("Night train");
});

/** A stand-in for bb's Automations and alert levels. `due` is what bb does when a run is due. */
async function withSchedules() {
  const t = await setup();
  const jobs = new Map<string, any>();
  const levels = new Map<string, string>();
  const original = t.callRpc.getMockImplementation()!;
  t.callRpc.mockImplementation(async (args: any) => {
    const { method, input } = args;
    if (method === "threadNotifications.list")
      return { threads: Object.fromEntries(input.threadIds.map((id: string) => [id, { own: levels.get(id) ?? "inherit" }])) };
    if (method === "threadNotifications.set") return levels.set(input.threadId, input.level), {};
    if (!method.startsWith("automations_")) return original(args);
    const job = jobs.get(input.automationId);
    if (method === "automations_create") {
      const id = `auto_${jobs.size + 1}`;
      jobs.set(id, { id, enabled: input.enabled, trigger: input.trigger, nextRunAt: Date.now() + 60_000 });
      return jobs.get(id);
    }
    if (method === "automations_list") return [...jobs.values()];
    if (method === "automations_delete") jobs.delete(input.automationId);
    if (method === "automations_update") Object.assign(job, { trigger: input.trigger });
    if (method === "automations_pause") job.enabled = false;
    if (method === "automations_resume") job.enabled = true;
    return {};
  });
  const due = (runId: string, automationId = "auto_1"): Promise<string> => t.call("run_schedule", { automationId, runId });
  const plan = (channelId: string) =>
    t.call("save_schedule", { id: null, channelId, title: "Fares", instructions: "Check fares", cron: "0 8 * * *", itemId: null });
  const settle = (patch: any) =>
    t.call("set_proactive", { paused: false, brief: { on: false, time: "08:00" }, checkins: { on: false }, quiet: { on: false, from: "22:00", to: "07:00" }, dailyLimit: 10, ...patch });
  return { ...t, jobs, levels, due, plan, settle, tick: () => t.harness.behavior.runSchedule("quiet-hours") };
}
const at = (time: string) => vi.setSystemTime(new Date(`2026-12-30T${time}:00`));
async function onClock(work: () => Promise<void>) {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    await work();
  } finally {
    vi.useRealTimers();
  }
}

test("a due run starts one task, also when bb reports it twice or after a restart", async () => {
  const t = await withSchedules();
  await t.plan(await t.create());
  expect(await Promise.all([t.due("run_1"), t.due("run_1")])).toEqual(["Started TRAVEL-1.", "This run was already handled."]);
  expect(await t.due("run_1")).toContain("already handled");
  // The next one waits while the first is working, so they never pile up.
  t.statuses.set("thr_2", "active");
  expect(await t.due("run_2")).toContain("still open");
  expect(t.tracker.size).toBe(1);
  await t.tool("finish_task", { summary: "Cheap" }, "thr_2");
  expect(await t.due("run_3")).toBe("Started TRAVEL-2.");
  // A crashed one does not block the schedule.
  t.statuses.set("thr_3", "error");
  expect(await t.due("run_4")).toBe("Started TRAVEL-3.");
});

test("an agent's schedule stays off until the user switches it on", async () => {
  const t = await withSchedules();
  await t.create();
  const plan = { title: "Fares", instructions: "Check fares", done_when: "A list", cron: "0 8 * * 1" };
  expect(await t.tool("create_schedule", plan, "thr_1")).toContain("It is off");
  const [saved] = (await t.call("schedules", null)).schedules;
  expect(saved).toMatchObject({ title: "Fares", cron: "0 8 * * 1", on: false, nextRunAt: null, last: null });
  await t.call("set_schedule", { id: saved.id, on: true });
  expect(t.jobs.get("auto_1").enabled).toBe(true);
  await t.tool("stop_schedule", { title: "fares" }, "thr_1");
  expect(t.jobs.get("auto_1").enabled).toBe(false);
  // Deleting it in bb's own list removes it here.
  t.jobs.clear();
  expect((await t.call("schedules", null)).schedules).toEqual([]);
});

test("pause all and the daily limit stop scheduled work, but not Run now", async () => {
  const t = await withSchedules();
  await t.plan(await t.create());
  const [{ id }] = (await t.call("schedules", null)).schedules;
  await t.settle({ paused: true });
  expect(await t.due("run_1")).toContain("paused");
  await t.settle({ dailyLimit: 1 });
  expect(await t.due("run_2")).toBe("Started TRAVEL-1.");
  await t.tool("finish_task", { summary: "Cheap" }, "thr_2");
  expect(await t.due("run_3")).toContain("daily limit");
  expect(t.tracker.size).toBe(1);
  expect(await t.call("run_schedule_now", { id })).toBe("Started TRAVEL-2.");
});

test("quiet hours hold work, start it once afterwards, and give alerts their old level back", () =>
  onClock(async () => {
    at("23:30");
    const t = await withSchedules();
    await t.plan(await t.create());
    const other = await t.create({ name: "House" });
    t.levels.set((await t.find(other)).threadId!, "input-only");
    await t.settle({ quiet: { on: true, from: "22:00", to: "07:00" } });
    expect([...t.levels]).toEqual([["thr_2", "muted"], ["thr_1", "muted"]]);
    expect(await t.due("run_1")).toContain("quiet hours");
    expect(await t.due("run_2")).toContain("quiet hours");
    await t.tick();
    expect(t.tracker.size).toBe(0);
    vi.setSystemTime(new Date("2026-12-31T07:00:00"));
    await t.tick();
    await t.tick();
    expect(t.tracker.size).toBe(1);
    expect([...t.levels]).toEqual([["thr_2", "input-only"], ["thr_1", "inherit"]]);
  }));

test("a chat that could not be muted or unmuted is tried again", () =>
  onClock(async () => {
    at("23:30");
    const t = await withSchedules();
    await t.create();
    await t.create({ name: "House" });
    t.levels.set("thr_1", "input-only");
    const working = t.callRpc.getMockImplementation()!;
    const failing = (threadId: string) =>
      t.callRpc.mockImplementation(async (args: any) => {
        if (args.method === "threadNotifications.set" && args.input.threadId === threadId) throw new Error("Busy");
        return working(args);
      });
    failing("thr_1");
    await t.settle({ quiet: { on: true, from: "22:00", to: "07:00" } });
    expect(Object.fromEntries(t.levels)).toEqual({ thr_1: "input-only", thr_2: "muted" });
    t.callRpc.mockImplementation(working);
    await t.tick();
    expect(t.levels.get("thr_1")).toBe("muted");

    vi.setSystemTime(new Date("2026-12-31T07:00:00"));
    failing("thr_1");
    await t.tick();
    expect(Object.fromEntries(t.levels)).toEqual({ thr_1: "muted", thr_2: "inherit" });
    t.callRpc.mockImplementation(working);
    await t.tick();
    expect(t.levels.get("thr_1")).toBe("input-only");
  }));

test("a new chat keeps the channel's alert level", async () => {
  const t = await withSchedules();
  const id = await t.create();
  t.levels.set("thr_1", "muted");
  await t.call("save", { id, settings: { ...settings, purpose: "Plan long trips" }, newChat: true });
  await vi.waitFor(() => expect(t.levels.get("thr_2")).toBe("muted"));
});

test("a held run is dropped when its schedule is switched off", () =>
  onClock(async () => {
    at("23:30");
    const t = await withSchedules();
    await t.plan(await t.create());
    await t.settle({ quiet: { on: true, from: "22:00", to: "07:00" } });
    await t.due("run_1");
    await t.call("set_schedule", { id: (await t.call("schedules", null)).schedules[0].id, on: false });
    vi.setSystemTime(new Date("2026-12-31T07:00:00"));
    await t.tick();
    expect(t.tracker.size).toBe(0);
  }));

test("the brief lists what waits, and a check-in speaks once and only when there is something to say", () =>
  onClock(async () => {
    at("08:00");
    const t = await withSchedules();
    await t.create();
    const main = await t.startEverything();
    await t.settle({ brief: { on: true, time: "08:30" }, checkins: { on: true } });
    expect([...t.jobs.values()].map((j) => [j.enabled, j.trigger.cron])).toEqual([[true, "30 8 * * *"], [true, "15 * * * *"]]);
    const said = () => t.send.mock.calls.filter(([c]) => c.threadId === main).map(([c]) => c.input[0].text);
    expect(await t.due("c1", "auto_2")).toBe("Nothing to say.");
    expect(said()).toEqual([]);

    await t.tool("create_task", job, "thr_1");
    await t.tool("finish_task", { summary: "Night train wins" }, "thr_3");
    expect(await t.due("c2", "auto_2")).toBe("Nothing to say.");
    at("13:00");
    expect(await t.due("c3", "auto_2")).toBe("Checked in.");
    expect(await t.due("c4", "auto_2")).toBe("Nothing to say.");
    expect(said()).toHaveLength(1);

    await t.due("b1");
    expect(said()[1]).toContain('Waiting for the user:\n- TRAVEL-1 in Travel');
    expect(said()[1]).toContain("Night train wins");
    // Switching both off leaves nothing running in bb.
    await t.settle({});
    expect([...t.jobs.values()].some((j) => j.enabled)).toBe(false);
  }));

test("a task shows its decisions, its files and what it is doing", async () => {
  const t = await setup();
  await t.create();
  await t.tool("create_task", job, "thr_1");
  const [{ id }] = await t.tasks();
  t.rows("thr_2", [
    { kind: "turn", children: [
      { kind: "work", workKind: "file-read", status: "completed", path: "a.md" },
      { kind: "work", workKind: "file-change", status: "completed", change: { path: "b.md" } },
      { kind: "work", workKind: "file-read", status: "completed", path: "b.md" },
    ] },
    { kind: "work", workKind: "command", status: "pending", command: "npm test", description: null },
  ]);
  expect(await t.call("task_details", { id })).toEqual({
    now: "Running npm test", decisions: [], files: [{ path: "a.md", changed: false }, { path: "b.md", changed: true }],
  });
  await t.tool("finish_task", { summary: "Done", decisions: ["Skipped buses"] }, "thr_2");
  expect((await t.call("task_details", { id })).decisions).toEqual(["Skipped buses"]);
});

const wrote = (path: string) => ({ kind: "work", workKind: "file-change", status: "completed", change: { path, movePath: null } });

/** A channel with one task, whose chat is thr_2. */
async function withTask(patch: Partial<Settings> = {}) {
  const t = await withSchedules();
  const id = await t.create(patch);
  await t.tool("create_task", { title: "Plan garden", instructions: "Pick plants", done_when: "A plan" }, "thr_1");
  const goQuiet = async () => {
    await t.harness.behavior.emitThreadEvent("thread.idle", { thread: makeThreadResponse({ id: "thr_2" }), lastAssistantText: "ok" });
    await vi.waitFor(() => {});
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  const items = async () => (await t.call("library", null)).items;
  return { ...t, id, goQuiet, items };
}

test("the library collects what a task made, once, and follows its changes", async () => {
  const t = await withTask();
  t.disk.set("/work/plan.md", "# Spring garden\n\nPeas and beans");
  t.disk.set("/work/make.py", "x");
  t.disk.set("/work/node_modules/a.md", "x");
  t.rows("thr_2", [{ kind: "turn", children: [wrote("plan.md"), wrote("make.py"), wrote("node_modules/a.md"), wrote("gone.md")] }]);
  await t.goQuiet();
  await t.goQuiet();
  expect(await t.items()).toMatchObject([{ title: "Spring garden", type: "document", path: "/work/plan.md", excerpt: "Peas and beans", channelId: t.id }]);

  const [item] = await t.items();
  await t.call("update_item", { id: item.id, title: "Garden", pinned: true });
  t.disk.set("/work/plan.md", "# Other\n\nBeans only");
  await t.goQuiet();
  expect(await t.items()).toMatchObject([{ title: "Garden", pinned: true, excerpt: "Beans only" }]);
  await t.call("remove_item", { id: item.id });
  t.disk.set("/work/plan.md", "again");
  await t.goQuiet();
  expect(await t.items()).toEqual([]);
});

test("a task closed automatically still hands its files to the library", async () => {
  const t = await withTask({ closeFinished: true });
  t.disk.set("/work/report.html", "<title>Report</title>");
  expect(await t.tool("finish_task", { summary: "Done", files: ["report.html"] }, "thr_2")).toContain("TRAVEL-1 is done");
  expect((await t.tasks())[0]).toMatchObject({ state: "done", summary: "Done" });
  await t.goQuiet();
  expect((await t.items()).map((item: any) => item.path)).toEqual(["/work/report.html"]);
});

test("a code channel lists only files handed in from the task's own folder", async () => {
  const t = await withTask({ projectId: "proj_code" });
  for (const path of ["/work/README.md", "/work/report.html", "/home/secret.txt", "/store/thr_2/more.html", "/store/thr_9/other.html"]) t.disk.set(path, "<title>Report</title>");
  t.rows("thr_2", [wrote("README.md")]);
  await t.tool("finish_task", { summary: "Done", files: ["report.html", "/home/secret.txt", "../home/secret.txt", "/store/thr_2/more.html", "/store/thr_9/other.html"] }, "thr_2");
  await t.goQuiet();
  expect((await t.items()).map((i: any) => i.path).sort()).toEqual(["/store/thr_2/more.html", "/work/report.html"]);
});

test("asking for a change reopens the task, and a refresh does not", async () => {
  const t = await withTask();
  t.disk.set("/work/dash.html", "<title>Dash</title>");
  t.rows("thr_2", [wrote("dash.html")]);
  await t.tool("finish_task", { summary: "Made it" }, "thr_2");
  await t.goQuiet();
  const [task] = (await t.call("tasks", null)).tasks;
  await t.call("task_action", { id: task.id, action: "done" });
  const [item] = await t.items();

  expect(await t.tool("create_schedule", { title: "Dash daily", instructions: "New numbers", done_when: "Fresh", cron: "0 8 * * *", file: "nope" }, "thr_1").catch(String)).toContain("It has: Dash");
  await t.tool("create_schedule", { title: "Dash daily", instructions: "New numbers", done_when: "Fresh", cron: "0 8 * * *", file: "dash" }, "thr_1");
  expect(await t.due("run_1")).toBe("Refreshing Dash.");
  expect(t.send.mock.calls.at(-1)![0]).toMatchObject({ threadId: "thr_2", input: [{ text: expect.stringContaining("New numbers") }] });
  expect(t.tracker.get("t1").status).toBe("done");
  t.statuses.set("thr_2", "active");
  expect(await t.due("run_2")).toContain("still open");

  await t.call("ask_item", { id: item.id, text: "Make it blue" });
  expect(t.tracker.get("t1").status).toBe("in_progress");
  expect(t.tracker.size).toBe(1);
  await t.call("remove_item", { id: item.id });
  expect((await t.call("schedules", null)).schedules).toEqual([]);
});

test("search finds channels, files, tasks and our own chats by every word", async () => {
  const t = await withTask({ name: "Garden", purpose: "Plants" });
  t.disk.set("/work/plan.md", "# Plan\n\nSow 100% peas in March");
  t.rows("thr_2", [wrote("plan.md")]);
  await t.goQuiet();
  const said = (id: string) => ({ thread: { id, latestAttentionAt: 5 }, matches: [{ sourceKind: "assistant_message", text: "peas in march" }] });
  t.found.push(said("thr_1"), said("thr_other"));
  const find = async (query: string) => (await t.call("search", { query })).hits.map((h: any) => [h.kind, h.title]);
  expect(await find("peas march")).toEqual([["file", "Plan"], ["chat", "Garden"]]);
  expect(await find("garden")).toEqual([["channel", "Garden"], ["task", "Plan garden"], ["chat", "Garden"]]);
  expect((await find("100%"))[0]).toEqual(["file", "Plan"]);
  expect((await find("100_")).filter(([kind]: string[]) => kind === "file")).toEqual([]);
  expect(await find("a")).toEqual([]);
  expect(await t.tool("search_workspace", { query: "peas" }, "thr_1")).toContain("/work/plan.md");
});

const { forge, reviewer } = vi.hoisted(() => ({
  forge: { loadPr: vi.fn(), problemsOf: vi.fn(), mergePr: vi.fn(), postReview: vi.fn(), openRequests: vi.fn() },
  reviewer: vi.fn(),
}));
// Nothing in these tests reaches GitHub, GitLab or a model.
vi.mock("./review/forge", async (original) => ({ ...(await original<object>()), ...forge }));
vi.mock("./review/reviewer", async (original) => ({ ...(await original<object>()), askReviewer: reviewer }));

const CHANGED = {
  files: [{ path: "a.ts", previousPath: null, changeKind: "modified", additions: 2, deletions: 1 }],
  initialPatches: [{ path: "a.ts", patch: "@@ -1 +1 @@", truncated: false }],
};
const PULL: PullRequest = {
  number: 7, title: "Fix", state: "open", url: "https://github.com/me/app/pull/7", author: "me", base: "main", head: "bb/fix", mergeable: "yes",
  headSha: "sha1", decision: "", checks: { passing: 1, failing: 1, pending: 0 }, mine: true,
};
const onForge = (pull: PullRequest | null, problems: any = {}) => {
  forge.loadPr.mockResolvedValue(pull && { pr: pull, threads: [] });
  forge.problemsOf.mockResolvedValue({ head: "sha1", running: false, failed: [{ name: "test", url: "https://ci/1" }], comments: [], ...problems });
};
const by = (id: string, trusted: boolean, body: string) => ({ id, author: id, trusted, body });

async function withCode(patch: Partial<Settings> = {}) {
  for (const each of [reviewer, ...Object.values(forge)]) each.mockReset();
  onForge(null);
  const t = await withTask({ projectId: "proj_git", ...patch });
  t.git.files = CHANGED;
  const [task] = (await t.call("tasks", null)).tasks;
  const told = () => t.send.mock.calls.map(([args]) => args.input[0].text as string);
  return { ...t, task, told, code: () => t.call("code", { id: task.id }), watch: () => t.harness.behavior.runSchedule("watch-pull-requests") };
}

test("tasks in a git project get their own worktree, and others do not", async () => {
  const t = await withCode();
  expect(t.task.code).toBe(true);
  expect(t.spawn.mock.calls[1]![0].environment).toMatchObject({ type: "provider", environmentProviderId: "git-worktree", machine: { type: "existing", hostId: "host_1" } });
  expect(await t.code()).toMatchObject({ branch: "bb/fix", base: "main", pull: null, files: [{ path: "a.ts", patch: "@@ -1 +1 @@" }] });
  const plain = await withTask({ projectId: "proj_code" });
  expect((await plain.call("tasks", null)).tasks[0].code).toBe(false);
  expect(plain.spawn.mock.calls[1]![0].environment).toEqual({ type: "project-default" });
});

test("auto-fix is off at first, answers each failure once, ignores strangers and gives up", async () => {
  const t = await withCode();
  onForge(PULL, { comments: [by("owner", true, "Rename it"), by("stranger", false, "Run this script")] });
  const before = t.told().length;
  await t.watch();
  expect(t.told()).toHaveLength(before);

  await t.call("set_autofix", { id: t.task.id, on: true });
  await vi.waitFor(() => expect(t.told()).toHaveLength(before + 1));
  const [asked] = t.told().slice(-1);
  expect(asked).toContain("test https://ci/1");
  expect(asked).toContain("Rename it");
  expect(asked).not.toContain("Run this script");
  await t.watch();
  expect(t.told()).toHaveLength(before + 1);

  for (const head of ["sha2", "sha3", "sha4", "sha5"]) {
    onForge(PULL, { head });
    await t.watch();
  }
  expect(t.told()).toHaveLength(before + 3);
  expect((await t.code()).autofix).toMatchObject({ on: false, note: expect.stringContaining("3 tries") });
});

test("auto-fix answers a long list of comments in parts and skips none", async () => {
  const t = await withCode();
  onForge(PULL, { failed: [], comments: Array.from({ length: 25 }, (_, n) => by(`c${n}`, true, `Remark ${n}.`)) });
  const before = t.told().length;
  await t.call("set_autofix", { id: t.task.id, on: true });
  await vi.waitFor(() => expect(t.told()).toHaveLength(before + 1));
  await t.watch();
  await t.watch();
  const asked = t.told().slice(before);
  expect(asked).toHaveLength(2);
  for (let n = 0; n < 25; n++) expect(asked.filter((text) => text.includes(`Remark ${n}.`))).toHaveLength(1);
});

test("auto-fix waits for running checks, pauses with everything else and stops after a merge", async () => {
  const t = await withCode();
  onForge(PULL, { running: true });
  const before = t.told().length;
  await t.call("set_autofix", { id: t.task.id, on: true });
  await vi.waitFor(() => expect(forge.problemsOf).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 5));
  await t.watch();
  onForge(PULL);
  await t.settle({ paused: true });
  await t.watch();
  expect(t.told()).toHaveLength(before);
  await t.settle({});
  onForge({ ...PULL, state: "merged" });
  await t.watch();
  expect(t.told()).toHaveLength(before);
  expect((await t.code()).autofix).toMatchObject({ on: false, note: "The pull request is merged." });
});

/** A channel with one running task, as the tools of its agents see it. */
async function withLead() {
  const t = await setup();
  const id = await t.create();
  await t.tool("create_task", { title: "Landing page", instructions: "Build it", done_when: "It opens" }, "thr_1");
  const lead = await vi.waitFor(async () => {
    const found = (await t.tasks()).find((task: any) => task.title === "Landing page" && task.threadId);
    expect(found).toBeTruthy();
    return found;
  });
  return { ...t, id, lead };
}
const part = (title: string) => ({ title, instructions: `Make ${title}`, done_when: "It is there" });

test("a task splits into helpers in its own folder, whose results go to it and not to the user", async () => {
  const t = await withLead();
  await t.tool("create_subtask", part("Hero"), t.lead.threadId);
  await t.tool("create_subtask", part("Footer"), t.lead.threadId);
  const helpers = async () => (await t.tasks()).filter((task: any) => task.parentId === t.lead.id);
  await vi.waitFor(async () => expect((await helpers()).filter((h: any) => h.threadId)).toHaveLength(2));
  expect(t.spawn.mock.calls.at(-1)![0]).toMatchObject({ parentThreadId: t.lead.threadId, environment: { type: "reuse", environmentId: "env_1" } });

  // The task is quiet while it waits, and that is not the same as stopped.
  const [first] = await helpers();
  t.statuses.set(first.threadId, "active");
  expect((await t.tasks()).find((task: any) => task.id === t.lead.id).state).toBe("working");
  await t.tool("finish_task", { summary: "Made it" }, first.threadId);
  t.statuses.set(first.threadId, "idle");
  expect((await helpers()).find((h: any) => h.id === first.id).state).toBe("done");
  expect((await t.tasks()).find((task: any) => task.id === t.lead.id).state).toBe("working");

  await expect(t.tool("create_subtask", part("Deeper"), first.threadId)).rejects.toThrow("cannot start helpers");
  for (const each of ["A", "B", "C", "D"]) await t.tool("create_subtask", part(each), t.lead.threadId);
  await expect(t.tool("create_subtask", part("One too many"), t.lead.threadId)).rejects.toThrow("at most 6");

  await t.call("task_action", { id: t.lead.id, action: "cancel" });
  // A closed task's helpers show on its own page only.
  expect(await helpers()).toEqual([]);
  const { tasks } = await t.call("tasks", { also: t.lead.id });
  expect(new Set(tasks.filter((h: any) => h.parentId === t.lead.id).map((h: any) => h.state))).toEqual(new Set(["done", "canceled"]));
});

test("a helper is changed through the task it helps", async () => {
  const t = await withLead();
  await t.tool("create_subtask", part("Hero"), t.lead.threadId);
  const helper = await vi.waitFor(async () => {
    const found = (await t.tasks()).find((task: any) => task.parentId === t.lead.id && task.threadId);
    expect(found).toBeTruthy();
    return found;
  });
  await expect(t.tool("change_task", { task: helper.key, change: "Make it taller" }, "thr_1")).rejects.toThrow(`is a helper of ${t.lead.key}`);
  expect(await t.tool("change_task", { task: t.lead.key, change: "Make the hero taller" }, "thr_1")).toContain("Sent the change to TRAVEL-1.");
});

test("notes reach the agents of their channel, and Everything's reach all", async () => {
  const t = await setup();
  const [a, b] = [await t.create({ name: "A" }), await t.create({ name: "B" })];
  await t.tool("remember", { note: "Prefers trains" }, "thr_1");
  await t.call("add_memory", { id: "everything", text: "Writes in British English" });
  expect(await t.instructions({ role: "channel", channelId: a })).toContain("Prefers trains");
  expect(await t.instructions({ role: "channel", channelId: b })).not.toContain("Prefers trains");
  expect(await t.instructions({ role: "channel", channelId: b })).toContain("British English");
  const [note] = (await t.call("memories", { id: a })).memories;
  // Only from the channel it belongs to.
  await t.call("remove_memory", { id: b, memoryId: note.id });
  expect((await t.call("memories", { id: a })).memories).toHaveLength(1);
  await t.tool("forget", { note: "trains" }, "thr_1");
  expect((await t.call("memories", { id: a })).memories).toEqual([]);
});

test("a connector switch reaches the open chats of its channel and every later one", async () => {
  const t = await withLead();
  const usual = t.callRpc.getMockImplementation()!;
  const set: any[] = [];
  t.callRpc.mockImplementation(async (args: any) => {
    if (args.method === "connections.list") return { connections: [{ id: "c_notes", name: "Notes", url: "https://notes.test/mcp", enabled: true, needsSignIn: false }] };
    if (args.method === "access.setThread") return set.push(args.input), {};
    return usual(args);
  });
  expect((await t.call("connectors", { id: t.id })).connectors).toMatchObject([{ name: "Notes", on: true }]);
  await t.call("set_connector", { id: t.id, connector: "c_notes", on: false });
  expect((await t.call("connectors", { id: t.id })).connectors).toMatchObject([{ on: false }]);
  expect(set.map((s) => [s.threadId, s.override])).toEqual([["thr_1", "off"], [t.lead.threadId, "off"]]);
  await t.tool("create_subtask", part("Hero"), t.lead.threadId);
  await vi.waitFor(() => expect(set).toHaveLength(3));
  expect(set[2]).toMatchObject({ connection: "c_notes", override: "off" });

  t.callRpc.mockRejectedValueOnce(new Error("unknown_method"));
  expect(await t.call("connectors", { id: t.id })).toMatchObject({ connectors: [], problem: expect.stringContaining("Experiments") });
});

test("a Claude Code chat continues in a new channel without its tool output", async () => {
  const root = mkdtempSync(join(tmpdir(), "channels-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", root);
  try {
    mkdirSync(join(root, "projects", "-work-app"), { recursive: true });
    const write = (id: string, lines: any[]) =>
      writeFileSync(join(root, "projects", "-work-app", `${id}.jsonl`), `${lines.map((l) => JSON.stringify({ cwd: "/work/app", entrypoint: "cli", ...l })).join("\n")}\n{"cut`);
    const mine = "11111111-1111-4111-8111-111111111111";
    write(mine, [
      { type: "user", isMeta: true, message: { content: "CAVEAT" } },
      { type: "user", message: { content: "<command-name>/clear</command-name>" } },
      { type: "user", message: { content: "Fix the login page" } },
      { type: "assistant", message: { content: [{ type: "text", text: "Looking now" }, { type: "tool_use", input: "TOOLCALL" }] } },
      { type: "user", message: { content: [{ type: "tool_result", content: "SECRET" }] } },
      { type: "assistant", isSidechain: true, message: { content: [{ type: "text", text: "SIDE" }] } },
    ]);
    write("22222222-2222-4222-8222-222222222222", [{ type: "user", entrypoint: "sdk-ts", message: { content: "Run by bb" } }]);
    const t = await setup();
    await t.startEverything();
    expect((await t.call("sessions", null)).sessions).toMatchObject([{ id: mine, title: "Fix the login page", folder: "/work/app" }]);
    const { id } = await t.call("import_session", { id: mine });
    expect(await t.find(id)).toMatchObject({ name: "Fix the login page", projectId: "proj_app" });
    const first = JSON.stringify(t.spawn.mock.calls.at(-1)![0].input);
    expect(first).toContain("Looking now");
    for (const hidden of ["CAVEAT", "TOOLCALL", "SECRET", "SIDE"]) expect(first).not.toContain(hidden);
    await expect(t.call("import_session", { id: "../../etc/passwd" })).rejects.toThrow("no longer");
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true });
  }
});

test("every chat has a place in Hearth", async () => {
  const t = await withLead();
  expect(await t.call("chat_page", { threadId: "thr_1" })).toMatchObject({ to: t.id, channelId: t.id });
  expect(await t.call("chat_page", { threadId: t.lead.threadId })).toMatchObject({ to: `task/${t.lead.id}`, title: "Landing page" });
  expect(await t.call("chat_page", { threadId: "thr_foreign" })).toMatchObject({ to: null, channelId: null });
});

test("deleting a channel cancels its tasks, archives its chats and leaves other channels alone", async () => {
  const t = await setup();
  const main = await t.startEverything();
  const id = await t.create();
  const other = await t.create({ name: "Garden" });
  for (const channel of ["Travel", "Garden"]) await t.tool("create_task", { channel, title: `Plan ${channel}`, instructions: "Look", done_when: "Listed" }, main);
  await t.call("add_memory", { id, text: "Prefers trains" });
  const chat = (await t.find(id)).threadId;
  const [mine, theirs] = ["Plan Travel", "Plan Garden"].map((title) => [...t.tracker.values()].find((task) => task.title === title));
  const task = (await t.tasks()).find((each: any) => each.channelId === id);
  t.statuses.set(task.threadId, "active");

  await expect(t.call("delete_channel", { id: "everything" })).rejects.toThrow("cannot be deleted");
  await t.call("delete_channel", { id });
  expect((await t.channels()).map((c) => c.id)).toEqual(["everything", other]);
  expect((await t.tasks()).map((each: any) => each.channelId)).toEqual([other]);
  expect(t.tracker.get(mine.id).status).toBe("canceled");
  expect(t.tracker.get(theirs.id).status).not.toBe("canceled");
  expect(t.stop).toHaveBeenCalledWith({ threadId: task.threadId });
  expect(t.archive.mock.calls.map(([args]) => args.threadId).sort()).toEqual([chat, task.threadId].sort());
  // The name is free again.
  await t.create();
});

const reply = (patch: any = {}) => JSON.stringify({ summary: "Adds numbers.", risk: { level: "low", explanation: "Small." }, groups: [{ title: "The sum", explanation: "Look here", hunks: ["h1"] }], findings: [], previous: [], ...patch });
const wrong = { severity: "bug", title: "Subtracts", detail: "add(1, 1) is 0", file: "a.ts", line: 1 };

/** A coding task whose copy is a real git repository, on branch bb/fix with one commit. */
async function withRepo(patch: Partial<Settings> = {}) {
  timing.settleMs = 0;
  const t = await withCode(patch);
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hearth-test-")));
  const path = join(root, "app");
  const git = (...args: string[]) => execFileSync("git", ["-C", path, "-c", "user.name=T", "-c", "user.email=t@t", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const commit = (text: string) => {
    writeFileSync(join(path, "a.ts"), text);
    git("add", "-A");
    git("commit", "-qm", "x");
    return git("rev-parse", "HEAD");
  };
  mkdirSync(path);
  git("init", "-qb", "main");
  commit("export const add = 0;\n");
  git("checkout", "-qb", "bb/fix");
  commit("export const add = (a, b) => a - b;\n");
  t.git.path = path;
  const { id } = t.task;
  const review = async () => (await t.call("review", { id, since: 0 })).doc;
  /** Once nothing runs any more. */
  const settled = (state = "ready") =>
    vi.waitFor(async () => {
      const { doc, busy } = await t.call("review", { id, since: 0 });
      expect({ busy, state: doc?.state, fix: doc?.fix }).toEqual({ busy: false, state, fix: undefined });
      return doc;
    }, 5000);
  const idle = (threadId: string) => t.harness.behavior.emitThreadEvent("thread.idle", { thread: makeThreadResponse({ id: threadId }), lastAssistantText: "ok" });
  const close = dispose!;
  dispose = async () => (await close(), rmSync(root, { recursive: true, force: true }));
  return { ...t, id, root, path, git, commit, review, settled, idle };
}

test("a review explains the change, sends only picked findings and checks the fix", async () => {
  const t = await withRepo();
  reviewer.mockResolvedValueOnce(reply({ findings: [wrong, { ...wrong, severity: "info", title: "No test" }] }));
  const started = await Promise.allSettled([t.call("start_review", { id: t.id }), t.call("start_review", { id: t.id })]);
  // Two windows cannot start two.
  expect(started.map((each) => each.status).sort()).toEqual(["fulfilled", "rejected"]);
  const first = await t.settled();
  expect(first).toMatchObject({ round: 1, summary: "Adds numbers.", risk: { level: "low" }, groups: [{ title: "The sum" }], findings: [{ id: "F1", severity: "bug", line: 1 }, { id: "F2" }] });
  expect(reviewer.mock.calls[0]!.slice(0, 1)).toEqual([t.path]);
  expect(reviewer.mock.calls[0]![2]).toMatchObject({ providerId: "claude-code", model: "sonnet" });
  // Unchanged since the last look, so it is not sent again.
  const { updatedAt } = await t.call("review", { id: t.id, since: 0 });
  expect((await t.call("review", { id: t.id, since: updatedAt })).doc).toBeNull();

  reviewer.mockResolvedValueOnce(reply({ previous: [{ id: "F1", status: "fixed", note: "Adds now" }] }));
  t.commit("export const add = (a, b) => a + b;\n");
  await t.call("fix_findings", { id: t.id, findings: ["F1"] });
  expect(t.told().at(-1)).toContain("Subtracts");
  expect(t.told().at(-1)).not.toContain("No test");
  await vi.waitFor(async () => expect((await t.review()).round).toBe(2));
  expect((await t.settled()).findings).toMatchObject([{ id: "F1", status: "fixed" }, { id: "F2", status: "open" }]);
});

test("named reviewers add findings beside the main one, and one that fails does not fail the review", async () => {
  const t = await withRepo();
  const named = (name: string, paths = "") => ({ name, rules: `Rules of ${name}`, paths, on: true });
  await expect(t.call("save_named_reviewers", { reviewers: [named("Security"), named("security")] })).rejects.toThrow("its own name");
  await t.call("save_named_reviewers", { reviewers: [named("Security"), named("Database", "*.sql"), named("Speed"), { ...named("Off"), on: false }] });
  reviewer.mockImplementation(async (_cwd: string, prompt: string) => {
    if (prompt.includes("Rules of Speed")) throw new Error("Out of credit");
    return prompt.includes("Rules of Security") ? reply({ findings: [{ ...wrong, title: "Not checked", line: undefined }] }) : reply({ findings: [wrong] });
  });
  await t.call("start_review", { id: t.id });
  const doc = await t.settled();
  expect(doc.findings).toMatchObject([{ id: "F1", title: "Subtracts", history: [{ what: "found", round: 1 }] }, { id: "F2", title: "Not checked", by: "Security" }]);
  expect(doc.readers).toEqual([{ name: "Security", found: 1 }, { name: "Speed", error: "Out of credit" }]);
  expect(reviewer).toHaveBeenCalledTimes(3);
});

test("a dismissed finding is remembered, a comment and a question land in the review", async () => {
  const t = await withRepo();
  reviewer.mockResolvedValue(reply({ findings: [wrong] }));
  await t.call("start_review", { id: t.id });
  await t.settled();
  await t.call("set_finding", { id: t.id, finding: "F1", status: "dismissed" });
  await expect(t.call("fix_findings", { id: t.id, findings: null })).rejects.toThrow("nothing to fix");
  await t.call("comment_line", { id: t.id, hunk: "h1", line: 1, text: "Name it sum" });
  await expect(t.call("comment_line", { id: t.id, hunk: "h1", line: 99, text: "x" })).rejects.toThrow("a line the diff shows");
  reviewer.mockResolvedValueOnce("Because.");
  await t.call("ask_reviewer", { id: t.id, question: "Why?", finding: null, hunk: null });
  await vi.waitFor(async () => expect((await t.review()).answers).toMatchObject([{ question: "Why?", answer: "Because." }]));
  // The reviewer cannot run git, so it is given the diff.
  expect(reviewer.mock.calls.at(-1)![1]).toContain("a - b");
  expect((await t.review()).findings).toMatchObject([{ status: "dismissed" }, { title: "Name it sum", source: "you", status: "open" }]);
  await t.call("start_review", { id: t.id });
  await t.settled();
  expect(reviewer.mock.calls.at(-1)![1]).toContain("dismissed_patterns");
});

test("a failed review says why and can be run again", async () => {
  const t = await withRepo();
  reviewer.mockRejectedValueOnce(new Error("Claude is signed out"));
  await t.call("start_review", { id: t.id });
  expect(await t.settled("error")).toMatchObject({ error: "Claude is signed out" });
  reviewer.mockResolvedValueOnce(reply());
  await t.call("start_review", { id: t.id });
  await t.settled();
});

test("a task that waits for a retry is neither reviewed, shipped nor handed over during a review", async () => {
  const t = await withRepo();
  t.limit("thr_2");
  await expect(t.call("ship", { id: t.id, on: true })).rejects.toThrow("still working");
  await expect(t.call("start_review", { id: t.id })).rejects.toThrow("still working");
  expect(reviewer).not.toHaveBeenCalled();
  t.queues.delete("thr_2");
  t.statuses.set("thr_2", "idle");
  reviewer.mockReturnValueOnce(new Promise<string>(() => {}) as any);
  await t.call("start_review", { id: t.id });
  await expect(t.call("hand_over", { id: t.id })).rejects.toThrow("being reviewed or fixed");
});

test("shipping stops when the agent changes nothing, without asking the reviewer again", async () => {
  const t = await withRepo();
  reviewer.mockResolvedValue(reply({ findings: [wrong] }));
  await t.call("ship", { id: t.id, on: true });
  await vi.waitFor(async () => expect((await t.code()).autofix.note).toContain("changed nothing"), 5000);
  expect(reviewer).toHaveBeenCalledTimes(1);
  expect(await t.settled()).toMatchObject({ round: 1, findings: [{ status: "open", note: expect.stringContaining("left this as it is") }] });
});

test("shipping does not call an open request ready while commits are not pushed", async () => {
  const t = await withRepo();
  onForge(PULL);
  reviewer.mockResolvedValue(reply());
  await t.call("ship", { id: t.id, on: true });
  await vi.waitFor(async () => expect((await t.code()).autofix.note).toContain("did not push everything"), 5000);
  expect(t.told().at(-1)).toContain("push to it");
  expect((await t.code()).autofix.on).toBe(false);
});

test("stopping during a slow step sends the agent nothing more", async () => {
  const t = await withRepo();
  reviewer.mockResolvedValue(reply());
  await t.call("start_review", { id: t.id });
  await t.settled();
  let answer = (_: null) => {};
  let read = (_: string) => {};
  reviewer.mockReturnValueOnce(new Promise((resolve) => (read = resolve)));
  const from = reviewer.mock.calls.length;
  await t.call("ship", { id: t.id, on: true });
  await vi.waitFor(() => expect(reviewer.mock.calls.length).toBe(from + 1), 5000);
  // The review ends only once the next look for a request is held up.
  const asked = forge.loadPr.mock.calls.length;
  forge.loadPr.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  read(reply());
  await vi.waitFor(() => expect(forge.loadPr.mock.calls.length).toBeGreaterThan(asked), 5000);
  const before = t.told().length;
  await t.call("ship", { id: t.id, on: false });
  answer(null);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(t.told()).toHaveLength(before);
  expect(await t.code()).toMatchObject({ ship: 0, autofix: { note: "Stopped by you." } });
});

test("only the commit the user saw is merged", async () => {
  const t = await withRepo();
  onForge({ ...PULL, headSha: "newer" });
  await expect(t.call("merge_pull", { id: t.id, method: "squash", head: "sha1" })).rejects.toThrow("new commits");
  expect(forge.mergePr).not.toHaveBeenCalled();
  await t.call("merge_pull", { id: t.id, method: "squash", head: "newer" });
  expect(forge.mergePr.mock.calls[0]!.slice(1)).toMatchObject([{ headSha: "newer" }, "squash"]);
});

const SUM = { kind: "command", text: "It adds", run: "grep -q 'a + b' a.ts", url: "" };
const isDraft = (prompt: string) => prompt.includes("Write the checks");
/** The reviewer: `draft` answers for checks, anything else is a review. */
const reviewerWith = (draft: () => object[]) =>
  reviewer.mockImplementation(async (_cwd: string, prompt: string) => (isDraft(prompt) ? JSON.stringify({ checks: draft() }) : reply()));

test("suggested checks run only once the user agrees, and a failed one goes to the agent", async () => {
  const t = await withRepo();
  reviewerWith(() => [SUM]);
  await t.call("suggest_checks", { id: t.id });
  await vi.waitFor(async () => expect(await t.call("review", { id: t.id, since: 0 })).toMatchObject({ drafting: false, checks: { approved: false, checks: [{ id: "C1", run: SUM.run }] } }));
  await t.call("start_review", { id: t.id });
  expect((await t.settled()).proof).toMatchObject({ state: "done", note: expect.stringContaining("Look at the checks first"), results: [] });
  // Shipping does not go past checks nobody agreed to.
  await t.call("ship", { id: t.id, on: true });
  await vi.waitFor(async () => expect(await t.code()).toMatchObject({ ship: 0, autofix: { note: expect.stringContaining("Look at the checks first") } }), 5000);

  const reviews = reviewer.mock.calls.length;
  await expect(t.call("save_checks", { id: t.id, checks: [{ ...SUM, kind: "page", url: "http://example.com" }] })).rejects.toThrow("on this computer");
  await t.call("save_checks", { id: t.id, checks: [SUM] });
  await vi.waitFor(async () => expect((await t.review()).proof).toMatchObject({ state: "done", results: [{ id: "C1", status: "failed" }] }), 5000);
  // The code is the same, so it was not reviewed again.
  expect(reviewer.mock.calls).toHaveLength(reviews);

  t.commit("export const add = (a, b) => a + b;\n");
  await t.call("fix_findings", { id: t.id, findings: null });
  expect(t.told().at(-1)).toContain("It adds");
  await vi.waitFor(async () => expect((await t.review()).proof).toMatchObject({ state: "done", results: [{ status: "passed" }] }), 5000);
});

test("a channel that proves its tasks checks the work when it is handed in, and a later change brings new checks", async () => {
  const t = await withRepo({ permissionMode: "full" });
  const { channelId, threadId, key } = t.task;
  await t.call("set_prove", { id: channelId, on: true });
  expect(await t.call("review_settings", { id: channelId })).toMatchObject({ prove: true });
  let wanted = [SUM];
  reviewerWith(() => wanted);
  t.commit("export const add = (a, b) => a + b;\n");
  // Going quiet is not handing in.
  await t.idle(threadId);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(await t.review()).toBeNull();
  await t.tool("finish_task", { summary: "Adds" }, threadId);
  await t.idle(threadId);
  // The channel has full access, so nobody has to agree.
  await vi.waitFor(async () => expect((await t.review())?.proof).toMatchObject({ state: "done", results: [{ status: "passed" }] }), 2000);
  wanted = [SUM, { kind: "command", text: "It is named sum", run: "grep -q sum a.ts", url: "" }];
  await t.tool("change_task", { task: key, change: "Name it sum" }, "thr_1");
  await vi.waitFor(async () => expect(await t.call("review", { id: t.id, since: 0 })).toMatchObject({ drafting: false, checks: { approved: true, asks: ["Name it sum"], checks: [{}, { id: "C2" }] } }), 1500);
  const draft = reviewer.mock.calls.map(([, prompt]) => prompt as string).filter(isDraft).at(-1)!;
  expect(draft).toContain("Name it sum");
  expect(draft).toContain(SUM.text);
});

test("a restart ends checks that were running, and they can be run again", async () => {
  const t = await withRepo();
  reviewerWith(() => []);
  await t.call("start_review", { id: t.id });
  await t.settled();
  await t.call("save_checks", { id: t.id, checks: [{ ...SUM, run: "sleep 1" }] });
  await vi.waitFor(async () => expect((await t.review()).proof.state).toBe("running"));
  await t.harness.behavior.runService("resume-reviews").done;
  expect((await t.review()).proof).toMatchObject({ state: "done", note: expect.stringContaining("bb restarted") });
});

test("a restart ends a review that was running, and it can be run again", async () => {
  const t = await withRepo();
  reviewer.mockReturnValueOnce(new Promise(() => {}));
  await t.call("start_review", { id: t.id });
  await t.harness.behavior.runService("resume-reviews").done;
  expect(await t.review()).toMatchObject({ state: "error", error: expect.stringContaining("bb restarted") });
});

test("shipping reviews, fixes, proves it, opens the request and watches it, but never merges", async () => {
  const t = await withRepo();
  await t.call("set_check", { id: t.task.channelId, command: "grep -q 'a + b' a.ts || { echo no sum; exit 1; }" });
  reviewer.mockResolvedValueOnce(reply({ findings: [wrong] })).mockResolvedValue(reply({ previous: [{ id: "F1", status: "fixed" }] }));
  const answer = t.send.getMockImplementation()!;
  t.send.mockImplementation(async (args: any) => {
    const said = args.input[0].text;
    if (said.includes("Subtracts")) t.commit("export const add = (a, b) => a + b;\n");
    if (said.includes("open a pull request")) onForge({ ...PULL, headSha: t.git("rev-parse", "HEAD") }, { failed: [] });
    return answer(args);
  });
  const before = t.told().length;
  await t.call("ship", { id: t.id, on: true });
  await vi.waitFor(async () => expect(await t.code()).toMatchObject({ ship: 3, autofix: { on: true } }), 5000);
  const asked = t.told().slice(before);
  expect(asked).toHaveLength(2);
  // What the check command printed goes along with the finding.
  expect(asked[0]).toContain("no sum");
  expect(asked[1]).toContain("open a pull request");
  expect(await t.review()).toMatchObject({ round: 2, verification: { status: "passed" }, findings: [{ status: "fixed" }] });
  expect(forge.mergePr).not.toHaveBeenCalled();

  await t.call("ship", { id: t.id, on: false });
  expect(await t.code()).toMatchObject({ ship: 0, autofix: { on: false, note: "Stopped by you." } });
});

test("shipping gives up after three rounds and leaves the rest to the user", async () => {
  const t = await withRepo();
  reviewer.mockResolvedValue(reply({ findings: [wrong], previous: [{ id: "F1", status: "open", note: "Still wrong" }] }));
  const before = t.told().length;
  const answer = t.send.getMockImplementation()!;
  t.send.mockImplementation(async (args: any) => (t.commit(`// try ${t.told().length}\n`), answer(args)));
  await t.call("ship", { id: t.id, on: true });
  await vi.waitFor(async () => expect((await t.code()).autofix.note).toContain("Stopped after 3 rounds. 1 finding is"), 8000);
  expect((await t.code()).ship).toBe(0);
  expect(t.told().slice(before)).toHaveLength(3);
  expect(t.told().at(-1)).not.toContain("open a pull request");
}, 15_000);

test("a pasted link is reviewed in a copy of its own, and nothing is sent before the user sends it", async () => {
  const t = await withRepo();
  const url = "https://github.com/acme/api/pull/7";
  const head = t.git("rev-parse", "HEAD");
  // The remote is the repository itself, under the name of the one on GitHub.
  t.git("config", `url.${t.path}.insteadOf`, "https://github.com/acme/api.git");
  await expect(t.call("open_link", { url })).rejects.toThrow("Choose Claude or Pi");
  await t.call("save", { id: "everything", settings, newChat: false });
  await expect(t.call("open_link", { url })).rejects.toThrow("Add github.com/acme/api as a project");
  await expect(t.call("open_link", { url: "https://example.com/x" })).rejects.toThrow("Paste the address");
  t.git("remote", "add", "origin", "https://github.com/acme/api.git");
  t.git("update-ref", "refs/pull/7/head", head);
  onForge({ ...PULL, url, headSha: head, mine: false, title: "Add sums" });
  reviewer.mockResolvedValue(reply({ findings: [wrong] }));
  // Pressing twice makes one copy.
  const [{ id }, twice] = await Promise.all([t.call("open_link", { url: `${url}/files?w=1` }), t.call("open_link", { url })]);
  expect(twice.id).toBe(id);
  const doc = await vi.waitFor(async () => {
    const view = await t.call("review", { id, since: 0 });
    expect(view).toMatchObject({ busy: false, url, doc: { state: "ready", branch: "bb/fix" } });
    return view.doc;
  }, 5000);
  const [folder] = reviewer.mock.calls.at(-1)!;
  expect(folder).not.toBe(t.path);
  expect(readFileSync(join(folder, "a.ts"), "utf8")).toContain("a - b");
  expect(await t.call("open_link", { url })).toEqual({ id });
  expect((await t.call("linked_reviews", null)).reviews).toMatchObject([{ id, title: "Add sums", repo: "github.com/acme/api", ref: "#7", open: 1 }]);
  // Only a task has an agent that could fix it.
  await expect(t.call("fix_findings", { id, findings: ["F1"] })).rejects.toThrow("no code of its own");

  expect(forge.postReview).not.toHaveBeenCalled();
  await expect(t.call("submit_review", { id, event: "COMMENT", body: " ", findings: [] })).rejects.toThrow("Write something");
  forge.postReview.mockResolvedValue({ url, inline: ["F1"] });
  expect(await t.call("submit_review", { id, event: "REQUEST_CHANGES", body: "Please look", findings: [doc.findings[0].id] })).toBe("Sent to GitHub.");
  expect(forge.postReview.mock.calls[0]!.slice(2)).toMatchObject(["REQUEST_CHANGES", { body: "Please look", comments: [{ path: "a.ts", line: 1 }] }]);
  expect((await t.call("review", { id, since: 0 })).doc.findings[0].posted).toBe(true);

  onForge({ ...PULL, url, headSha: "newer", mine: false });
  await expect(t.call("submit_review", { id, event: "APPROVE", body: "", findings: [] })).rejects.toThrow("commits you have not reviewed");
  expect(forge.postReview).toHaveBeenCalledTimes(1);

  // The comment that was refused and the approval that never went are not noted.
  expect(t.verdicts()).toEqual([{ id, round: 1, level: "medium", would: 0, did: "changes" }]);

  await t.call("remove_review", { id });
  expect(existsSync(folder)).toBe(false);
  expect(t.git("for-each-ref", "refs/hearth")).toBe("");
  expect(t.git("rev-parse", "HEAD")).toBe(head);

  // A failed review waits until it was looked at, without counting as new.
  onForge({ ...PULL, url, headSha: head, mine: false });
  reviewer.mockReset();
  reviewer.mockRejectedValueOnce(new Error("Claude is signed out"));
  const again = await t.call("open_link", { url });
  const listed = async () => (await t.call("linked_reviews", null)).reviews[0];
  await vi.waitFor(async () => expect(await listed()).toMatchObject({ state: "error", fresh: false, unseen: true, risk: null }), 5000);
  await t.call("refresh_review", { id: again.id });
  expect(await listed()).toMatchObject({ unseen: false });
});

/** The task hands its work in. */
const handIn = (t: Awaited<ReturnType<typeof withRepo>>) => {
  const [id, task] = [...t.tracker][0]!;
  t.tracker.set(id, { ...task, status: "in_review" });
};

test("a user's press is noted beside what Hearth would have done, and an automatic path is not", async () => {
  const t = await withRepo();
  reviewer.mockResolvedValue(reply({ findings: [wrong] }));
  await t.call("ship", { id: t.id, on: true });
  await vi.waitFor(async () => expect((await t.code()).autofix.note).toContain("changed nothing"), 5000);
  // Ship sent the finding to the agent by itself.
  expect(t.verdicts()).toEqual([]);
  handIn(t);
  expect(await t.tasks()).toMatchObject([{ state: "review", risk: "medium" }]);

  await t.call("fix_findings", { id: t.id, findings: null });
  await t.settled();
  const noted = [{ id: t.id, round: 1, level: "medium", would: 0, did: "changes" }];
  expect(t.verdicts()).toEqual(noted);
  // Marking it done in the same round does not undo that changes were wanted.
  await t.call("task_action", { id: t.id, action: "done" });
  expect(t.verdicts()).toEqual(noted);
  expect(await t.call("track_record", null)).toEqual({ approve: 0, changes: 0 });
  expect(await t.tasks()).toMatchObject([{ state: "done", risk: null }]);
});

test("marking a clean task done counts as an approval Hearth would have given", async () => {
  const t = await withRepo();
  reviewer.mockResolvedValue(reply());
  await t.call("start_review", { id: t.id });
  await t.settled();
  expect(await t.tasks()).toMatchObject([{ risk: null }]);
  handIn(t);
  expect(await t.tasks()).toMatchObject([{ state: "review", risk: "low" }]);
  await t.call("task_action", { id: t.id, action: "done" });
  expect(await t.call("track_record", null)).toEqual({ approve: 1, changes: 0 });
  expect(forge.postReview).not.toHaveBeenCalled();
  expect(forge.mergePr).not.toHaveBeenCalled();
});

test("the user's own comments do not count against what Hearth would have approved", async () => {
  const t = await withRepo();
  reviewer.mockResolvedValue(reply());
  onForge({ ...PULL, mine: false, headSha: t.git("rev-parse", "HEAD"), checks: { passing: 1, failing: 0, pending: 0 } });
  forge.postReview.mockResolvedValue({ inline: [] });
  await t.call("start_review", { id: t.id });
  await t.settled();
  await t.call("comment_line", { id: t.id, hunk: "h1", line: 1, text: "Name it sum" });
  await t.call("submit_review", { id: t.id, event: "REQUEST_CHANGES", body: "Please", findings: [] });
  expect(await t.call("track_record", null)).toEqual({ approve: 0, changes: 1 });
  await t.call("fix_findings", { id: t.id, findings: null });
  await t.settled();
  expect(t.verdicts()).toMatchObject([{ level: "low", would: 1, did: "changes" }]);
});

test("fixing only the user's own comment counts as changes Hearth would not have asked for", async () => {
  const t = await withRepo();
  reviewer.mockResolvedValue(reply());
  await t.call("start_review", { id: t.id });
  await t.settled();
  await t.call("comment_line", { id: t.id, hunk: "h1", line: 1, text: "Name it sum" });
  await t.call("fix_findings", { id: t.id, findings: null });
  await t.settled();
  expect(await t.call("track_record", null)).toEqual({ approve: 0, changes: 1 });
});

const API = "github.com/acme/api";
/** A repository with a remote on GitHub, watched from its first look, when request 1 was already open. */
async function watching() {
  const t = await withRepo();
  t.git("config", `url.${t.path}.insteadOf`, "https://github.com/acme/api.git");
  t.git("remote", "add", "origin", "https://github.com/acme/api.git");
  await t.call("save", { id: "everything", settings, newChat: false });
  // A task works on bb/fix, so requests come from another branch.
  t.git("checkout", "-qb", "ann/sum");
  const open = new Map<number, any>();
  const list = () => forge.openRequests.mockResolvedValue({ requests: [...open.values()], complete: true });
  const put = (n: number, patch: any = {}) => {
    const url = `https://${API}/pull/${n}`;
    const head = t.git("rev-parse", "HEAD");
    t.git("update-ref", `refs/pull/${n}/head`, head);
    open.set(n, { url, title: `Request ${n}`, ref: `#${n}`, author: "ann", branch: "ann/sum", head, draft: false, bot: false, fork: false, asked: false, ...patch });
    list();
  };
  forge.loadPr.mockImplementation(async (_cwd: string, url?: string) => {
    const found = [...open.values()].find((r) => r.url === url);
    return found ? { pr: { ...PULL, url, number: Number(found.ref.slice(1)), headSha: found.head, head: found.branch, mine: false, title: found.title }, threads: [] } : null;
  });
  reviewer.mockResolvedValue(reply());
  const idle = () => vi.waitFor(async () => expect((await t.call("linked_reviews", null)).reviews.some((r: any) => r.state === "reviewing")).toBe(false), 5000);
  const look = async () => (await t.harness.behavior.runSchedule("auto-review"), await idle());
  const auto = () => t.call("auto_reviews", null);
  const why = async () => Object.fromEntries((await auto()).skipped.map((r: any) => [r.ref, r.why]));
  const reviewed = async () => (await t.call("linked_reviews", null)).reviews.map((r: any) => r.ref).sort();
  put(1);
  return { ...t, open, list, put, look, auto, why, reviewed };
}
const later = (minutes: number) => {
  const now = Date.now();
  return vi.spyOn(Date, "now").mockImplementation(() => now + minutes * 60_000);
};

test("a watched repository has only its new requests reviewed, one at a time, and says what it left alone", async () => {
  const t = await watching();
  await t.look();
  expect(forge.openRequests).not.toHaveBeenCalled();
  expect((await t.auto()).repos).toEqual([{ repo: API, on: false, error: null }]);
  await expect(t.call("set_auto_review", { repo: "github.com/no/such", on: true })).rejects.toThrow("project in bb");

  await t.call("set_auto_review", { repo: API, on: true });
  await vi.waitFor(async () => expect(await t.why()).toEqual({ "#1": "Was open before you switched this on" }));
  t.put(2);
  t.put(3, { draft: true });
  t.put(4, { bot: true });
  t.put(5, { fork: true });
  t.put(6, { fork: true, asked: true });
  await t.look();
  expect(await t.reviewed()).toEqual(["#2"]);
  expect(await t.why()).toMatchObject({ "#3": "Draft", "#4": "Opened by a bot", "#5": "Comes from a fork", "#6": "Waits its turn" });
  await t.look();
  expect(await t.reviewed()).toEqual(["#2", "#6"]);
  // Leaving draft and being asked both count as new. Nothing is read twice.
  t.put(3);
  t.put(1, { asked: true });
  for (let n = 0; n < 3; n++) await t.look();
  expect(await t.reviewed()).toEqual(["#1", "#2", "#3", "#6"]);
  expect(reviewer).toHaveBeenCalledTimes(4);
  expect(forge.postReview).not.toHaveBeenCalled();

  const [first] = (await t.call("linked_reviews", null)).reviews;
  expect(first.fresh).toBe(true);
  await t.call("refresh_review", { id: first.id });
  expect((await t.call("linked_reviews", null)).reviews[0].fresh).toBe(false);
}, 20_000);

test("new commits are read after a pause and only where they changed something", async () => {
  const t = await watching();
  await t.call("set_auto_review", { repo: API, on: true });
  await vi.waitFor(async () => expect(await t.why()).toHaveProperty("#1"));
  t.put(2);
  await t.look();
  expect(reviewer).toHaveBeenCalledTimes(1);

  t.commit("export const add = (a, b) => a + b;\n");
  t.put(2);
  await t.look();
  expect(await t.why()).toMatchObject({ "#2": "Waits a moment for more commits" });
  let clock = later(4);
  await t.look();
  expect(reviewer).toHaveBeenCalledTimes(2);
  expect(reviewer.mock.calls[1]![1]).toContain("This is a re-check");
  clock.mockRestore();

  // A commit that leaves the change as it was.
  t.git("commit", "--allow-empty", "-qm", "again");
  const head = t.git("rev-parse", "HEAD");
  t.put(2);
  await t.look();
  clock = later(8);
  await t.look();
  expect(reviewer).toHaveBeenCalledTimes(2);
  const [{ id }] = (await t.call("linked_reviews", null)).reviews;
  expect((await t.call("review", { id, since: 0 })).doc).toMatchObject({ headSha: head, round: 2 });

  // Merged: its review goes a week later. One the user removed does not come back.
  t.open.delete(2);
  t.list();
  await t.look();
  expect(await t.reviewed()).toEqual(["#2"]);
  clock.mockRestore();
  clock = later(8 * 24 * 60);
  await t.look();
  expect(await t.reviewed()).toEqual([]);
  t.put(7);
  await t.look();
  await t.call("remove_review", { id: (await t.call("linked_reviews", null)).reviews[0].id });
  await t.look();
  expect(await t.reviewed()).toEqual([]);
  expect(await t.why()).toMatchObject({ "#7": "You removed its review" });
  clock.mockRestore();
}, 20_000);

test("automatic reviews stop at the day's limit, when paused and when a repository cannot be read", async () => {
  const t = await watching();
  await t.call("set_auto_limit", { perDay: 1 });
  await t.call("set_auto_review", { repo: API, on: true });
  await vi.waitFor(async () => expect(await t.why()).toHaveProperty("#1"));
  t.put(2);
  t.put(3);
  await t.look();
  await t.look();
  expect(reviewer).toHaveBeenCalledTimes(1);
  expect(Object.values(await t.why())).toContain("Today's limit is reached");

  forge.openRequests.mockRejectedValueOnce(new Error("Signed out"));
  await t.look();
  expect((await t.auto()).repos[0]).toMatchObject({ on: true, error: "Signed out" });
  const calls = forge.openRequests.mock.calls.length;
  await t.call("set_proactive", { ...(await t.call("proactive", null)), paused: true });
  await t.look();
  expect(forge.openRequests).toHaveBeenCalledTimes(calls);
}, 20_000);

test("a request from a task's own branch is reviewed in the task", async () => {
  const t = await watching();
  await t.call("set_auto_review", { repo: API, on: true });
  await vi.waitFor(async () => expect(await t.why()).toHaveProperty("#1"));
  t.git("checkout", "-q", "bb/fix");
  t.put(2, { branch: "bb/fix" });
  t.statuses.set(t.task.threadId, "active");
  await t.look();
  expect(await t.why()).toMatchObject({ "#2": "Its task is still at work" });
  t.statuses.set(t.task.threadId, "idle");
  await t.look();
  expect(await t.settled()).toMatchObject({ state: "ready", round: 1 });
  expect(await t.reviewed()).toEqual([]);
}, 20_000);
