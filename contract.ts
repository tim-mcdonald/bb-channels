import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { PullRequest, Review } from "./review/protocol";
import { CHANNEL_ICONS } from "./icons";

export const PERSONAL_PROJECT = "proj_personal";

export const settingsSchema = z.object({
  name: z.string().trim().min(1).max(60),
  purpose: z.string().trim().max(2000),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  icon: z.enum(CHANNEL_ICONS),
  providerId: z.string().min(1),
  model: z.string().min(1),
  reasoningLevel: z.string().min(1),
  permissionMode: z.enum(["accept-edits", "auto", "full"]),
  projectId: z.string().min(1),
  machineId: z.string().min(1).nullable(),
  /** Close simple tasks when they finish instead of waiting for review. Coding tasks and tasks with something left for the user still wait. */
  closeFinished: z.boolean(),
});
export type Settings = z.infer<typeof settingsSchema>;
export const groupName = z.string().trim().min(1).max(60);

const channelSchema = settingsSchema.extend({
  id: z.string(),
  kind: z.enum(["everything", "channel"]),
  // Null until an agent has been chosen, which only happens for a new Everything.
  providerId: z.string().nullable(),
  model: z.string().nullable(),
  reasoningLevel: z.string().nullable(),
  permissionMode: settingsSchema.shape.permissionMode.nullable(),
  threadId: z.string().nullable(),
  /** A heading in the channel list. It exists as long as a channel is in it. */
  group: z.string().nullable(),
  archived: z.boolean(),
  summary: z.string().nullable(),
  summaryUpdatedAt: z.number().nullable(),
});
export type Channel = z.infer<typeof channelSchema>;

const channelViewSchema = channelSchema.extend({
  status: z.enum(["none", "idle", "working", "needs-input", "failed", "unread", "switching"]),
  error: z.string().nullable(),
  // The chat started before Hearth last changed what it tells agents.
  outdated: z.boolean(),
  /** Its chat hit a limit and bb tries again at this time. */
  continuesAt: z.number().nullable(),
  pastChats: z.array(z.object({ threadId: z.string(), endedAt: z.number() })),
});
export type ChannelView = z.infer<typeof channelViewSchema>;

/** One step of a task's plan, as its agent reports it. */
export const stepSchema = z.object({
  title: z.string().trim().min(1).max(120).describe("What this step gets done, in a few plain words"),
  state: z.enum(["done", "now", "next"]),
  note: z.string().trim().max(200).optional().describe("Where it stands, such as 15 of 16 files checked"),
});
export type Step = z.infer<typeof stepSchema>;

const riskSchema = z.enum(["low", "medium", "high", "critical"]);

export const taskViewSchema = z.object({
  id: z.string(),
  key: z.string().nullable(),
  title: z.string(),
  channelId: z.string(),
  /** The task this one helps. Its result goes there, not to the user. */
  parentId: z.string().nullable(),
  state: z.enum(["needs-input", "review", "working", "stopped", "failed", "done", "canceled"]),
  summary: z.string().nullable(),
  error: z.string().nullable(),
  threadId: z.string().nullable(),
  /** It works in its own copy of a git project, so it has changes to show. */
  code: z.boolean(),
  /** Its plan. Empty when the agent made none. */
  steps: z.array(stepSchema),
  /** Of its own changes, when it waits for review and that is ready. */
  risk: riskSchema.nullable(),
  /** Its chat hit a limit and bb tries again at this time. */
  continuesAt: z.number().nullable(),
  /** The agent it can be handed to now, if any. `fullAccess`: that agent cannot ask before it acts, though the channel's can. */
  handOver: z.object({ to: z.string(), fullAccess: z.boolean() }).nullable(),
  /** The chats it had before it was handed over, oldest first. */
  earlier: z.array(z.object({ threadId: z.string(), agent: z.string(), endedAt: z.number() })),
  updatedAt: z.number(),
});
export type TaskView = z.infer<typeof taskViewSchema>;

