import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { listAgents } from "./agents";
import { groupName, memoryText, settingsSchema, stepSchema, type Channel, type ChannelView, type Settings } from "./contract";
import type { Store } from "./store";
import type { createSchedules } from "./schedules";
import type { createLibrary } from "./library";
import type { createTasks } from "./tasks";
import type { createReviews } from "./review";
import { message } from "./lib/message";

const COLORS = ["#3b82f6", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899"];
const MODES = settingsSchema.shape.permissionMode.options;

type Deps = {
  store: Store;
  tasks: ReturnType<typeof createTasks>;
  reviews: Pick<ReturnType<typeof createReviews>, "asked" | "handedIn">;
  schedules: ReturnType<typeof createSchedules>;
  library: ReturnType<typeof createLibrary>;
  remember(channelId: string, text: string): void;
  noting(threadId: string, change: () => void): void;
  save(input: { id: string | null; settings: Settings; newChat: boolean; group?: string | null }): Promise<{ result: string; id: string | null }>;
  status(channels: Channel[]): Promise<ChannelView["status"][]>;
};

export const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const names = (items: { name: string }[]) => items.map((item) => item.name).join(", ") || "none";

export function registerChannelTools(bb: BbPluginApi, { store, save, tasks, reviews, schedules, library, remember, noting, status }: Deps) {
  /** The caller is found by its thread, because thread metadata can be forged. */
  function callerOf(threadId: string): Channel {
    const caller = store.list().find((channel) => channel.threadId === threadId);
    if (!caller) throw new Error("This chat is not a current Hearth chat.");
    return caller;
  }
  function everything(threadId: string): Channel {
    const caller = callerOf(threadId);
    if (caller.kind !== "everything") throw new Error("Only the Everything chat can create or change channels.");
    return caller;
  }

  /** The channel new work or a change goes to. A channel's own chat can only pick itself. */
  function targetOf(threadId: string, channel: string | undefined, action = "start tasks for"): Channel {
    const caller = callerOf(threadId);
    const choices = store.list().filter((c) => c.kind === "channel" && !c.archived);
    const target =
      caller.kind === "channel" && (!channel || same(channel, caller.name))
        ? caller
        : caller.kind === "everything" && channel
          ? choices.find((c) => same(c.name, channel))
          : undefined;
    if (!target)
      throw new Error(
        caller.kind === "channel"
          ? `This chat can only ${action} ${caller.name}. Tell the user which channel fits.`
          : `Choose one of these channels, or ask the user if none fits: ${choices.map((c) => `${c.name} (${c.purpose.slice(0, 150)})`).join("; ") || "there are none yet"}.`,
      );
    return target;
  }

  async function agents() {
    const providers = await listAgents(bb);
    return providers.map((p) => ({ id: p.id, name: p.displayName, permissionModes: p.capabilities.permissionModes }));
  }

  /** Agent settings for a channel: what was asked for, otherwise what `base` already uses. */
  async function agentSettings(base: Channel, ceiling: Channel, wanted: { agent?: string; model?: string }) {
    const available = await agents();
    const agent = available.find((a) => (wanted.agent ? same(a.id, wanted.agent) || same(a.name, wanted.agent) : a.id === base.providerId));
    if (!agent) throw new Error(`Unknown agent. Available: ${names(available)}.`);
    const keep = agent.id === base.providerId;

    // An agent must not hand out more access than it has itself.
    const limit = MODES.indexOf(ceiling.permissionMode ?? "accept-edits");
    const permissionMode =
      keep && base.permissionMode ? base.permissionMode : agent.permissionModes.find((mode) => MODES.indexOf(mode) <= limit);
    if (!permissionMode)
      throw new Error(`${agent.name} would need more access than this chat has. The user can choose it in the channel's Settings.`);

    if (keep && !wanted.model && base.model && base.reasoningLevel)
      return { providerId: agent.id, permissionMode, model: base.model, reasoningLevel: base.reasoningLevel };
    const { models, modelLoadError } = await bb.sdk.providers.models(
      base.machineId ? { providerId: agent.id, hostId: base.machineId } : { providerId: agent.id },
    );
    const model = wanted.model
      ? models.find((m) => same(m.model, wanted.model!) || same(m.displayName, wanted.model!))
      : (models.find((m) => m.isDefault) ?? models[0]);
    if (!model)
      throw new Error(
        modelLoadError
          ? `${agent.name} is not ready: ${modelLoadError.detail ?? modelLoadError.code}`
          : `Unknown model for ${agent.name}. Available: ${models.slice(0, 40).map((m) => m.displayName).join(", ") || "none"}.`,
      );
    return { providerId: agent.id, permissionMode, model: model.model, reasoningLevel: model.defaultReasoningEffort };
  }

  bb.agents.registerTool({
    name: "list_channels",
    description:
      "Describe this Hearth workspace: which chat this is, every channel with its purpose, agent, status and open tasks, and the agents available for new channels.",
    presentation: { label: { pending: "Checking channels", completed: "Checked channels" } },
    parameters: z.object({}),
    async execute(_input, { threadId }) {
      const caller = callerOf(threadId);
      const channels = store.list();
      // Without the Tasks plugin the rest is still worth knowing.
      const [statuses, open, planned] = await Promise.all([
        status(channels),
        tasks.view(null).catch(() => []),
        schedules.view().catch(() => []),
      ]);
      return JSON.stringify({
        this_chat: caller.name,
        channels: channels.map((c, i) => ({
          name: c.name,
          purpose: c.kind === "everything" ? "Main chat and coordinator" : c.purpose.slice(0, 300),
          agent: c.providerId,
          model: c.model,
          permissions: c.permissionMode,
          status: c.id === caller.id ? "this chat" : statuses[i],
          group: c.group,
          archived: c.archived,
          tasks: open
            .filter((t) => t.channelId === c.id && t.state !== "done" && t.state !== "canceled")
            .slice(0, 20)
            .map(({ key, title, state }) => ({ key, title, state })),
          schedules: planned.filter((s) => s.channelId === c.id).map(({ title, cron, on }) => ({ title, cron, on })),
        })),
        agents: await agents(),
      });
    },
  });

  bb.agents.registerTool({
    name: "channel_status",
    description:
      "Find out what is going on. Without a channel: every channel's summary and open tasks. With one: also its last reply and recent task results.",
    presentation: { label: { pending: "Checking status", completed: "Checked status" } },
    parameters: z.object({ channel: z.string().optional().describe("Channel name. Omit for all channels.") }),
    async execute({ channel: name }, { threadId }) {
      if (callerOf(threadId).kind !== "everything") throw new Error("Only the Everything chat can check other channels.");
      const all = store.list().filter((c) => c.kind === "channel");
      const channels = all.filter((c) => (name ? same(c.name, name) : !c.archived));
      if (name && !channels.length) throw new Error(`No channel named ${name}. Channels: ${names(all)}.`);
      const [statuses, found] = await Promise.all([
        status(channels),
        tasks.view(name ? channels[0]!.id : null).catch(() => null),
      ]);
      const lastReply =
        name && channels[0]!.threadId
          ? (await bb.sdk.threads.output({ threadId: channels[0]!.threadId }).catch(() => null))?.output
          : undefined;
      return JSON.stringify({
        ...(found ? {} : { note: "Tasks could not be loaded." }),
        channels: channels.map((c, i) => ({
          name: c.name,
          purpose: c.purpose.slice(0, 300),
          status: statuses[i],
          summary: c.summary,
          summary_updated: c.summaryUpdatedAt && new Date(c.summaryUpdatedAt).toISOString(),
          ...(lastReply ? { last_reply: lastReply.slice(0, 2000) } : {}),
          tasks: found
            ?.filter((t) => t.channelId === c.id && (name || (t.state !== "done" && t.state !== "canceled")))
            .slice(0, 20)
            .map(({ key, title, state, summary }) => ({ key, title, state, ...(name && summary ? { result: summary.slice(0, 1000) } : {}) })),
        })),
      });
    },
  });

  bb.agents.registerTool({
    name: "search_workspace",
    description: "Find earlier work: channels, chats, tasks and files in the Library that contain every word given.",
    presentation: { label: { pending: "Searching", completed: "Searched" } },
    parameters: z.object({ query: z.string().trim().min(2).max(200).describe("A few words that would be in it") }),
    async execute({ query }, { threadId }) {
      const caller = callerOf(threadId);
      const hits = (await library.search(query)).filter((h) => caller.kind === "everything" || h.channelId === caller.id);
      return JSON.stringify(
        hits.map(({ kind, title, note, channelId, to, at }) => ({
          kind, title, note, channel: store.get(channelId)?.name, updated: at && new Date(at).toISOString(),
          ...(kind === "file" ? { path: store.library.get(to!.slice("item/".length))?.path } : {}),
        })),
      );
    },
  });

  bb.agents.registerTool({
    name: "create_task",
    description: "Start a piece of real work in its own chat. It reports back to its channel's chat when it finishes.",
    // Antigravity hides unmarked tools behind a search, and starting tasks must not depend on finding this one.
    experimental_alwaysListed: true,
    presentation: { label: { pending: "Starting task", completed: "Started task" } },
    parameters: z.object({
      title: z.string().trim().min(1).max(120),
      instructions: z.string().trim().min(1).max(20000).describe("Everything the task needs. It cannot see this chat."),
      done_when: z.string().trim().min(1).max(2000),
      channel: z.string().optional().describe("Channel name. Required in Everything."),
    }),
    async execute({ title, instructions, done_when, channel }, { threadId }) {
      const target = targetOf(threadId, channel);
      // The work belongs to its channel, so it reports to that chat. Only a channel without a chat leaves it here.
      const chat = target.threadId !== threadId && (await status([target]))[0] !== "none" ? target.threadId : null;
      const { link, created } = await tasks.create(target, chat ?? threadId, { title, instructions, doneWhen: done_when });
      if (!created) return `${link.taskKey} already exists for this exact request, so nothing new was started.`;
      const started = `Started ${link.taskKey} in ${target.name}: ${link.title}.`;
      if (!chat) return `${started} The result will arrive here.`;
      // The channel's agent has to know the work to talk about it. The task runs either way.
      await bb.sdk.threads
        .send({
          // It may have been replaced while the task waited for its turn.
          threadId: store.currentChat(chat),
          mode: "queue-if-active",
          input: [
            {
              type: "text",
              visibility: "agent-only",
              mentions: [],
              text: `The user asked for this in Everything, and it is already running as task ${link.taskKey} of this channel. Its result will arrive here, and the user will talk about it here. Do not start it again and do not use tools. Reply with one or two short sentences to the user: what was started and what it will deliver.\n\nTask: ${title}\n\n${instructions}\n\nDone when: ${done_when}`,
            },
          ],
        })
        .catch((error) => bb.log.warn(`${target.name} was not told about ${link.taskKey}: ${message(error)}`));
      return `${started} The result and all further talk about it go to that channel, not here. Link for the user: [${target.name}](/threads/${store.currentChat(chat)})`;
    },
  });

  bb.agents.registerTool({
    name: "change_task",
    description:
      "Send a change or more instructions to a task that already exists. It goes to the task's own chat; use it instead of create_task for work that is already a task. A finished or in-review task is reopened for the change.",
    presentation: { label: { pending: "Sending the change", completed: "Sent the change" } },
    parameters: z.object({
      task: z.string().trim().min(1).describe("Task key from list_channels or channel_status, such as AB-12"),
      change: z.string().trim().min(1).max(20000).describe("What to change or add. The task cannot see this chat."),
      channel: z.string().optional().describe("Channel name. Required in Everything."),
    }),
    async execute({ task: wanted, change, channel }, { threadId }) {
      const caller = callerOf(threadId);
      const target = targetOf(threadId, channel, "change tasks for");
      const link = store.links.byTaskKey(wanted);
      if (!link) {
        const known = store.links
          .list(target.id)
          .filter((l) => l.taskKey && !l.parentId)
          .map((l) => `${l.taskKey} (${l.title})`)
          .join(", ");
        throw new Error(`No task ${wanted} in ${target.name}. It has: ${known || "none"}.`);
      }
      const key = link.taskKey!;
      if (link.channelId !== target.id)
        throw new Error(
          caller.kind === "everything"
            ? `${key} is in ${store.get(link.channelId)?.name ?? "another channel"}, not ${target.name}.`
            : `${key} belongs to ${store.get(link.channelId)?.name ?? "another channel"}. This chat can only change tasks in ${target.name}.`,
        );
      if (link.parentId) {
        const parent = store.links.get(link.parentId);
        throw new Error(`${key} is a helper of ${parent?.taskKey ?? "another task"}. Change ${parent?.taskKey ?? "that task"} instead.`);
      }

      const said = await tasks.say(
        link.id,
        `The user asks for this change from the ${caller.name} chat:\n\n${change}\n\nMake the change, then call finish_task with the result.`,
        true,
      );
      // The chat does not wait for the new checks.
      void reviews.asked(link.id, change).catch((error) => bb.log.warn(`No checks for ${key}: ${message(error)}`));
      const answer: string[] = [];
      if (said.reopened) answer.push(`Reopened ${key} for the change.`);
      if (said.waiting)
        answer.push(
          said.reopened
            ? "It is waiting on the user, so it will see the change once the user answers."
            : `${key} is waiting on the user. The change is queued, and it will see it once the user answers.`,
        );
      else if (said.later) answer.push(`${said.reopened ? "It" : key} hit a limit and goes on by itself. It will see the change then.`);
      else if (said.queued)
        answer.push(
          said.reopened
            ? "It is still working, so it will see the change after its current step."
            : `${key} is still working. The change is queued, and it will see it after its current step.`,
        );
      else if (!said.reopened) answer.push(`Sent the change to ${key}.`);
      const arrives = store.currentChat(link.originThreadId);
      if (arrives === threadId) answer.push("Its result will arrive here.");
      else {
        const there = store.get(store.channelOfChat(arrives) ?? "");
        answer.push(
          there
            ? `Its result will arrive in ${there.name}, not here. Link for the user: [${there.name}](/threads/${arrives})`
            : "Its result will arrive in the chat that started it, not here.",
        );
      }
      return answer.join(" ");
    },
  });

  bb.agents.registerTool({
    name: "create_schedule",
    description: "Plan a task that starts by itself at set times. It is created switched off, and only the user can switch it on.",
    presentation: { label: { pending: "Planning", completed: "Planned" } },
    parameters: z.object({
      title: z.string().trim().min(1).max(120),
      instructions: z.string().trim().min(1).max(20000).describe("Everything each run needs. It cannot see this chat or earlier runs."),
      done_when: z.string().trim().min(1).max(2000),
      cron: z.string().trim().min(1).max(100).describe("When, as five cron fields in the user's own time zone. 0 8 * * 1-5 is weekdays at 8:00."),
      channel: z.string().optional().describe("Channel name. Required in Everything."),
      file: z.string().optional().describe("Title or path of a file in the Library to keep up to date. Each run then updates that file instead of starting a task."),
    }),
    async execute({ title, instructions, done_when, cron, channel, file }, { threadId }) {
      const target = targetOf(threadId, channel);
      const files = store.library.list().filter((f) => f.channelId === target.id);
      const item = file ? files.find((f) => same(f.title, file) || f.path === file || f.path.endsWith(`/${file}`)) : undefined;
      if (file && !item) throw new Error(`No such file in ${target.name}. It has: ${files.slice(0, 30).map((f) => f.title).join(", ") || "none yet"}.`);
      if ((await schedules.view()).some((s) => s.channelId === target.id && same(s.title, title)))
        throw new Error(`${target.name} already has a schedule named ${title}. The user can change it under Tasks, Scheduled.`);
      await schedules.saveTask(null, target, { title, instructions, doneWhen: done_when, cron, itemId: item?.id });
      return `Planned ${JSON.stringify(title)} in ${target.name}. It is off. Tell the user to switch it on under Tasks, Scheduled.${
        target.permissionMode === "full" ? ` Also tell them that ${target.name}'s agent has full access and will not ask before running commands, even when nobody is watching.` : ""
      }`;
    },
  });

  bb.agents.registerTool({
    name: "stop_schedule",
    description: "Switch a schedule off. Nothing is deleted.",
    presentation: { label: { pending: "Switching off", completed: "Switched off" } },
    parameters: z.object({ title: z.string(), channel: z.string().optional().describe("Channel name. Required in Everything.") }),
    async execute({ title, channel }, { threadId }) {
      const target = targetOf(threadId, channel);
      const planned = (await schedules.view()).filter((s) => s.channelId === target.id);
      const found = planned.find((s) => same(s.title, title));
      if (!found) throw new Error(`No such schedule in ${target.name}. It has: ${planned.map((s) => s.title).join(", ") || "none"}.`);
      await schedules.toggle(found.id, false);
      return `Switched off ${JSON.stringify(found.title)}.`;
    },
  });

  bb.agents.registerTool({
    name: "finish_task",
    description:
      "Hand in this task's result. Call it once the work meets Done when. A coding task, or one with left_for_user set, waits for the user to review it. Other tasks close themselves when the channel closes finished tasks automatically.",
    presentation: { label: { pending: "Handing in result", completed: "Handed in result" } },
    parameters: z.object({
      summary: z.string().trim().min(1).max(4000).describe("What was done, with links or file paths"),
      decisions: z.array(z.string().trim().min(1).max(300)).max(10).optional().describe("Choices you made that the user may want to know about, one sentence each"),
      files: z.array(z.string().trim().min(1).max(1000)).max(50).optional().describe("Paths of the documents, pages, images or data files you made for the user, for their Library. Leave out source code and helper files."),
      left_for_user: z.boolean().optional().describe("true when something is still left for the user to do or decide, such as steps they must run or a choice they must make. The task then waits for the user to review it."),
    }),
    async execute({ summary, decisions, files, left_for_user }, { threadId }) {
      const { key, autoClosed } = await tasks.finish(threadId, summary, decisions ?? [], files ?? [], left_for_user ?? false);
      reviews.handedIn(threadId);
      return `${key} is ${autoClosed ? "done" : "ready for the user to review"}. Repeat the summary as your final message.`;
    },
  });

  bb.agents.registerTool({
    name: "update_plan",
    description: "Show the user this task's plan and how far it is. Send every step each time, in order, with the one you are working on as now.",
    presentation: { label: { pending: "Updating the plan", completed: "Updated the plan" } },
    parameters: z.object({ steps: z.array(stepSchema).min(1).max(12) }),
    async execute({ steps }, { threadId }) {
      tasks.plan(threadId, steps);
      return "The user sees the plan. Go on with the work.";
    },
  });

  bb.agents.registerTool({
    name: "create_subtask",
    description: "Give one part of this task to a helper that works at the same time, in the same folder. Its result arrives here.",
    presentation: { label: { pending: "Starting helper", completed: "Started helper" } },
    parameters: z.object({
      title: z.string().trim().min(1).max(120),
      instructions: z.string().trim().min(1).max(20000).describe("Everything the helper needs, with the files it may change. It cannot see this chat."),
      done_when: z.string().trim().min(1).max(2000),
    }),
    async execute({ title, instructions, done_when }, { threadId }) {
      const { link, created } = await tasks.help(threadId, { title, instructions, doneWhen: done_when });
      return created ? `Started ${link.taskKey}: ${link.title}. Start the other parts, then end your turn. The result will arrive here.` : `${link.taskKey} already does exactly this.`;
    },
  });

  /** The channel a chat or task keeps notes for. */
  const notesOf = (threadId: string) => store.links.byThread(threadId)?.channelId ?? callerOf(threadId).id;

  bb.agents.registerTool({
    name: "remember",
    description: "Save one lasting fact for later chats and tasks in this channel. In Everything it holds for every channel. The user can read and delete it.",
    presentation: { label: { pending: "Saving a note", completed: "Saved a note" } },
    parameters: z.object({ note: memoryText.describe("One fact, in one sentence") }),
    async execute({ note }, { threadId }) {
      noting(threadId, () => remember(notesOf(threadId), note));
      return "Saved.";
    },
  });

  bb.agents.registerTool({
    name: "forget",
    description: "Delete a saved note that is wrong or that the user wants gone.",
    presentation: { label: { pending: "Removing a note", completed: "Removed a note" } },
    parameters: z.object({ note: z.string().trim().min(1).describe("The note's text, or a part of it that only fits one") }),
    async execute({ note }, { threadId }) {
      const channelId = notesOf(threadId);
      const found = store.memories.of(channelId).filter((m) => m.text.toLowerCase().includes(note.toLowerCase()));
      if (found.length !== 1) throw new Error(found.length ? `That fits ${found.length} notes. Give more of it.` : "There is no such note here.");
      noting(threadId, () => store.memories.remove(channelId, found[0]!.id));
      bb.realtime.publish("changed", null);
      return "Removed.";
    },
  });

  bb.agents.registerTool({
    name: "create_channel",
    description:
      "Create a channel: a topic with its own long-running chat. It uses the same agent and model as Everything unless another is given.",
    presentation: { label: { pending: "Creating channel", completed: "Created channel" } },
    parameters: z.object({
      name: settingsSchema.shape.name.describe("Short topic name"),
      purpose: settingsSchema.shape.purpose.min(1).describe("One or two sentences on what belongs in this channel"),
      icon: settingsSchema.shape.icon.optional().describe("The icon that suits the topic best"),
      group: groupName.optional().describe("Group to list it under. Only if the user asked."),
      agent: z.string().optional().describe("Agent name or id from list_channels. Omit unless the user named one."),
      model: z.string().optional().describe("Model name or id. Omit unless the user named one."),
    }),
    async execute({ name, purpose, icon, group, agent, model }, { threadId }) {
      const caller = everything(threadId);
      const channels = store.list();
      const settings: Settings = {
        name,
        purpose,
        color: COLORS[channels.length % COLORS.length]!,
        icon: icon ?? "MessageSquare",
        projectId: caller.projectId,
        machineId: caller.machineId,
        closeFinished: false,
        ...(await agentSettings(caller, caller, { agent, model })),
      };
      const { id } = await save({ id: null, settings, newChat: false, group });
      const started = store.get(id!)?.threadId;
      return `Created the channel ${name} on ${settings.providerId} with ${settings.model}. ${
        started ? "Its chat is ready in the channel list." : "Its chat did not start. The user can open the channel to see why and try again."
      }`;
    },
  });

  bb.agents.registerTool({
    name: "update_channel",
    description:
      "Rename a channel, change its purpose, agent, model or group, switch whether finished simple tasks close automatically, or archive or restore it. A new purpose or agent replaces its chat with a new one that gets a summary; the old chat is kept.",
    presentation: { label: { pending: "Updating channel", completed: "Updated channel" } },
    parameters: z.object({
      channel: z.string().describe("Current channel name"),
      name: settingsSchema.shape.name.optional(),
      purpose: settingsSchema.shape.purpose.min(1).optional(),
      icon: settingsSchema.shape.icon.optional(),
      agent: z.string().optional(),
      model: z.string().optional(),
      group: z.string().trim().max(60).optional().describe("Group to move it to, new or existing. Empty takes it out of its group."),
      close_finished: z.boolean().optional().describe("true to close finished simple tasks automatically; coding tasks and tasks with something left for the user still wait for review"),
      archived: z.boolean().optional().describe("true to archive, false to restore"),
      user_agreed_to_new_chat: z.boolean().optional().describe("Set only after the user agreed to replace the chat"),
    }),
    async execute(input, { threadId }) {
      const caller = everything(threadId);
      const channels = store.list();
      const target = channels.find((c) => same(c.name, input.channel));
      if (!target) throw new Error(`No channel named ${input.channel}. Channels: ${names(channels)}.`);
      if (target.kind === "everything") throw new Error("Everything can only be changed by the user, in its Settings.");

      const done: string[] = [];
      if (input.name || input.purpose || input.icon || input.agent || input.model || input.close_finished !== undefined) {
        const settings: Settings = {
          name: input.name ?? target.name,
          purpose: input.purpose ?? target.purpose,
          color: target.color,
          icon: input.icon ?? target.icon,
          projectId: target.projectId,
          machineId: target.machineId,
          closeFinished: input.close_finished ?? target.closeFinished,
          ...(await agentSettings(target, caller, input)),
        };
        let { result } = await save({ id: target.id, settings, newChat: false });
        if (result === "needs-new-chat" && input.user_agreed_to_new_chat)
          ({ result } = await save({ id: target.id, settings, newChat: true }));
        if (result === "needs-new-chat")
          return `Nothing was changed. This replaces ${target.name}'s chat with a new one that starts from a summary. The old chat stays under Past chats. Ask the user if that is fine, then call again with user_agreed_to_new_chat.`;
        const renamed = Boolean(input.name || input.purpose || input.icon || input.agent || input.model);
        if (result === "switching") done.push("Saving, and moving to a new chat now");
        else if (renamed) done.push("Saved the changes");
        if (input.close_finished !== undefined)
          done.push(input.close_finished ? "Finished simple tasks will close automatically" : "Finished tasks will wait for review");
      }
      if (input.group !== undefined) {
        store.setGroup(target.id, input.group || null);
        done.push(input.group ? `Moved it to ${input.group}` : "Took it out of its group");
      }
      if (input.archived !== undefined) {
        store.archive(target.id, input.archived);
        done.push(input.archived ? "Archived it" : "Restored it");
      }
      bb.realtime.publish("changed", null);
      return done.length ? `${done.join(". ")}.` : "Nothing to change.";
    },
  });
}
