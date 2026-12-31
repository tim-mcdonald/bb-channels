import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { PERSONAL_PROJECT, type Channel, type Settings } from "./contract";
import type { DismissedPattern } from "./review/guide";
import type { Review } from "./review/protocol";

// Append-only: bb rejects edits to statements that have already run.
/** Only add at the end: each install remembers how many it has run. */
export const MIGRATIONS = [
  `CREATE TABLE channels (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('everything', 'channel')),
    name TEXT NOT NULL,
    purpose TEXT NOT NULL,
    color TEXT NOT NULL,
    sort_order INTEGER NOT NULL,
    archived_at INTEGER,
    provider_id TEXT,
    model TEXT,
    reasoning_level TEXT,
    permission_mode TEXT,
    bb_project_id TEXT NOT NULL,
    machine_id TEXT,
    thread_id TEXT UNIQUE
  )`,
  `CREATE UNIQUE INDEX one_everything ON channels (kind) WHERE kind = 'everything'`,
  `CREATE TABLE channel_threads (
    thread_id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES channels (id),
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    handoff_summary TEXT
  )`,
  `INSERT INTO channels (id, kind, name, purpose, color, sort_order, bb_project_id)
   VALUES ('everything', 'everything', 'Everything', '', '#6b7280', 0, '${PERSONAL_PROJECT}')`,
  `ALTER TABLE channels ADD COLUMN tasks_project_id TEXT`,
  `ALTER TABLE channels ADD COLUMN briefing INTEGER NOT NULL DEFAULT 0`,
  `CREATE TABLE task_links (
    id TEXT PRIMARY KEY,
    request_key TEXT NOT NULL UNIQUE,
    channel_id TEXT NOT NULL REFERENCES channels (id),
    origin_thread_id TEXT NOT NULL,
    title TEXT NOT NULL,
    instructions TEXT NOT NULL,
    done_when TEXT NOT NULL,
    task_id TEXT UNIQUE,
    task_key TEXT,
    thread_id TEXT UNIQUE,
    ready INTEGER NOT NULL DEFAULT 0,
    summary TEXT,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    closed_at INTEGER
  )`,
  `ALTER TABLE channels ADD COLUMN summary TEXT`,
  `ALTER TABLE channels ADD COLUMN summary_updated_at INTEGER`,
  `ALTER TABLE channels ADD COLUMN summary_tried_at INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE channels ADD COLUMN active_at INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE channels ADD COLUMN icon TEXT NOT NULL DEFAULT 'MessageSquare'`,
  `UPDATE channels SET icon = 'Layers', color = CASE color WHEN '#6b7280' THEN '#d9693f' ELSE color END WHERE id = 'everything'`,
  `ALTER TABLE channels ADD COLUMN group_name TEXT`,
  // Briefing 3 only taught Everything about groups, so the other chats need no fresh start.
  `UPDATE channels SET briefing = 3 WHERE kind = 'channel' AND briefing = 2`,
  `CREATE TABLE schedules (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('task', 'brief', 'checkin')),
    automation_id TEXT NOT NULL UNIQUE,
    channel_id TEXT NOT NULL REFERENCES channels (id),
    title TEXT NOT NULL,
    instructions TEXT NOT NULL,
    done_when TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  // One row per run bb reported. The primary key is what stops a second start.
  `CREATE TABLE schedule_runs (
    run_id TEXT PRIMARY KEY,
    schedule_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('held', 'started', 'skipped', 'failed')),
    note TEXT
  )`,
  `CREATE INDEX runs_by_schedule ON schedule_runs (schedule_id, at)`,
  `ALTER TABLE task_links ADD COLUMN nudged_at INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE task_links ADD COLUMN decisions TEXT NOT NULL DEFAULT '[]'`,
  // Files the agents made. The files stay where they are; "text" is a copy of the start for search.
  `CREATE TABLE library (
    id TEXT PRIMARY KEY,
    link_id TEXT NOT NULL,
    channel_id TEXT NOT NULL REFERENCES channels (id),
    host_id TEXT NOT NULL,
    path TEXT NOT NULL,
    title TEXT NOT NULL,
    type TEXT NOT NULL,
    text TEXT NOT NULL,
    hash TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    hidden INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (host_id, path)
  )`,
  // Files an agent handed in, as a JSON list of paths.
  `ALTER TABLE task_links ADD COLUMN files TEXT NOT NULL DEFAULT '[]'`,
  // Set on a schedule that refreshes a file instead of starting a task.
  `ALTER TABLE schedules ADD COLUMN item_id TEXT`,
  `ALTER TABLE task_links ADD COLUMN worktree INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE task_links ADD COLUMN autofix INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE task_links ADD COLUMN fix_tries INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE task_links ADD COLUMN fix_seen TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE task_links ADD COLUMN fix_note TEXT`,
  `CREATE TABLE reviews (
    id TEXT PRIMARY KEY,
    link_id TEXT NOT NULL,
    thread_id TEXT UNIQUE,
    state TEXT NOT NULL CHECK (state IN ('running', 'done')),
    findings TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
  )`,
  // The task that started this one as a helper.
  `ALTER TABLE task_links ADD COLUMN parent_id TEXT`,
  `CREATE TABLE memories (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES channels (id),
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE channel_connectors (
    channel_id TEXT NOT NULL REFERENCES channels (id),
    connection_id TEXT NOT NULL,
    is_on INTEGER NOT NULL,
    PRIMARY KEY (channel_id, connection_id)
  )`,
  // A fingerprint of what the current chat was told. It replaces the briefing number.
  `ALTER TABLE channels ADD COLUMN brief TEXT`,
  // Where a chat went on after an update, for links to the old copy.
  `CREATE TABLE chat_copies (old_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL)`,
  // Reviews of a task's changes (its id is the task's) or of a request opened by its link. "doc" is the whole review as JSON.
  // The older table "reviews" is only read, for links to old review chats.
  `CREATE TABLE change_reviews (
    id TEXT PRIMARY KEY,
    url TEXT UNIQUE,
    repo TEXT,
    folder TEXT,
    doc TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  // Findings the user dismissed, so later reviews of the same repository leave them out.
  `CREATE TABLE dismissed_findings (repo TEXT PRIMARY KEY, patterns TEXT NOT NULL)`,
  // How far shipping a task has come: 0 not asked for, 1 reviewing and fixing, 2 opening the request, 3 watching it.
  `ALTER TABLE task_links ADD COLUMN ship INTEGER NOT NULL DEFAULT 0`,
  // A channel that closes finished simple tasks automatically.
  `ALTER TABLE channels ADD COLUMN close_finished INTEGER NOT NULL DEFAULT 0`,
  // A task's plan, as a JSON list of steps.
  `ALTER TABLE task_links ADD COLUMN steps TEXT NOT NULL DEFAULT '[]'`,
  // Repositories whose new requests are reviewed by themselves, and every request seen there.
  `CREATE TABLE watched_repos (repo TEXT PRIMARY KEY, checked_at INTEGER, error TEXT)`,
  `CREATE TABLE watched_requests (
    url TEXT PRIMARY KEY,
    repo TEXT NOT NULL,
    title TEXT NOT NULL,
    ref TEXT NOT NULL,
    author TEXT NOT NULL,
    head TEXT NOT NULL,
    head_at INTEGER NOT NULL,
    asked INTEGER NOT NULL,
    state TEXT NOT NULL,
    tried TEXT,
    rounds INTEGER NOT NULL,
    note TEXT,
    made INTEGER NOT NULL,
    gone_at INTEGER
  )`,
  // When the user last looked at a review. Those from before this count as seen.
  `ALTER TABLE change_reviews ADD COLUMN seen_at INTEGER NOT NULL DEFAULT 0`,
  `UPDATE change_reviews SET seen_at = updated_at`,
  // What must be true for a task to be done, as JSON. Null when nobody asked for checks.
  `ALTER TABLE task_links ADD COLUMN checks TEXT`,
  // What the user did with each round of a review, beside what Hearth would have done. Kept when the review is removed.
  `CREATE TABLE verdicts (
    review_id TEXT NOT NULL,
    round INTEGER NOT NULL,
    level TEXT NOT NULL,
    would_approve INTEGER NOT NULL,
    did TEXT NOT NULL CHECK (did IN ('approved', 'changes')),
    at INTEGER NOT NULL,
    PRIMARY KEY (review_id, round)
  )`,
  // The chats a task had before it was handed to another agent, as a JSON list.
  `ALTER TABLE task_links ADD COLUMN earlier_chats TEXT NOT NULL DEFAULT '[]'`,
];

/** Raise this when a tool's own description or inputs change. Other changes to what a chat is told are noticed by themselves. */
export const BRIEFING = 10;

const LINK_COLUMNS = `id, request_key AS requestKey, channel_id AS channelId, origin_thread_id AS originThreadId,
  parent_id AS parentId, title, instructions, done_when AS doneWhen, task_id AS taskId, task_key AS taskKey, thread_id AS threadId,
  ready, summary, decisions, files, steps, checks, earlier_chats AS earlierChats, worktree, autofix, fix_tries AS fixTries, fix_seen AS fixSeen, fix_note AS fixNote, ship, last_error AS lastError, created_at AS createdAt, closed_at IS NOT NULL AS closed`;
const LINK_FIELDS = {
  requestKey: "request_key",
  originThreadId: "origin_thread_id",
  taskId: "task_id",
  taskKey: "task_key",
  threadId: "thread_id",
  ready: "ready",
  summary: "summary",
  decisions: "decisions",
  files: "files",
  steps: "steps",
  checks: "checks",
  earlierChats: "earlier_chats",
  worktree: "worktree",
  autofix: "autofix",
  fixTries: "fix_tries",
  fixSeen: "fix_seen",
  fixNote: "fix_note",
  ship: "ship",
  lastError: "last_error",
} as const;

export type TaskLink = {
  id: string;
  requestKey: string;
  channelId: string;
  originThreadId: string;
  /** The task this one helps, if any. */
  parentId: string | null;
  title: string;
  instructions: string;
  doneWhen: string;
  taskId: string | null;
  taskKey: string | null;
  threadId: string | null;
  ready: number;
  summary: string | null;
  /** JSON list of strings. */
  decisions: string;
  /** JSON list of paths. */
  files: string;
  /** JSON list of steps. */
  steps: string;
  /** JSON of its checks, or null. */
  checks: string | null;
  /** JSON list of the chats before a hand-over. */
  earlierChats: string;
  /** 1 when it works in its own copy of a git project. */
  worktree: number;
  autofix: number;
  fixTries: number;
  /** JSON list of what auto-fix already answered. */
  fixSeen: string;
  fixNote: string | null;
  ship: number;
  lastError: string | null;
  createdAt: number;
  closed: boolean;
};

export type WatchedRequest = {
  url: string;
  repo: string;
  title: string;
  ref: string;
  author: string;
  /** Its newest commit, and when that was first seen. */
  head: string;
  headAt: number;
  /** 1 when the user is asked to review it. */
  asked: number;
  /** "old": open before its repository was switched on. "wanted": the user is asked for it or opened it. "removed": the user removed its review. */
  state: "new" | "old" | "wanted" | "removed";
  /** The commit a review was last started for. */
  tried: string | null;
  rounds: number;
  /** Why it is not reviewed. */
  note: string | null;
  /** 1 when Hearth opened its review by itself, so it may remove it too. */
  made: number;
  goneAt: number | null;
};
const REQUEST_COLUMNS = "url, repo, title, ref, author, head, head_at AS headAt, asked, state, tried, rounds, note, made, gone_at AS goneAt";

export type Schedule = {
  id: string;
  kind: "task" | "brief" | "checkin";
  automationId: string;
  channelId: string;
  title: string;
  instructions: string;
  doneWhen: string;
  /** The library file this refreshes, instead of starting a task. */
  itemId: string | null;
};
export type LibraryItem = {
  id: string;
  linkId: string;
  channelId: string;
  hostId: string;
  path: string;
  title: string;
  type: "document" | "page" | "image" | "data" | "other";
  text: string;
  hash: string;
  pinned: number;
  createdAt: number;
  updatedAt: number;
};
const ITEM_COLUMNS = `id, link_id AS linkId, channel_id AS channelId, host_id AS hostId, path, title, type, text, hash,
  pinned, created_at AS createdAt, updated_at AS updatedAt`;
type Run = { at: number; state: "held" | "started" | "skipped" | "failed"; note: string | null };
const SCHEDULE_COLUMNS = "id, kind, automation_id AS automationId, channel_id AS channelId, title, instructions, done_when AS doneWhen, item_id AS itemId";

const COLUMNS = `id, kind, name, purpose, color, icon, provider_id AS providerId, model,
  reasoning_level AS reasoningLevel, permission_mode AS permissionMode,
  bb_project_id AS projectId, machine_id AS machineId, thread_id AS threadId,
  group_name AS "group", archived_at IS NOT NULL AS archived, summary, summary_updated_at AS summaryUpdatedAt,
  close_finished AS closeFinished`;

type Row = Omit<Channel, "archived" | "closeFinished"> & { archived: number; closeFinished: number };
const toChannel = (row: Row): Channel => ({ ...row, archived: row.archived === 1, closeFinished: row.closeFinished === 1 });

export type Store = ReturnType<typeof openStore>;

export function openStore(storage: BbPluginApi["storage"]) {
  const db = storage.database();
  storage.migrate(db, MIGRATIONS);

  const get = (id: string) => {
    const row = db.prepare<[string], Row>(`SELECT ${COLUMNS} FROM channels WHERE id = ?`).get(id);
    return row && toChannel(row);
  };
  const list = () =>
    db
      .prepare<[], Row>(`SELECT ${COLUMNS} FROM channels ORDER BY kind = 'channel', sort_order, rowid`)
      .all()
      .map(toChannel);
  const update = (id: string, s: Settings) =>
    db
      .prepare(
        `UPDATE channels SET name = @name, purpose = @purpose, color = @color, icon = @icon, provider_id = @providerId,
         model = @model, reasoning_level = @reasoningLevel, permission_mode = @permissionMode,
         bb_project_id = @projectId, machine_id = @machineId, close_finished = @closeFinished WHERE id = @id`,
      )
      .run({ ...s, id, closeFinished: s.closeFinished ? 1 : 0 });

  const latestCopy = (threadId: string) =>
    db.prepare<[string], string>("SELECT thread_id FROM chat_copies WHERE old_id = ?").pluck().get(threadId) ?? threadId;
  /** The channel a chat belongs to, now or in the past. */
  const channelOfChat = (threadId: string) =>
    db.prepare<[string], string>("SELECT channel_id FROM channel_threads WHERE thread_id = ?").pluck().get(threadId);

  const channelsOnly = () => list().filter((c) => c.kind === "channel");
  /** Group names in the order they are listed, which is that of their first channel. */
  const groupsOf = (channels: Channel[]) => [...new Set(channels.flatMap((c) => c.group ?? []))];
  /** Keeps each group's channels together, so losing its first one does not move the group. */
  function arrange(groups: string[]) {
    const channels = channelsOnly();
    const set = db.prepare("UPDATE channels SET sort_order = ? WHERE id = ?");
    [null, ...groups].flatMap((group) => channels.filter((c) => c.group === group)).forEach((c, index) => set.run(index + 1, c.id));
  }
  /** Puts a channel last in a group, or last of those without one. */
  function setGroup(id: string, group: string | null) {
    const groups = groupsOf(channelsOnly());
    // "travel" joins "Travel" instead of making a second one.
    const name = group && (groups.find((g) => g.toLowerCase() === group.toLowerCase()) ?? group);
    db.prepare(
      "UPDATE channels SET group_name = ?, sort_order = (SELECT max(sort_order) + 1 FROM channels) WHERE id = ? AND kind = 'channel'",
    ).run(name, id);
    arrange(name && !groups.includes(name) ? [...groups, name] : groups);
  }

  const linksWhere = (rest: string, ...values: (string | null)[]) =>
    db
      .prepare<(string | null)[], Omit<TaskLink, "closed"> & { closed: number }>(`SELECT ${LINK_COLUMNS} FROM task_links ${rest}`)
      .all(...values)
      .map((row): TaskLink => ({ ...row, closed: row.closed === 1 }));

  const links = {
    get: (id: string) => linksWhere("WHERE id = ?", id)[0],
    byKey: (key: string) => linksWhere("WHERE request_key = ?", key)[0],
    byTask: (taskId: string) => linksWhere("WHERE task_id = ?", taskId)[0],
    byTaskKey: (key: string) => linksWhere("WHERE task_key = ? COLLATE NOCASE", key)[0],
    byThread: (threadId: string) => linksWhere("WHERE thread_id = ?", threadId)[0],
    byEarlierChat: (threadId: string) => linksWhere("WHERE EXISTS (SELECT 1 FROM json_each(earlier_chats) WHERE json_extract(value, '$.threadId') = ?)", threadId)[0],
    helpersOf: (id: string) => linksWhere("WHERE parent_id = ? ORDER BY created_at", id),
    shipping: () => linksWhere("WHERE ship IN (1, 2) AND thread_id IS NOT NULL AND closed_at IS NULL"),
    autofixing: () => linksWhere("WHERE autofix = 1 AND worktree = 1 AND thread_id IS NOT NULL AND closed_at IS NULL"),
    unready: () => linksWhere("WHERE ready = 0"),
    coding: () => linksWhere("WHERE worktree = 1 AND thread_id IS NOT NULL AND closed_at IS NULL"),
    openFrom: (threadId: string) => linksWhere("WHERE origin_thread_id = ? AND closed_at IS NULL", threadId),
    /** Every open task, and the 20 closed most recently. */
    list: (channelId: string | null, also: string | null = null) =>
      linksWhere(
        `WHERE coalesce(channel_id = ?, 1) AND (closed_at IS NULL OR ? IN (id, parent_id) OR id IN
         (SELECT id FROM task_links WHERE coalesce(channel_id = ?, 1) AND closed_at IS NOT NULL AND parent_id IS NULL ORDER BY closed_at DESC LIMIT 20)
         OR parent_id IN (SELECT id FROM task_links WHERE closed_at IS NULL))
         ORDER BY created_at DESC`,
        channelId,
        also,
        channelId,
      ),
    create: (link: Pick<TaskLink, "id" | "requestKey" | "channelId" | "originThreadId" | "parentId" | "title" | "instructions" | "doneWhen">) =>
      db
        .prepare(
          `INSERT INTO task_links (id, request_key, channel_id, origin_thread_id, parent_id, title, instructions, done_when, created_at)
           VALUES (@id, @requestKey, @channelId, @originThreadId, @parentId, @title, @instructions, @doneWhen, @createdAt)`,
        )
        .run({ ...link, createdAt: Date.now() }),
    set(id: string, patch: Partial<Pick<TaskLink, keyof typeof LINK_FIELDS>>) {
      const keys = Object.keys(patch) as (keyof typeof LINK_FIELDS)[];
      db.prepare(`UPDATE task_links SET ${keys.map((key) => `${LINK_FIELDS[key]} = @${key}`).join(", ")} WHERE id = @id`).run({
        ...patch,
        id,
      });
    },
    close: (id: string, closed: boolean) =>
      db.prepare("UPDATE task_links SET closed_at = ? WHERE id = ?").run(closed ? Date.now() : null, id),
    remove: (id: string) => db.prepare("DELETE FROM task_links WHERE id = ?").run(id),
    nudged: (id: string) => db.prepare("UPDATE task_links SET nudged_at = ? WHERE id = ?").run(Date.now(), id),
    lastNudge: (id: string) => db.prepare<[string], number>("SELECT nudged_at FROM task_links WHERE id = ?").pluck().get(id) ?? 0,
  };

  const schedulesWhere = (rest: string, ...values: string[]) =>
    db.prepare<string[], Schedule>(`SELECT ${SCHEDULE_COLUMNS} FROM schedules ${rest}`).all(...values);
  const schedules = {
    list: () => schedulesWhere("ORDER BY created_at"),
    get: (id: string) => schedulesWhere("WHERE id = ?", id)[0],
    byAutomation: (id: string) => schedulesWhere("WHERE automation_id = ?", id)[0],
    create: (s: Schedule) =>
      db
        .prepare(
          `INSERT INTO schedules (id, kind, automation_id, channel_id, title, instructions, done_when, item_id, created_at)
           VALUES (@id, @kind, @automationId, @channelId, @title, @instructions, @doneWhen, @itemId, @createdAt)`,
        )
        .run({ ...s, createdAt: Date.now() }),
    update: (id: string, s: Omit<Schedule, "id" | "kind" | "automationId" | "itemId">) =>
      db
        .prepare("UPDATE schedules SET channel_id = @channelId, title = @title, instructions = @instructions, done_when = @doneWhen WHERE id = @id")
        .run({ channelId: s.channelId, title: s.title, instructions: s.instructions, doneWhen: s.doneWhen, id }),
    remove: db.transaction((id: string) => {
      db.prepare("DELETE FROM schedule_runs WHERE schedule_id = ?").run(id);
      db.prepare("DELETE FROM schedules WHERE id = ?").run(id);
    }),
    /** False if this run was already claimed. */
    claim: (runId: string, scheduleId: string) =>
      db
        .prepare("INSERT INTO schedule_runs (run_id, schedule_id, at, state) VALUES (?, ?, ?, 'skipped') ON CONFLICT DO NOTHING")
        .run(runId, scheduleId, Date.now()).changes === 1,
    setRun: (runId: string, state: Run["state"], note: string | null) =>
      db.prepare("UPDATE schedule_runs SET state = ?, note = ? WHERE run_id = ?").run(state, note, runId),
    lastRun: (id: string) =>
      db.prepare<[string], Run>("SELECT at, state, note FROM schedule_runs WHERE schedule_id = ? ORDER BY at DESC, rowid DESC LIMIT 1").get(id) ?? null,
    startedSince: (time: number) =>
      db.prepare<[number], number>("SELECT count(*) FROM schedule_runs WHERE at >= ? AND state = 'started' AND run_id NOT LIKE 'manual:%'").pluck().get(time)!,
    dropHeld: (id: string) =>
      db.prepare("UPDATE schedule_runs SET state = 'skipped', note = 'Skipped: it was switched off.' WHERE schedule_id = ? AND state = 'held'").run(id),
    /** Takes every held run off hold and returns the newest of each schedule. */
    takeHeld: db.transaction(() => {
      const held = db
        .prepare<[], { runId: string; scheduleId: string }>(
          "SELECT run_id AS runId, schedule_id AS scheduleId FROM schedule_runs WHERE state = 'held' ORDER BY at DESC, rowid DESC",
        )
        .all();
      // The time moves too, so today's limit counts it today.
      db.prepare("UPDATE schedule_runs SET state = 'skipped', note = NULL, at = ? WHERE state = 'held'").run(Date.now());
      return held.filter((run, i) => held.findIndex((other) => other.scheduleId === run.scheduleId) === i);
    }),
  };

  const itemsWhere = (rest: string, ...values: string[]) =>
    db.prepare<string[], LibraryItem>(`SELECT ${ITEM_COLUMNS} FROM library ${rest}`).all(...values);
  /** SQL that is true when every word is somewhere in the columns. */
  const matching = (columns: string[], words: string[]) => ({
    where: words.map(() => `(${columns.map((c) => `coalesce(${c}, '')`).join(" || ' ' || ")}) LIKE ? ESCAPE '\\'`).join(" AND "),
    values: words.map((word) => `%${word.replace(/[\\%_]/g, "\\$&")}%`),
  });
  const library = {
    list: () => itemsWhere("WHERE hidden = 0 ORDER BY pinned DESC, updated_at DESC"),
    get: (id: string) => itemsWhere("WHERE id = ?", id)[0],
    ofTask: (linkId: string) => itemsWhere("WHERE link_id = ?", linkId),
    at: (hostId: string, path: string) => itemsWhere("WHERE host_id = ? AND path = ?", hostId, path)[0],
    create: (item: Omit<LibraryItem, "id" | "pinned">) =>
      db
        .prepare(
          `INSERT INTO library (id, link_id, channel_id, host_id, path, title, type, text, hash, created_at, updated_at)
           VALUES (@id, @linkId, @channelId, @hostId, @path, @title, @type, @text, @hash, @createdAt, @updatedAt)`,
        )
        .run({ ...item, id: randomUUID() }),
    /** New contents, and the task that wrote them, which is the one to ask for changes. */
    refresh: (id: string, item: Pick<LibraryItem, "linkId" | "channelId" | "text" | "hash" | "updatedAt">) =>
      db
        .prepare("UPDATE library SET link_id = @linkId, channel_id = @channelId, text = @text, hash = @hash, updated_at = @updatedAt WHERE id = @id")
        .run({ ...item, id }),
    rename: (id: string, title: string) => db.prepare("UPDATE library SET title = ? WHERE id = ?").run(title, id),
    pin: (id: string, pinned: boolean) => db.prepare("UPDATE library SET pinned = ? WHERE id = ?").run(pinned ? 1 : 0, id),
    /** Hidden, not deleted, so the next run does not add it again. */
    hide: (id: string) => db.prepare("UPDATE library SET hidden = 1 WHERE id = ?").run(id),
    search(words: string[]) {
      const { where, values } = matching(["title", "path", "text"], words);
      return itemsWhere(`WHERE hidden = 0 AND ${where} ORDER BY updated_at DESC LIMIT 20`, ...values);
    },
  };

  const memories = {
    /** Oldest first. */
    of: (channelId: string) =>
      db.prepare<[string], { id: string; text: string }>("SELECT id, text FROM memories WHERE channel_id = ? ORDER BY created_at, rowid").all(channelId),
    add: (channelId: string, text: string) =>
      db.prepare("INSERT INTO memories (id, channel_id, text, created_at) VALUES (?, ?, ?, ?)").run(randomUUID(), channelId, text, Date.now()),
    remove: (channelId: string, id: string) => db.prepare("DELETE FROM memories WHERE channel_id = ? AND id = ?").run(channelId, id),
  };

  const connectors = {
    /** Only the ones this channel decided about. */
    of: (channelId: string) =>
      new Map(
        db
          .prepare<[string], { id: string; on: number }>("SELECT connection_id AS id, is_on AS \"on\" FROM channel_connectors WHERE channel_id = ?")
          .all(channelId)
          .map(({ id, on }) => [id, on === 1]),
      ),
    set: (channelId: string, id: string, on: boolean) =>
      db
        .prepare("INSERT INTO channel_connectors (channel_id, connection_id, is_on) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET is_on = excluded.is_on")
        .run(channelId, id, on ? 1 : 0),
  };

  type Saved = { id: string; url: string | null; repo: string | null; folder: string | null; doc: Review | null; updatedAt: number; seenAt: number };
  const changeWhere = (rest: string, ...values: string[]) =>
    db
      .prepare<string[], Omit<Saved, "doc"> & { doc: string | null }>(`SELECT id, url, repo, folder, doc, updated_at AS updatedAt, seen_at AS seenAt FROM change_reviews ${rest}`)
      .all(...values)
      .map((row): Saved => ({ ...row, doc: row.doc === null ? null : (JSON.parse(row.doc) as Review) }));
  const reviews = {
    /** The task a review chat of an earlier version belonged to. */
    taskOfChat: (threadId: string) => db.prepare<[string], string>("SELECT link_id FROM reviews WHERE thread_id = ?").pluck().get(threadId),
    get: (id: string) => changeWhere("WHERE id = ?", id)[0],
    byUrl: (url: string) => changeWhere("WHERE url = ?", url)[0],
    /** Reviews opened by a link, newest first. */
    linked: () => changeWhere("WHERE url IS NOT NULL ORDER BY created_at DESC"),
    unfinished: () => changeWhere("WHERE doc IS NOT NULL").filter(({ doc }) => doc?.state === "reviewing" || doc?.fix || doc?.verification?.status === "running" || doc?.proof?.state === "running" || doc?.answers?.some((a) => !a.answer && !a.error)),
    add: (id: string, url: string, repo: string, folder: string) =>
      db.prepare("INSERT INTO change_reviews (id, url, repo, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, url, repo, folder, Date.now(), Date.now()),
    save: (id: string, doc: Review) =>
      db
        .prepare("INSERT INTO change_reviews (id, doc, created_at, updated_at) VALUES (@id, @doc, @now, @now) ON CONFLICT (id) DO UPDATE SET doc = excluded.doc, updated_at = max(updated_at + 1, excluded.updated_at)")
        .run({ id, doc: JSON.stringify(doc), now: Date.now() }),
    remove: (id: string) => db.prepare("DELETE FROM change_reviews WHERE id = ?").run(id),
    seen: (id: string) => db.prepare("UPDATE change_reviews SET seen_at = ? WHERE id = ?").run(Date.now(), id),
    dismissed: (repo: string) => JSON.parse(db.prepare<[string], string>("SELECT patterns FROM dismissed_findings WHERE repo = ?").pluck().get(repo) ?? "[]") as DismissedPattern[],
    setDismissed: (repo: string, patterns: DismissedPattern[]) =>
      db.prepare("INSERT INTO dismissed_findings (repo, patterns) VALUES (?, ?) ON CONFLICT DO UPDATE SET patterns = excluded.patterns").run(repo, JSON.stringify(patterns)),
  };

  const verdicts = {
    /** Asking for changes stays: a later approval of the same round does not undo that the user wanted some. */
    save: (v: { reviewId: string; round: number; level: string; wouldApprove: boolean; did: "approved" | "changes" }) =>
      db
        .prepare(
          `INSERT INTO verdicts (review_id, round, level, would_approve, did, at) VALUES (@reviewId, @round, @level, @wouldApprove, @did, @at)
           ON CONFLICT (review_id, round) DO UPDATE SET level = excluded.level, would_approve = excluded.would_approve, did = excluded.did, at = excluded.at WHERE verdicts.did <> 'changes'`,
        )
        .run({ ...v, wouldApprove: v.wouldApprove ? 1 : 0, at: Date.now() }),
    /** The rounds Hearth would have approved, by what the user did. */
    counts: () =>
      db
        .prepare<[], { approve: number; changes: number }>(
          "SELECT COUNT(*) FILTER (WHERE did = 'approved') AS approve, COUNT(*) FILTER (WHERE did = 'changes') AS changes FROM verdicts WHERE would_approve = 1",
        )
        .get()!,
  };

  const requestsWhere = (rest: string, ...values: string[]) =>
    db.prepare<string[], WatchedRequest>(`SELECT ${REQUEST_COLUMNS} FROM watched_requests ${rest}`).all(...values);
  const watched = {
    /** `checkedAt` is null until the first look. */
    repos: () => db.prepare<[], { repo: string; checkedAt: number | null; error: string | null }>("SELECT repo, checked_at AS checkedAt, error FROM watched_repos ORDER BY repo").all(),
    add: (repo: string) => db.prepare("INSERT INTO watched_repos (repo) VALUES (?) ON CONFLICT DO NOTHING").run(repo),
    drop: (repo: string) => db.prepare("DELETE FROM watched_repos WHERE repo = ?").run(repo),
    /** A failed look does not count as the first one. */
    checked: (repo: string, error: string | null) =>
      db.prepare("UPDATE watched_repos SET error = @error, checked_at = CASE WHEN @error IS NULL THEN @now ELSE checked_at END WHERE repo = @repo").run({ repo, error, now: Date.now() }),
    /** Newest first. */
    requests: (repo?: string) => (repo ? requestsWhere("WHERE repo = ? ORDER BY head_at DESC, rowid", repo) : requestsWhere("ORDER BY head_at DESC, rowid")),
    request: (url: string) => requestsWhere("WHERE url = ?", url)[0],
    save: (r: WatchedRequest) =>
      db
        .prepare(
          `INSERT INTO watched_requests (url, repo, title, ref, author, head, head_at, asked, state, tried, rounds, note, made, gone_at)
           VALUES (@url, @repo, @title, @ref, @author, @head, @headAt, @asked, @state, @tried, @rounds, @note, @made, @goneAt)
           ON CONFLICT (url) DO UPDATE SET title = excluded.title, head = excluded.head, head_at = excluded.head_at, asked = excluded.asked,
           state = excluded.state, tried = excluded.tried, rounds = excluded.rounds, note = excluded.note, made = excluded.made, gone_at = excluded.gone_at`,
        )
        .run(r),
    forget: (url: string) => db.prepare("DELETE FROM watched_requests WHERE url = ?").run(url),
  };

  return {
    links,
    watched,
    memories,
    connectors,
    reviews,
    verdicts,
    library,
    schedules,
    searchTasks(words: string[]) {
      const { where, values } = matching(["title", "task_key", "summary", "instructions"], words);
      return linksWhere(`WHERE ${where} ORDER BY created_at DESC LIMIT 20`, ...values);
    },
    allLinks: () => linksWhere("WHERE thread_id IS NOT NULL ORDER BY created_at"),
    latestCopy,
    channelOfChat,
    /** Where results for a chat go: its channel's chat of today, or the chat itself if it is a task's. */
    currentChat(threadId: string) {
      const latest = latestCopy(threadId);
      return get(channelOfChat(latest) ?? "")?.threadId ?? latest;
    },
    tasksProject: (id: string) =>
      db.prepare<[string], string | null>("SELECT tasks_project_id FROM channels WHERE id = ?").pluck().get(id) ?? null,
    setTasksProject: (id: string, projectId: string) =>
      db.prepare("UPDATE channels SET tasks_project_id = ? WHERE id = ?").run(projectId, id),
    outdated: (id: string, brief: string) =>
      db.prepare("SELECT 1 FROM channels WHERE id = ? AND thread_id IS NOT NULL AND brief IS NOT ?").get(id, brief) !== undefined,
    brief: (id: string) => db.prepare<[string], string | null>("SELECT brief FROM channels WHERE id = ?").pluck().get(id) ?? null,
    briefed: (id: string, brief: string) => db.prepare("UPDATE channels SET brief = ? WHERE id = ?").run(brief, id),
    get,
    list,
    update,
    create: db.transaction((s: Settings, group: string | null) => {
      const id = randomUUID();
      db.prepare(
        `INSERT INTO channels (id, kind, name, purpose, color, sort_order, bb_project_id)
         SELECT ?, 'channel', ?, '', ?, max(sort_order) + 1, ? FROM channels`,
      ).run(id, s.name, s.color, s.projectId);
      update(id, s);
      if (group) setGroup(id, group);
      return id;
    }),
    /** Makes a thread the channel's current chat, with the settings it was started with. */
    setChat: db.transaction((id: string, s: Settings, threadId: string) => {
      const now = Date.now();
      db.prepare("UPDATE channel_threads SET ended_at = ? WHERE channel_id = ? AND ended_at IS NULL").run(now, id);
      db.prepare("INSERT INTO channel_threads (thread_id, channel_id, started_at) VALUES (?, ?, ?)").run(threadId, id, now);
      update(id, s);
      db.prepare("UPDATE channels SET thread_id = ? WHERE id = ?").run(threadId, id);
    }),
    /** The chat goes on in a full copy, so the copy takes its place and it does not become a past chat. */
    replaceChat: db.transaction((from: string, to: string) => {
      db.prepare("UPDATE chat_copies SET thread_id = ? WHERE thread_id = ?").run(to, from);
      db.prepare("INSERT INTO chat_copies (old_id, thread_id) VALUES (?, ?)").run(from, to);
      db.prepare("UPDATE channel_threads SET thread_id = ? WHERE thread_id = ?").run(to, from);
      db.prepare("UPDATE channels SET thread_id = ? WHERE thread_id = ?").run(to, from);
      db.prepare("UPDATE task_links SET origin_thread_id = ? WHERE origin_thread_id = ?").run(to, from);
    }),
    /** Notes that a channel's current chat finished a turn. */
    touch: (threadId: string) =>
      db.prepare("UPDATE channels SET active_at = ? WHERE thread_id = ? AND kind = 'channel'").run(Date.now(), threadId),
    /** Channels active since their last summary, which was started at or before `before`. */
    staleSummaries: (before: number) =>
      db
        .prepare<[number], string>(
          `SELECT id FROM channels WHERE thread_id IS NOT NULL AND archived_at IS NULL
           AND active_at > summary_tried_at AND summary_tried_at <= ?`,
        )
        .pluck()
        .all(before),
    triedSummary: (id: string) => db.prepare("UPDATE channels SET summary_tried_at = ? WHERE id = ?").run(Date.now(), id),
    setSummary: (id: string, summary: string) =>
      db.prepare("UPDATE channels SET summary = ?, summary_updated_at = ? WHERE id = ?").run(summary, Date.now(), id),
    pastChats: (id: string) =>
      db
        .prepare<[string], { threadId: string; endedAt: number }>(
          `SELECT thread_id AS threadId, ended_at AS endedAt FROM channel_threads
           WHERE channel_id = ? AND ended_at IS NOT NULL ORDER BY ended_at DESC`,
        )
        .all(id),
    move: db.transaction((id: string, by: -1 | 1) => {
      arrange(groupsOf(channelsOnly()));
      const live = channelsOnly().filter((c) => !c.archived);
      const channel = live.find((c) => c.id === id);
      const siblings = live.filter((c) => c.group === channel?.group).map((c) => c.id);
      const other = siblings[siblings.indexOf(id) + by];
      if (!channel || !other) return;
      const order = db.prepare<[string], number>("SELECT sort_order FROM channels WHERE id = ?").pluck();
      const set = db.prepare("UPDATE channels SET sort_order = ? WHERE id = ?");
      const [mine, theirs] = [order.get(id)!, order.get(other)!];
      set.run(theirs, id);
      set.run(mine, other);
    }),
    setGroup: db.transaction(setGroup),
    place: db.transaction((id: string, group: string | null, before: string | null) => {
      setGroup(id, group);
      const siblings = channelsOnly().filter((c) => c.group === get(id)?.group).map((c) => c.id);
      const to = siblings.indexOf(before ?? "");
      if (to < 0 || before === id) return;
      const order = db.prepare<[string], number>("SELECT sort_order FROM channels WHERE id = ?").pluck();
      const slots = siblings.map((each) => order.get(each)!);
      const next = siblings.filter((each) => each !== id);
      next.splice(to, 0, id);
      const set = db.prepare("UPDATE channels SET sort_order = ? WHERE id = ?");
      next.forEach((each, index) => set.run(slots[index]!, each));
    }),
    renameGroup: db.transaction((group: string, name: string | null) => {
      const members = channelsOnly().filter((c) => c.group === group);
      const groups = groupsOf(channelsOnly());
      const other = name && groups.find((g) => g !== group && g.toLowerCase() === name.toLowerCase());
      if (!name || other) return members.forEach((c) => setGroup(c.id, other || null));
      db.prepare("UPDATE channels SET group_name = ? WHERE group_name = ?").run(name, group);
    }),
    moveGroup: db.transaction((group: string, by: -1 | 1) => {
      const all = groupsOf(channelsOnly());
      // Groups with only archived channels are not listed, so step over them.
      const shown = groupsOf(channelsOnly().filter((c) => !c.archived));
      const other = shown[shown.indexOf(group) + by];
      if (!shown.includes(group) || !other) return;
      arrange(all.map((g) => (g === group ? other : g === other ? group : g)));
    }),
    archive: (id: string, archived: boolean) =>
      db
        .prepare("UPDATE channels SET archived_at = ? WHERE id = ? AND kind = 'channel'")
        .run(archived ? Date.now() : null, id),
    /** Where the database is. Hearth's other files go beside it. */
    file: db.name,
    /** Every chat a channel had: its own, the copies made of them, its tasks' and their reviews'. */
    chatsOf: (id: string) =>
      db
        .prepare<{ id: string }, string>(
          `SELECT thread_id FROM channel_threads WHERE channel_id = @id
           UNION SELECT old_id FROM chat_copies WHERE thread_id IN (SELECT thread_id FROM channel_threads WHERE channel_id = @id)
           UNION SELECT thread_id FROM task_links WHERE channel_id = @id AND thread_id IS NOT NULL
           UNION SELECT json_extract(value, '$.threadId') FROM task_links, json_each(earlier_chats) WHERE channel_id = @id
           UNION SELECT thread_id FROM reviews WHERE thread_id IS NOT NULL AND link_id IN (SELECT id FROM task_links WHERE channel_id = @id)`,
        )
        .pluck()
        .all({ id }),
    remove: db.transaction((id: string) => {
      db.prepare("DELETE FROM chat_copies WHERE thread_id IN (SELECT thread_id FROM channel_threads WHERE channel_id = ?)").run(id);
      db.prepare("DELETE FROM reviews WHERE link_id IN (SELECT id FROM task_links WHERE channel_id = ?)").run(id);
      db.prepare("DELETE FROM change_reviews WHERE id IN (SELECT id FROM task_links WHERE channel_id = ?)").run(id);
      for (const table of ["memories", "channel_connectors", "library", "task_links", "channel_threads"])
        db.prepare(`DELETE FROM ${table} WHERE channel_id = ?`).run(id);
      db.prepare("DELETE FROM channels WHERE id = ? AND kind = 'channel'").run(id);
    }),
  };
}