export const scheduleSchema = z.object({
  id: z.string(),
  channelId: z.string(),
  title: z.string(),
  instructions: z.string(),
  cron: z.string(),
  on: z.boolean(),
  nextRunAt: z.number().nullable(),
  /** The library file it refreshes. Null for one that starts a task. */
  itemId: z.string().nullable(),
  last: z.object({ at: z.number(), state: z.enum(["held", "started", "skipped", "failed"]), note: z.string().nullable() }).nullable(),
});
export type ScheduleView = z.infer<typeof scheduleSchema>;

export const taskDetailsSchema = z.object({
  /** What the agent is doing this moment, while it works. */
  now: z.string().nullable(),
  decisions: z.array(z.string()),
  files: z.array(z.object({ path: z.string(), changed: z.boolean() })),
});
export type TaskDetails = z.infer<typeof taskDetailsSchema>;

export const connectorSchema = z.object({ id: z.string(), name: z.string(), url: z.string(), needsSignIn: z.boolean(), on: z.boolean() });
export type ConnectorView = z.infer<typeof connectorSchema>;

/** A chat from Claude Code on this Mac. */
export const sessionSchema = z.object({ id: z.string(), title: z.string(), folder: z.string().nullable(), at: z.number() });
export type SessionView = z.infer<typeof sessionSchema>;

/** What a coding task changed, and where its pull request stands. */
export const codeSchema = z.object({
  branch: z.string().nullable(),
  base: z.string().nullable(),
  problem: z.string().nullable(),
  files: z.array(
    z.object({
      path: z.string(),
      previousPath: z.string().nullable(),
      kind: z.string(),
      additions: z.number(),
      deletions: z.number(),
      /** Null when it is too long or not text. */
      patch: z.string().nullable(),
    }),
  ),
  pull: z.custom<PullRequest>().nullable(),
  /** How far shipping has come: 0 off, 1 reviewing and fixing, 2 opening the request, 3 watching it. */
  ship: z.number(),
  autofix: z.object({ on: z.boolean(), tries: z.number(), max: z.number(), note: z.string().nullable() }),
});
export type CodeView = z.infer<typeof codeSchema>;
export type MergeMethod = "merge" | "squash" | "rebase";

const checkSchema = z.object({ id: z.string(), kind: z.enum(["command", "page", "code"]), text: z.string(), run: z.string(), url: z.string() });
/** What must be true for a coding task to be done. */
export const checksSchema = z.object({
  /** They run only once this is set: a command could do anything. */
  approved: z.boolean(),
  error: z.string().nullable(),
  /** Changes the user asked for after the task started. */
  asks: z.array(z.string()),
  checks: z.array(checkSchema),
});
export type Checks = z.infer<typeof checksSchema>;

export const namedSchema = z.object({
  name: z.string().trim().min(1).max(40),
  rules: z.string().trim().min(1).max(4000),
  /** Patterns with commas between. Empty: all files. */
  paths: z.string().trim().max(500),
  on: z.boolean(),
});

/** The review of a task's changes, or of a request opened by its link. */
export const reviewSchema = z.object({
  /** 0 when there is none yet. */
  updatedAt: z.number(),
  /** Null when there is none, or when it did not change since the caller's `since`. */
  doc: z.custom<Review>().nullable(),
  /** A reviewer is reading. */
  busy: z.boolean(),
  progress: z.string().nullable(),
  /** Set when it was opened by its link and belongs to no task. */
  url: z.string().nullable(),
  /** Null for a request opened by its link, or when nobody asked for checks. */
  checks: checksSchema.nullable(),
  /** Checks are being written. */
  drafting: z.boolean(),
});
export type ReviewView = z.infer<typeof reviewSchema>;

export const linkedReviewSchema = z.object({
  id: z.string(),
  url: z.string(),
  title: z.string(),
  repo: z.string(),
  ref: z.string(),
  author: z.string(),
  state: z.enum(["reviewing", "ready", "error"]),
  /** Bugs and warnings nobody dealt with yet. */
  open: z.number(),
  /** It finished after the user last looked at it. */
  fresh: z.boolean(),
  /** It finished or failed after the user last looked at it. */
  unseen: z.boolean(),
  /** Null unless it is ready. */
  risk: riskSchema.nullable(),
  updatedAt: z.number(),
});
export type LinkedReview = z.infer<typeof linkedReviewSchema>;

