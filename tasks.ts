import { createHash, randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { PERSONAL_PROJECT, stepSchema, type Channel, type Settings, type Step, type TaskDetails, type TaskView } from "./contract";
import type { Store, TaskLink } from "./store";
import { message } from "./lib/message";

const trackerTask = z.object({
  id: z.string(),
  key: z.string(),
  title: z.string(),
  status: z.enum(["backlog", "todo", "in_progress", "in_review", "done", "canceled"]),
  updatedAt: z.string(),
});
type TrackerTask = z.infer<typeof trackerTask>;
const project = z.object({ id: z.string(), prefix: z.string() });
const mutation = z.object({
  ok: z.boolean(),
  task: trackerTask.optional(),
  error: z.object({ message: z.string() }).optional(),
});

export type LiveThread = { id: string; status: string; hasPendingInteraction: boolean };
export type LiveThreads = (threadIds: string[]) => Promise<Map<string, LiveThread>>;
/** What happened to a message to a task's chat. */
export type Said = {
  /** The task's chat was busy, so the message waits its turn. */
  queued: boolean;
  /** The task is waiting for the user to answer or approve something. */
  waiting: boolean;
  /** An in-review, done or canceled task went back to in progress. */
  reopened: boolean;
};

/** Enough to split a big job, few enough to follow and to pay for. */
const MAX_HELPERS = 6;

export const TASK_INSTRUCTIONS = `You are working on one task in the user's Hearth workspace. Do all of the work here. Ask the user if you are blocked. When the work meets "Done when", call finish_task with a short summary, the paths of files you made for the user and the choices you made that the user may want to know about, then repeat that summary as your final message. If something is still left for the user to do or decide, such as steps they must run or a choice they must make, set left_for_user so the task waits for their review. Do not send, publish, merge, buy or delete anything without the user's approval.`;

export const LEAD_INSTRUCTIONS = `If the work takes more than one step, call update_plan before you start, with two to six short steps the user would recognize. Call it again with the whole list each time a step is done or the plan changes, so the user can follow along. Skip it for work you finish in one go.
If the work has parts that can be done at the same time, split it: call create_subtask once per part, two to five in all, then end your turn. Helpers work in this same folder, so give each its own files and tell it exactly what the others expect from it. Their results arrive here. When all are in, join the parts, check the whole and call finish_task. Do small work yourself.`;
export const HELPER_INSTRUCTIONS = `You help another task with one part of its work, in the same folder as other helpers. Change only the files you were given. Do not commit; the task you help does that. When your part is done, call finish_task. Its result goes to that task, not to the user.`;
export const CODE_INSTRUCTIONS = `You are in your own copy of the project, a git worktree on its own branch. Commit your work on that branch before you call finish_task. Do not push, or open or merge a pull request, until the user asks for it. The user reads your changes beside this chat, and this task waits for the user's review.`;

export function environmentFor({ projectId, machineId }: Pick<Settings, "projectId" | "machineId">) {
  if (projectId === PERSONAL_PROJECT)
    return { type: "host" as const, ...(machineId ? { hostId: machineId } : {}), workspace: { type: "personal" as const } };
  if (machineId)
    return { type: "host" as const, hostId: machineId, workspace: { type: "unmanaged" as const, path: null } };
  return { type: "project-default" as const };
}

const worktreeOn = (hostId: string) => ({
  type: "provider" as const,
  environmentProviderId: "git-worktree",
  inputs: { branch: { kind: "default" }, folders: [] },
  machine: { type: "existing" as const, hostId },
});

export function taskState(
  link: Pick<TaskLink, "taskId" | "threadId">,
  task: Pick<TrackerTask, "status"> | null,
  thread: LiveThread | undefined,
): TaskView["state"] {
  if (!link.taskId || !link.threadId) return "failed";
  // The user deleted it from the tracker.
  if (!task || task.status === "canceled") return "canceled";
  if (task.status === "done") return "done";
  if (thread?.hasPendingInteraction) return "needs-input";
  if (thread && thread.status !== "idle" && thread.status !== "error") return "working";
  if (task.status === "in_review") return "review";
  return thread?.status === "error" ? "failed" : "stopped";
}

export function createTasks(bb: BbPluginApi, store: Store, liveThreads: LiveThreads, onStart: (channelId: string, threadId: string) => Promise<void>) {
  const changed = () => bb.realtime.publish("changed", null);

  async function tracker<T>(method: string, input: Record<string, unknown>, output: z.ZodType<T>): Promise<T> {
    try {
      return await bb.sdk.plugins.callRpc({ pluginId: "tasks", method, input: input as never, outputSchema: output });
    } catch (error) {
      throw new Error(`bb's Tasks plugin did not answer (${message(error)}). Check that it is installed and enabled.`);
    }
  }
  async function mutate(method: string, input: Record<string, unknown>) {
    const result = await tracker(method, input, mutation);
    if (!result.ok || !result.task) throw new Error(result.error?.message ?? "The Tasks plugin refused the change.");
    return result.task;
  }
  const getTask = async (taskId: string) =>
    (await tracker("getTask", { taskId }, z.object({ task: trackerTask.nullable() }))).task;

  // One at a time, so parallel calls cannot create the same task or tracker project twice.
  let queue: Promise<unknown> = Promise.resolve();
  function inOrder<T>(work: () => Promise<T>): Promise<T> {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  }

  async function projectFor(channel: Channel): Promise<string> {
    const { projects } = await tracker("listProjects", {}, z.object({ projects: z.array(project) }));
    const saved = store.tasksProject(channel.id);
    if (saved && projects.some((p) => p.id === saved)) return saved;
    const base = channel.name.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^[0-9]+/, "").slice(0, 6) || "CH";
    const taken = new Set(projects.map((p) => p.prefix));
    let prefix = base;
    for (let n = 2; taken.has(prefix); n++) prefix = `${base}${n}`;
    const created = await tracker("createProject", { name: channel.name, prefix, color: channel.color }, z.object({ project }));
    store.setTasksProject(channel.id, created.project.id);
    return created.project.id;
  }

  /** The machine a git project is on, or null for anything else. Git projects give every task its own copy, so tasks cannot trip over each other. */
  async function gitHost({ projectId, machineId }: Channel): Promise<string | null> {
    if (projectId === PERSONAL_PROJECT) return null;
    const project = await bb.sdk.projects.get({ projectId });
    const hostId = machineId ?? (project.sources.find((source) => source.isDefault) ?? project.sources[0])?.hostId;
    if (!hostId) return null;
    const found = await bb.sdk.projects.branches({ projectId, hostId }).catch((error) => {
      bb.log.debug(`${projectId} is not a git project: ${message(error)}`);
    });
    return found?.checkout.kind === "branch" || found?.checkout.kind === "detached" ? hostId : null;
  }

  /** A task made just before a crash, whose id was never saved. */
  async function unsavedTask(link: TaskLink, projectId: string) {
    const { tasks } = await tracker(
      "listTasks",
      { projectId, search: link.title },
      z.object({ tasks: z.array(trackerTask.extend({ createdAt: z.string() })) }),
    );
    return tasks.find(
      (t) => t.title === link.title && Date.parse(t.createdAt) >= link.createdAt - 1000 && !store.links.byTask(t.id),
    );
  }

  /** A thread started just before a crash, whose id was never saved. */
  async function unsavedThread(link: TaskLink) {
    const threads = await bb.sdk.threads.list({ originPluginId: bb.pluginId, parentThreadId: link.originThreadId, limit: 100 });
    for (const thread of threads) {
      if (store.links.byThread(thread.id)) continue;
      const metadata = await bb.sdk.threads.getPluginMetadata({ threadId: thread.id });
      if (metadata.taskLinkId === link.id) return thread.id;
    }
    return undefined;
  }

  /** Runs the steps that have not been saved yet, so it is safe to call again after a failure. */
  async function resume(id: string, retrying: boolean): Promise<TaskLink> {
    let link = store.links.get(id)!;
    try {
      const channel = store.get(link.channelId)!;
      const { providerId, model, reasoningLevel, permissionMode } = channel;
      if (!providerId || !model || !reasoningLevel || !permissionMode)
        throw new Error(`${channel.name} has no agent yet. The user can choose one in its Settings.`);

      if (!link.taskId) {
        const projectId = await projectFor(channel);
        const task =
          (retrying ? await unsavedTask(link, projectId) : undefined) ??
          (await mutate("createTask", {
            projectId,
            title: link.title,
            description: `${link.instructions}\n\n**Done when:** ${link.doneWhen}`,
            status: "todo",
          }));
        store.links.set(id, { taskId: task.id, taskKey: task.key });
        link = store.links.get(id)!;
      }

      if (!link.threadId) {
        // A helper works in its task's folder, which may be that task's worktree.
        const shared = link.parentId ? (await bb.sdk.threads.get({ threadId: link.originThreadId })).environmentId : null;
        const gitOn = link.parentId ? null : await gitHost(channel);
        store.links.set(id, { worktree: gitOn ? 1 : 0 });
        const threadId =
          (retrying ? await unsavedThread(link) : undefined) ??
          (
            await bb.sdk.threads.spawn({
              projectId: channel.projectId,
              providerId,
              model,
              reasoningLevel,
              permissionMode,
              environment: shared ? { type: "reuse", environmentId: shared } : gitOn ? worktreeOn(gitOn) : environmentFor(channel),
              parentThreadId: link.originThreadId,
              title: `${link.taskKey}: ${link.title}`,
              pluginMetadata: { role: "task", channelId: channel.id, taskLinkId: id },
              prompt: `${link.title}\n\n${link.instructions}\n\nDone when: ${link.doneWhen}\n\nWhen it is done, call finish_task with the result. Only that hands it in.`,
            })
          ).id;
        store.links.set(id, { threadId });
        await onStart(channel.id, threadId);
      }
      link = store.links.get(id)!;

      await tracker("taskThreadsAttach", { taskId: link.taskId!, threadId: link.threadId! }, z.unknown());
      const task = await getTask(link.taskId!);
      // The agent may already have finished, or the user may have changed it.
      if (task && ["backlog", "todo"].includes(task.status))
        await mutate("updateTask", { taskId: task.id, status: "in_progress", authorName: channel.name });
      store.links.set(id, { lastError: null, ready: 1 });
      return store.links.get(id)!;
    } catch (error) {
      store.links.set(id, { lastError: message(error) });
      throw error;
    } finally {
      changed();
    }
  }

  /** Starts a helper for a task, in the same folder, so its files are there when the task joins the results. */
  async function help(threadId: string, input: { title: string; instructions: string; doneWhen: string }) {
    const lead = store.links.byThread(threadId);
    if (!lead) throw new Error("Only a task can start helpers.");
    if (lead.parentId) throw new Error("A helper cannot start helpers of its own. Do this part yourself.");
    if (store.links.helpersOf(lead.id).length >= MAX_HELPERS) throw new Error(`A task can have at most ${MAX_HELPERS} helpers. Do the rest yourself.`);
    return create(store.get(lead.channelId)!, threadId, input, lead.id);
  }

  function create(channel: Channel, originThreadId: string, input: { title: string; instructions: string; doneWhen: string }, parentId: string | null = null) {
    return inOrder(async () => {
      const key = createHash("sha256")
        .update(JSON.stringify([originThreadId, channel.id, input.title.toLowerCase(), input.instructions]))
        .digest("hex");
      const existing = store.links.byKey(key);
      if (existing?.ready) return { link: existing, created: false };
      const id = existing?.id ?? randomUUID();
      // The chat can be replaced while this waits for its turn.
      if (!existing) store.links.create({ id, requestKey: key, channelId: channel.id, originThreadId: store.currentChat(originThreadId), parentId, ...input });
      return { link: await resume(id, existing !== undefined), created: true };
    });
  }

  async function userWroteSince(threadId: string, time: number) {
    const { rows } = await bb.sdk.threads.timeline({ threadId });
    return rows.some((row) => row.kind === "conversation" && row.role === "user" && row.initiator === "user" && row.createdAt > time);
  }

  function plan(threadId: string, steps: Step[]) {
    const link = store.links.byThread(threadId);
    if (!link || link.parentId) throw new Error("Only a task has a plan.");
    store.links.set(link.id, { steps: JSON.stringify(steps) });
    changed();
  }
  const stepsOf = (link: TaskLink) => z.array(stepSchema).catch([]).parse(JSON.parse(link.steps));

  async function finish(threadId: string, summary: string, decisions: string[], files: string[], leftForUser = false) {
    const link = store.links.byThread(threadId);
    if (!link?.taskId) throw new Error("This chat is not working on a task.");
    const task = await getTask(link.taskId);
    if (!task) throw new Error("This task was deleted from the tracker.");
    // Someone who writes in a closed task's chat wants more from it. An agent alone cannot reopen it.
    if (["done", "canceled"].includes(task.status) && !(await userWroteSince(threadId, Date.parse(task.updatedAt))))
      throw new Error(`${task.key} is already ${task.status}. Leave it that way.`);
    const channel = store.get(link.channelId)!;
    // A helper's result goes to its task, so there is nothing for the user to review. A coding task, or one with something left for the user, waits for review even when the channel closes simple tasks automatically.
    const closes = !link.parentId && channel.closeFinished && link.worktree !== 1 && !leftForUser;
    const status: "done" | "in_review" = link.parentId || closes ? "done" : "in_review";
    await mutate("updateTask", { taskId: task.id, status, authorName: channel.name });
    store.links.close(link.id, status === "done");
    // Freeing the key lets the same request be made again later.
    store.links.set(link.id, { summary, decisions: JSON.stringify(decisions), files: JSON.stringify(files), requestKey: `finished:${link.id}`,
      // Handing in ends the current step. Steps it never reached stay open, because nobody said they were done.
      steps: JSON.stringify(stepsOf(link).map((step) => (step.state === "now" ? { ...step, state: "done" } : step))) });
    await tracker("createComment", { taskId: task.id, body: summary, notify: false }, z.unknown()).catch((error) =>
      bb.log.warn(`Result of ${task.key} was saved but not added as a comment: ${message(error)}`),
    );
    changed();
    return { key: task.key, status, autoClosed: closes };
  }

  async function view(channelId: string | null, also: string | null = null): Promise<TaskView[]> {
    const links = store.links.list(channelId, also);
    const [live, tasks] = await Promise.all([
      liveThreads(links.flatMap((l) => l.threadId ?? [])),
      Promise.all(links.map((l) => (l.taskId ? getTask(l.taskId) : null))),
    ]);
    const states = links.map((link, i) => taskState(link, tasks[i]!, live.get(link.threadId ?? "")));
    /** A task that waits for its helpers is quiet, but not stopped. */
    const helped = (id: string) =>
      links.some(
        (l, i) =>
          l.parentId === id &&
          // bb takes a few seconds to wake the task after its last helper finished.
          (["working", "needs-input"].includes(states[i]!) || (states[i] === "done" && Date.now() - Date.parse(tasks[i]!.updatedAt) < 60_000)),
      );
    return links.map((link, i) => {
      const state = states[i] === "stopped" && helped(link.id) ? "working" : states[i]!;
      const closed = state === "done" || state === "canceled";
      if (closed !== link.closed) store.links.close(link.id, closed);
      return {
        id: link.id,
        key: link.taskKey,
        title: tasks[i]?.title ?? link.title,
        channelId: link.channelId,
        parentId: link.parentId,
        state,
        summary: link.summary,
        error: link.lastError,
        threadId: live.has(link.threadId ?? "") ? link.threadId : null,
        code: link.worktree === 1,
        steps: stepsOf(link),
        risk: null,
        updatedAt: tasks[i] ? Date.parse(tasks[i].updatedAt) : link.createdAt,
      };
    });
  }

  async function details(id: string): Promise<TaskDetails> {
    const link = store.links.get(id);
    if (!link) throw new Error("That task no longer exists.");
    const decisions = z.array(z.string()).catch([]).parse(JSON.parse(link.decisions));
    if (!link.threadId) return { now: null, decisions, files: [] };
    const { rows } = await bb.sdk.threads.timeline({ threadId: link.threadId, includeNestedRows: true });
    const flat = (each: typeof rows): typeof rows => each.flatMap((row) => (row.kind === "turn" ? flat(row.children ?? []) : [row]));
    const files = new Map<string, boolean>();
    let now: string | null = null;
    for (const row of flat(rows)) {
      if (row.kind !== "work") continue;
      if (row.workKind === "file-read") files.set(row.path, files.get(row.path) ?? false);
      if (row.workKind === "file-change") files.set(row.change.path, true);
      if (row.status !== "pending") continue;
      if (row.workKind === "file-read") now = `Reading ${row.path}`;
      else if (row.workKind === "file-change") now = `Editing ${row.change.path}`;
      else if (row.workKind === "command") now = row.description ?? `Running ${row.command}`;
      else now = ("presentation" in row && row.presentation?.label.pending) || "Working";
    }
    return { now: now && now.slice(0, 200), decisions, files: [...files].map(([path, changed]) => ({ path, changed })).slice(0, 100) };
  }

  async function act(id: string, action: "done" | "cancel" | "retry"): Promise<void> {
    const link = store.links.get(id);
    if (!link) throw new Error("That task no longer exists.");
    if (action === "retry") {
      // bb interrupts running chats when it restarts, and waits for a retry.
      if (link.ready && link.threadId) await bb.sdk.threads.retry({ threadId: link.threadId });
      else await inOrder(() => resume(id, true));
      changed();
      return;
    }
    if (action === "cancel") for (const helper of store.links.helpersOf(id)) if (!helper.closed) await act(helper.id, "cancel");
    if (action === "cancel" && link.threadId) {
      const thread = (await liveThreads([link.threadId])).get(link.threadId);
      if (thread && !["idle", "error"].includes(thread.status)) await bb.sdk.threads.stop({ threadId: thread.id });
    }
    if (link.taskId && (await getTask(link.taskId)))
      await mutate("updateTask", { taskId: link.taskId, status: action === "done" ? "done" : "canceled", authorName: "You" });
    if (!link.taskId || !link.threadId) store.links.remove(id);
    else {
      store.links.set(id, { requestKey: `finished:${id}` });
      store.links.close(id, true);
    }
    changed();
  }

  /** Says something in a task's own chat. Null if it is busy, unless this is a change request, which waits its turn. A change request also reopens a task that was done. */
  async function say(id: string, text: string, change: true): Promise<Said>;
  async function say(id: string, text: string, change: false): Promise<Said | null>;
  async function say(id: string, text: string, change: boolean): Promise<Said | null> {
    const link = store.links.get(id);
    if (!link) throw new Error("That task no longer exists.");
    if (!link.threadId) throw new Error(`${link.taskKey ?? "That task"} has no chat yet. The user can try it again under Tasks.`);
    const thread = (await liveThreads([link.threadId])).get(link.threadId);
    if (!thread) throw new Error(`${link.taskKey ?? "That task"}'s chat is gone. Start a new task instead.`);
    const waiting = thread.hasPendingInteraction;
    const queued = waiting || !["idle", "error"].includes(thread.status);
    if (queued && !change) return null;
    let reopened = false;
    if (change) {
      const task = link.taskId ? await getTask(link.taskId) : null;
      if (!task) throw new Error("This task was deleted from the tracker.");
      if (["done", "canceled", "in_review"].includes(task.status)) {
        await mutate("updateTask", { taskId: task.id, status: "in_progress", authorName: "You" });
        store.links.close(id, false);
        reopened = true;
      }
    }
    await bb.sdk.threads.send({ threadId: thread.id, mode: "queue-if-active", input: [{ type: "text", text, mentions: [] }] });
    changed();
    return { queued, waiting, reopened };
  }

  /** Results go to the parent chat, so open tasks follow a channel to its new chat. */
  async function moveOrigin(from: string, to: string) {
    for (const link of store.links.openFrom(from)) {
      store.links.set(link.id, { originThreadId: to });
      if (link.threadId)
        await bb.sdk.threads
          .update({ threadId: link.threadId, parentThreadId: to })
          .catch((error) => bb.log.warn(`${link.taskKey} still reports to the old chat: ${message(error)}`));
    }
  }

  /** In bb a task can still belong to an old chat of its channel. Give it to the current one before its next result is due. */
  async function rejoin(thread: { id: string; parentThreadId: string | null }) {
    const link = store.links.byThread(thread.id);
    if (!link?.ready) return;
    // A finished task stays with its old chat until someone asks it for more.
    const originThreadId = store.currentChat(link.originThreadId);
    if (originThreadId !== link.originThreadId) store.links.set(link.id, { originThreadId });
    if (thread.parentThreadId === originThreadId) return;
    // With its notifications off for the move, bb does not tell the old copy, which would answer.
    await bb.sdk.threads
      .update({ threadId: thread.id, parentThreadId: originThreadId, parentNotifications: "off" })
      .then(() => bb.sdk.threads.update({ threadId: thread.id, parentNotifications: "auto" }))
      .catch((error) => bb.log.warn(`${link.taskKey} cannot report to its chat: ${message(error)}`));
  }

  // A restart can interrupt create_task. Finish what already has a thread, and never start new work unasked.
  bb.background.service("repair-tasks", {
    async start(signal) {
      for (const { id } of store.links.unready()) {
        if (signal.aborted) return;
        await inOrder(async () => {
          const link = store.links.get(id);
          if (!link || link.ready) return;
          const threadId = link.threadId ?? (link.taskId ? await unsavedThread(link) : undefined);
          if (threadId) {
            store.links.set(id, { threadId });
            await resume(id, true);
          } else store.links.set(id, { lastError: link.lastError ?? "bb restarted before this task's chat started." });
        }).catch((error) => bb.log.warn(`Could not repair task ${id}: ${message(error)}`));
      }
      changed();
    },
  });

  return { create, help, plan, finish, view, details, act, say, moveOrigin, rejoin };
}