export const autoReviewsSchema = z.object({
  /** Every repository in bb on this machine, as in "github.com/acme/api". */
  repos: z.array(z.object({ repo: z.string(), on: z.boolean(), error: z.string().nullable() })),
  perDay: z.number(),
  /** Open requests that were left alone, and why. */
  skipped: z.array(z.object({ url: z.string(), title: z.string(), repo: z.string(), ref: z.string(), author: z.string(), why: z.string() })),
});
export type AutoReviews = z.infer<typeof autoReviewsSchema>;

export const itemSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  channelId: z.string(),
  hostId: z.string(),
  path: z.string(),
  title: z.string(),
  type: z.enum(["document", "page", "image", "data", "other"]),
  excerpt: z.string(),
  pinned: z.boolean(),
  updatedAt: z.number(),
});
export type ItemView = z.infer<typeof itemSchema>;

export const hitSchema = z.object({
  kind: z.enum(["channel", "chat", "task", "file"]),
  title: z.string(),
  note: z.string(),
  channelId: z.string(),
  /** Page inside Hearth, or null for an old chat. */
  to: z.string().nullable(),
  threadId: z.string().nullable(),
  at: z.number().nullable(),
});
export type Hit = z.infer<typeof hitSchema>;

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
/** Everything Hearth does without being asked. All of it starts off. */
export const proactiveSchema = z.object({
  paused: z.boolean().default(false),
  brief: z.object({ on: z.boolean(), time }).default({ on: false, time: "08:00" }),
  checkins: z.object({ on: z.boolean() }).default({ on: false }),
  quiet: z.object({ on: z.boolean(), from: time, to: time }).default({ on: false, from: "22:00", to: "07:00" }),
  /** Most scheduled tasks, briefs and check-ins in one day. */
  dailyLimit: z.number().int().min(1).max(100).default(10),
});
export type Proactive = z.infer<typeof proactiveSchema>;

export const memoryText = z.string().trim().min(1).max(500);
const option = z.object({ id: z.string(), name: z.string() });
const idInput = z.object({ id: z.string() });
const summaryChoice = z.object({ providerId: z.string(), model: z.string() }).nullable();

export const rpcContract = defineRpcContract({
  list: { input: z.null(), output: z.object({ channels: z.array(channelViewSchema) }) },
  options: {
    input: z.object({ machineId: z.string().nullable() }),
    output: z.object({
      providers: z.array(option.extend({ permissionModes: z.array(settingsSchema.shape.permissionMode) })),
      projects: z.array(option),
      machines: z.array(option),
    }),
  },
  models: {
    input: z.object({ providerId: z.string(), machineId: z.string().nullable() }),
    output: z.object({
      models: z.array(option.extend({ levels: z.array(option), defaultLevel: z.string(), isDefault: z.boolean() })),
      error: z.string().nullable(),
    }),
  },
  save: {
    // `group` is for a new channel. Later moves go through set_group, which never touches the chat.
    input: z.object({ id: z.string().nullable(), settings: settingsSchema, newChat: z.boolean(), group: groupName.nullish() }),
    // "needs-new-chat": nothing was saved. Call again with newChat once the user agrees.
    output: z.object({ result: z.enum(["saved", "switching", "needs-new-chat"]), id: z.string().nullable() }),
  },
  start_chat: { input: idInput, output: z.null() },
  /** Gives a chat its current instructions. `updated` is false while it or one of its tasks is busy. */
  refresh_chat: { input: idInput, output: z.object({ updated: z.boolean() }) },
  /** `also` is a task to include however long ago it was closed. */
  tasks: { input: z.object({ also: z.string() }).nullable(), output: z.object({ tasks: z.array(taskViewSchema) }) },
  task_details: { input: idInput, output: taskDetailsSchema },
  // The channel's agent starts it, so it writes the title and what "done" means.
  add_task: { input: z.object({ channelId: z.string(), text: z.string().trim().min(1).max(20000) }), output: z.null() },
  task_action: { input: idInput.extend({ action: z.enum(["done", "cancel", "retry"]) }), output: z.null() },
  hand_over: { input: idInput, output: z.null() },
  /** What a channel's agents remember. Everything's notes reach every channel. */
  memories: { input: idInput, output: z.object({ memories: z.array(z.object({ id: z.string(), text: z.string() })) }) },
  add_memory: { input: idInput.extend({ text: memoryText }), output: z.null() },
  remove_memory: { input: idInput.extend({ memoryId: z.string() }), output: z.null() },
  connectors: { input: idInput, output: z.object({ connectors: z.array(connectorSchema), problem: z.string().nullable() }) },
  set_connector: { input: idInput.extend({ connector: z.string(), on: z.boolean() }), output: z.null() },
  add_connector: { input: idInput.extend({ name: z.string().trim().min(1).max(80), url: z.url({ protocol: /^https?$/ }).max(2000) }), output: z.string() },
  /** Gives the page to sign in on. */
  sign_in_connector: { input: idInput, output: z.object({ url: z.string().nullable() }) },
  sessions: { input: z.null(), output: z.object({ sessions: z.array(sessionSchema) }) },
  /** Continues a Claude Code chat in a new channel. The original is not touched. */
  import_session: { input: idInput, output: z.object({ id: z.string() }) },
  code: { input: idInput, output: codeSchema },
  /** Asks the task's agent to push and open one. */
  open_pull: { input: idInput, output: z.null() },
  /** `head` is the newest commit the user saw. */
  merge_pull: { input: idInput.extend({ method: z.enum(["merge", "squash", "rebase"]), head: z.string() }), output: z.string() },
  review: { input: idInput.extend({ since: z.number() }), output: reviewSchema },
  start_review: { input: idInput, output: z.null() },
  /** Null means every open bug and warning. */
  fix_findings: { input: idInput.extend({ findings: z.array(z.string()).min(1).max(100).nullable() }), output: z.null() },
  /** Review, fix, open the request and watch it. It never merges. */
  ship: { input: idInput.extend({ on: z.boolean() }), output: z.null() },
  refresh_review: { input: idInput, output: z.null() },
  set_finding: { input: idInput.extend({ finding: z.string(), status: z.enum(["open", "dismissed"]) }), output: z.null() },
  comment_line: { input: idInput.extend({ hunk: z.string(), line: z.number().int(), text: z.string().trim().min(1).max(4000) }), output: z.null() },
  /** The answer appears in the review when the reviewer has it. */
  ask_reviewer: { input: idInput.extend({ question: z.string().trim().min(1).max(4000), finding: z.string().nullable(), hunk: z.string().nullable() }), output: z.null() },
  submit_review: { input: idInput.extend({ event: z.enum(["COMMENT", "APPROVE", "REQUEST_CHANGES"]), body: z.string().max(20_000), findings: z.array(z.string()).max(200) }), output: z.string() },
  linked_reviews: { input: z.null(), output: z.object({ reviews: z.array(linkedReviewSchema) }) },
  open_link: { input: z.object({ url: z.string().trim().min(1).max(500) }), output: z.object({ id: z.string() }) },
  /** The rounds Hearth would have approved, by what the user did. */
  track_record: { input: z.null(), output: z.object({ approve: z.number(), changes: z.number() }) },
  remove_review: { input: idInput, output: z.null() },
  auto_reviews: { input: z.null(), output: autoReviewsSchema },
  set_auto_review: { input: z.object({ repo: z.string().min(1).max(300), on: z.boolean() }), output: z.null() },
  set_auto_limit: { input: z.object({ perDay: z.number().int().min(1).max(200) }), output: z.null() },
  /** Reviewers with a name and rules of their own. */
  named_reviewers: { input: z.null(), output: z.object({ reviewers: z.array(namedSchema) }) },
  save_named_reviewers: { input: z.object({ reviewers: z.array(namedSchema).max(4) }), output: z.null() },
  review_settings: { input: idInput, output: z.object({ reviewer: z.object({ providerId: z.string(), model: z.string() }).nullable(), check: z.string(), prove: z.boolean() }) },
  /** Has checks suggested for a task, in place of the ones it has. */
  suggest_checks: { input: idInput, output: z.null() },
  /** Saves what the user agreed to, and runs it. */
  save_checks: { input: idInput.extend({ checks: z.array(checkSchema.omit({ id: true })).max(6) }), output: z.null() },
  run_checks: { input: idInput, output: z.null() },
  /** The picture a check took, as a data address. */
  check_picture: { input: idInput.extend({ check: z.string().regex(/^C\d$/) }), output: z.string() },
  set_prove: { input: idInput.extend({ on: z.boolean() }), output: z.null() },
  set_reviewer: { input: z.object({ reviewer: z.object({ providerId: z.string(), model: z.string() }).nullable() }), output: z.null() },
  set_check: { input: idInput.extend({ command: z.string().trim().max(500) }), output: z.null() },
  set_autofix: { input: idInput.extend({ on: z.boolean() }), output: z.null() },
  schedules: { input: z.null(), output: z.object({ schedules: z.array(scheduleSchema) }) },
  // A new schedule is switched on, because the user made it by hand.
  save_schedule: {
    input: z.object({
      id: z.string().nullable(),
      channelId: z.string(),
      title: z.string().trim().min(1).max(120),
      instructions: z.string().trim().min(1).max(20000),
      cron: z.string().trim().min(1).max(100),
      itemId: z.string().nullable(),
    }),
    output: z.null(),
  },
  set_schedule: { input: idInput.extend({ on: z.boolean() }), output: z.null() },
  run_schedule_now: { input: idInput, output: z.string() },
  delete_schedule: { input: idInput, output: z.null() },
  /** Called by bb Automations when a run is due. */
  run_schedule: { input: z.object({ automationId: z.string(), runId: z.string().min(1).max(200) }), output: z.string() },
  library: { input: z.null(), output: z.object({ items: z.array(itemSchema) }) },
  update_item: { input: idInput.extend({ title: z.string().trim().min(1).max(200).nullable(), pinned: z.boolean().nullable() }), output: z.null() },
  /** Takes it out of the list. The file stays. */
  remove_item: { input: idInput, output: z.null() },
  /** Sends a change request to the chat that made the file. */
  ask_item: { input: idInput.extend({ text: z.string().trim().min(1).max(20000) }), output: z.null() },
  /** The page of a chat in Hearth. `to` is null when it has none of its own. */
  chat_page: { input: z.object({ threadId: z.string() }), output: z.object({ to: z.string().nullable(), title: z.string(), channelId: z.string().nullable() }) },
  search: { input: z.object({ query: z.string().max(200) }), output: z.object({ hits: z.array(hitSchema) }) },
  proactive: { input: z.null(), output: proactiveSchema },
  set_proactive: { input: proactiveSchema, output: z.null() },
  // Null turns channel summaries off.
  summary_settings: { input: z.null(), output: z.object({ model: summaryChoice, error: z.string().nullable() }) },
  set_summary_model: { input: z.object({ model: summaryChoice }), output: z.null() },
  move: { input: idInput.extend({ by: z.union([z.literal(-1), z.literal(1)]) }), output: z.null() },
  set_group: { input: idInput.extend({ group: groupName.nullable() }), output: z.null() },
  /** Puts a channel in a group, or in none, before another one or last. */
  place: { input: idInput.extend({ group: groupName.nullable(), before: z.string().nullable() }), output: z.null() },
  // A null name ungroups its channels. An existing name merges the two.
  rename_group: { input: z.object({ group: z.string(), name: groupName.nullable() }), output: z.null() },
  move_group: { input: z.object({ group: z.string(), by: z.union([z.literal(-1), z.literal(1)]) }), output: z.null() },
  archive: { input: idInput.extend({ archived: z.boolean() }), output: z.null() },
  delete_channel: { input: idInput, output: z.null() },
});
