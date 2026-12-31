// @vitest-environment jsdom
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { fireEvent, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";

const app = await loadPluginApp(() => import("./app"));
const channel = {
  id: "c1", kind: "channel", name: "Travel", purpose: "Plan trips", color: "#3b82f6", icon: "Globe",
  providerId: "claude-code", model: "sonnet", reasoningLevel: "medium", permissionMode: "accept-edits",
  projectId: "proj_personal", machineId: null, closeFinished: false, threadId: "thr_1", group: null as string | null, archived: false,
  status: "needs-input", error: null, outdated: false, continuesAt: null as number | null, pastChats: [], summary: null, summaryUpdatedAt: null,
};
const everything = { ...channel, id: "everything", kind: "everything", name: "Everything", purpose: "", status: "idle", summary: null };
const task = {
  id: "k1", key: "TRAVEL-1", title: "Compare trains", channelId: "c1", state: "review",
  summary: "Done", error: null, threadId: "thr_9", parentId: null as string | null, code: false, continuesAt: null as number | null, handOver: null as { to: string; fullAccess: boolean } | null, earlier: [] as { threadId: string; agent: string; endedAt: number }[],
  steps: [{ title: "List trains", state: "done" }, { title: "Compare prices", state: "now", note: "2 of 3 checked" }, { title: "Pick one", state: "next" }], updatedAt: 1,
};
const packing = { ...channel, id: "c2", name: "Packing", status: "unread", group: "Trips" };
const plan = { id: "s1", channelId: "c1", title: "Check fares", instructions: "Look", cron: "30 8 * * 1-5", on: true, nextRunAt: Date.now() + 1000, last: null, itemId: null };
const item = { id: "f1", taskId: "k1", channelId: "c1", hostId: "h1", path: "/work/my plan.md", title: "Rail plan", type: "document", excerpt: "By train", pinned: false, updatedAt: 1 };
const pull = {
  number: 7, title: "Fix add", state: "open", url: "https://github.com/me/app/pull/7", author: "ann", base: "main", head: "bb/fix", mergeable: "yes",
  headSha: "s1", decision: "", checks: { passing: 1, failing: 1, pending: 0 }, mine: false,
};
const finding = (id: string, severity: string) => ({ id, severity, title: id, detail: "Why", file: "a.ts", line: 1, status: "open" });
const reviewDoc = {
  branch: "bb/fix", base: "main", baseSha: "s0", headSha: "s1", headNow: "s1", dirty: false, pr: pull, state: "ready", startedAt: 1, round: 1, summary: "Adds numbers.",
  files: [{ path: "a.ts", status: "modified", adds: 1, dels: 1, hunks: ["h1"] }, { path: "x.lock", status: "modified", adds: 9, dels: 9, hunks: [], skipped: "lockfile" }],
  hunks: [{ id: "h1", file: "a.ts", oldStart: 1, newStart: 1, lines: ["-const a = 1;", "+const a = 2;"] }],
  groups: [{ title: "The sum", explanation: "Look here", hunks: ["h1"] }], findings: [{ ...finding("Big", "bug"), by: "Security", history: [{ round: 1, at: 1, what: "found" }, { round: 2, at: 2, what: "moved", note: "b.ts:4 -> a.ts:1" }] }, finding("Small", "info")], nextFinding: 3,
  readers: [{ name: "Security", found: 1 }, { name: "Speed", error: "Out of credit" }],
};
let coding = false;
/** What the review of a task says about its checks. */
let proving: { checks?: unknown; proof?: unknown } = {};
/** How often the task list was asked for. */
let loaded = 0;
let helping = false;
/** Set when Packing's chat is outdated: what its update answers. */
let stale: (() => unknown) | null = null;
const actions: unknown[] = [];
/** Set once Travel is deleted, so the list leaves it out. */
let deleted = false;
const render = (subPath: string, save?: (input: any) => unknown, component = app.navPanels[0]!.component) =>
  renderSlot({ ...app.navPanels[0]!, component }, { subPath }, {
    rpc: {
      list: () => ({ channels: [everything, ...(deleted ? [] : [channel]), stale ? { ...packing, outdated: true } : packing] }),
      refresh_chat: () => stale!(),
      set_group: (input: unknown) => (actions.push(input), null),
      rename_group: (input: unknown) => (actions.push(input), null),
      summary_settings: () => ({ model: { providerId: "claude-code", model: "sonnet" }, error: "Out of credit" }),
      library: () => ({ items: [item] }),
      search: ({ query }: { query: string }) => ({ hits: query === "old" ? [
        { kind: "task", title: "Old plan", note: "", channelId: "c1", to: "task/k9", threadId: null, at: 1 },
        { kind: "chat", title: "Travel", note: "", channelId: "c1", to: null, threadId: "thr_old", at: 1 },
      ] : [] }),
      update_item: (input: unknown) => (actions.push(input), null),
      ask_item: (input: unknown) => (actions.push(input), null),
      schedules: () => ({ schedules: [plan] }),
      proactive: () => ({ paused: false, brief: { on: false, time: "08:00" }, checkins: { on: false }, quiet: { on: false, from: "22:00", to: "07:00" }, dailyLimit: 10 }),
      set_proactive: (input: unknown) => (actions.push(input), null),
      set_schedule: (input: unknown) => (actions.push(input), null),
      save_schedule: (input: unknown) => (actions.push(input), null),
      task_details: () => ({ now: null, decisions: ["Skipped buses"], files: [{ path: "a.md", changed: true }] }),
      tasks: () => (loaded++, { tasks: [task, { ...task, id: "k2", title: "Book hotel", state: "working" }, { ...task, id: "k3", title: "Quit early", state: "stopped" }, ...(helping ? [{ ...task, id: "h1", title: "Hero", parentId: "k2", state: "done" }, { ...task, id: "h2", title: "Footer", parentId: "k2", state: "needs-input" }] : []), ...(coding ? [{ ...task, id: "k4", title: "Fix add", code: true }] : [])] }),
      memories: () => ({ memories: [{ id: "m1", text: "Prefers trains" }] }),
      remove_memory: (input: unknown) => (actions.push(input), null),
      connectors: () => ({ connectors: [{ id: "c_notes", name: "Notes", url: "https://notes.test/mcp", needsSignIn: false, on: true }], problem: null }),
      set_connector: (input: unknown) => (actions.push(input), null),
      chat_page: ({ threadId }: { threadId: string }) => threadId === "thr_old_task" ? { to: "task/k1", title: "x", channelId: "c1" } : { to: null, title: "Review of Fix add", channelId: "c1" },
      sessions: () => ({ sessions: [{ id: "s9", title: "Fix the login page", folder: "/work/app", at: 1 }] }),
      import_session: (input: unknown) => (actions.push(input), { id: "c2" }),
      code: () => ({
        branch: "bb/fix", base: "main", problem: null, ship: 0, autofix: { on: false, tries: 0, max: 3, note: null }, pull,
        files: [{ path: "a.ts", previousPath: null, kind: "modified", additions: 2, deletions: 1, patch: null }],
      }),
      review: ({ since }: { since: number }) => ({ updatedAt: 5, doc: since === 5 ? null : { ...reviewDoc, ...(proving.proof ? { proof: proving.proof } : {}) }, busy: false, progress: null, url: null, checks: proving.checks ?? null, drafting: false }),
      refresh_review: () => null,
      review_settings: () => ({ reviewer: null, check: "npm test", prove: false }),
      named_reviewers: () => ({ reviewers: [{ name: "Style", rules: "Short names", paths: "src/", on: true }] }),
      save_named_reviewers: (input: unknown) => (actions.push(input), null),
      suggest_checks: (input: unknown) => (actions.push(input), null),
      save_checks: (input: unknown) => (actions.push(input), null),
      check_picture: () => "data:image/png;base64,AAAA",
      linked_reviews: () => ({ reviews: [{ id: "v1", url: pull.url, title: "Fix add", repo: "github.com/me/app", ref: "#7", author: "ann", state: "ready", open: 2, fresh: true, unseen: true, risk: "critical", updatedAt: 1 }] }),
      auto_reviews: () => ({ repos: [{ repo: "github.com/me/app", on: false, error: null }], perDay: 20, skipped: [{ url: "https://github.com/me/app/pull/9", title: "Bump lib", repo: "github.com/me/app", ref: "#9", author: "bot", why: "Opened by a bot" }] }),
      set_auto_review: (input: unknown) => (actions.push(input), null),
      track_record: () => ({ approve: 10, changes: 2 }),
      open_link: (input: unknown) => (actions.push(input), { id: "v2" }),
      ship: (input: unknown) => (actions.push(input), null),
      comment_line: (input: unknown) => (actions.push(input), null),
      submit_review: (input: unknown) => (actions.push(input), "Sent to GitHub."),
      remove_review: (input: unknown) => (actions.push(input), null),
      fix_findings: (input: unknown) => (actions.push(input), null),
      set_autofix: (input: unknown) => (actions.push(input), null),
      archive: (input: unknown) => (actions.push(input), null),
      delete_channel: (input: unknown) => (actions.push(input), (deleted = true), null),
      remove_item: (input: unknown) => (actions.push(input), null),
      add_task: (input: unknown) => (actions.push(input), null),
      task_action: (input: unknown) => (actions.push(input), null),
      hand_over: (input: unknown) => (actions.push(input), null),
      options: () => ({
        providers: [{ id: "claude-code", name: "Claude", permissionModes: ["accept-edits", "full"] }],
        projects: [{ id: "proj_personal", name: "No project" }],
        machines: [],
      }),
      models: () => ({
        models: [{ id: "sonnet", name: "Sonnet", levels: [{ id: "medium", name: "Medium" }], defaultLevel: "medium", isDefault: true }],
        error: null,
      }),
      save: save ?? (() => ({ result: "saved", id: "c1" })),
    } as any,
  });

const renderSidebar = (subPath: string) => render(subPath, undefined, app.navPanels[0]!.experimental_sidebar!);

test("the sidebar opens channels and shows what waits in each", async () => {
  const list = renderSidebar("");
  const travel = await list.findByRole("button", { name: /Travel.*Needs input.*2 tasks waiting/ });
  // An empty address is Everything.
  expect(list.getByRole("button", { name: /^Everything/ }).getAttribute("aria-current")).toBe("page");
  fireEvent.click(travel);
  expect(JSON.stringify(list.inspection.navigateCalls)).toContain("c1");
  list.lifecycle.unmount();
});

test("Back from settings replaces the page", async () => {
  const page = render("c1/settings");
  fireEvent.click(await page.findByRole("button", { name: "Back" }));
  expect(JSON.stringify(page.inspection.navigateCalls)).toContain('"replace":true');
  page.lifecycle.unmount();
});

test("a change that needs a new chat is confirmed before it is sent", async () => {
  const calls: boolean[] = [];
  const page = render("c1/settings", ({ newChat }) => {
    calls.push(newChat);
    return { result: newChat ? "switching" : "needs-new-chat", id: "c1" };
  });
  fireEvent.click(await page.findByRole("button", { name: "Save" }));
  fireEvent.click(await page.findByRole("button", { name: "Start new chat" }));
  await page.findByRole("button", { name: "Start new chat" });
  expect(calls).toEqual([false, true]);
  page.lifecycle.unmount();
});

test("an outdated chat updates itself when opened, and says so only while it runs or fails", async () => {
  stale = () => new Promise(() => {});
  const waiting = render("c2");
  await waiting.findByText("Updating this chat");
  waiting.lifecycle.unmount();

  const answers = [() => Promise.reject(new Error("No room")), () => ({ updated: false })];
  stale = () => answers.shift()!();
  const page = render("c2");
  await page.findByText(/could not be updated.*No room/);
  fireEvent.click(page.getByRole("button", { name: "Try again" }));
  // Busy after all, so the chat is simply there.
  await waitFor(() => expect(answers).toEqual([]));
  await waitFor(() => expect(page.queryByText("Updating this chat")).toBeNull());
  expect(page.queryByRole("alert")).toBeNull();
  page.lifecycle.unmount();
  stale = null;
});

test("an unknown address opens Everything", async () => {
  const page = render("missing");
  await page.findByRole("heading", { name: "Everything" });
  page.lifecycle.unmount();
});

test("tasks list what needs the user first, keep to their channel, and a reviewed one can be marked done", async () => {
  const list = render("tasks/c1");
  await list.findByText("Compare trains");
  expect(list.getAllByRole("listitem").flatMap((li) => li.querySelector(".line-clamp-2")?.textContent ?? [])).toEqual([
    "Compare trains", "Quit early", "Book hotel",
  ]);
  fireEvent.click(list.getByRole("button", { name: "Resolved" }));
  await list.findByText("Finished tasks appear here.");
  list.lifecycle.unmount();

  actions.length = 0;
  const page = render("task/k1");
  fireEvent.click(await page.findByRole("button", { name: "Mark done" }));
  expect(actions).toEqual([{ id: "k1", action: "done" }]);
  page.lifecycle.unmount();
});

test("the page, the sidebar and the badge share one load of the tasks", async () => {
  const { component: Page, experimental_sidebar: Sidebar, experimental_useBadge: useBadge } = app.navPanels[0]! as any;
  loaded = 0;
  const view = render("c1", undefined, (props: any) => (useBadge(), <><Sidebar {...props} /><Page {...props} /></>));
  await view.findAllByText("Compare trains");
  expect(loaded).toBe(1);
  view.unmount();
});

test("cancelling a chat replacement does not submit the form", async () => {
  const calls: boolean[] = [];
  const page = render("c1/settings", ({ newChat }) => (calls.push(newChat), { result: "saved", id: "c1" }));
  fireEvent.click(await page.findByRole("button", { name: "Start a new chat" }));
  fireEvent.click(await page.findByRole("button", { name: "Cancel" }));
  await page.findByRole("button", { name: "Start a new chat" });
  expect(calls).toEqual([]);
  page.lifecycle.unmount();
});

test("summary settings belong to Everything and show the last failure", async () => {
  const main = render("everything/settings");
  await main.findByText(/Out of credit/);
  expect(main.queryByRole("switch", { name: "Close finished tasks automatically" })).toBeNull();
  main.lifecycle.unmount();
  const page = render("c1/settings");
  await page.findByRole("button", { name: "Save" });
  expect(page.queryByText("Channel summaries")).toBeNull();
  page.lifecycle.unmount();
});

test("a channel can close finished tasks automatically", async () => {
  const saved: any[] = [];
  const page = render("c1/settings", (input) => (saved.push(input.settings), { result: "saved", id: "c1" }));
  const toggle = await page.findByRole("switch", { name: "Close finished tasks automatically" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(page.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toMatchObject({ closeFinished: true });
  page.lifecycle.unmount();
});

test("bb's navigation counts waiting tasks, blocked channels and reviews not seen yet", async () => {
  const seen: unknown[] = [];
  const Badge = () => (seen.push(app.navPanels[0]!.experimental_useBadge!()), null);
  const page = renderSlot({ ...app.navPanels[0]!, component: Badge }, { subPath: "" }, {
    rpc: {
      list: () => ({ channels: [everything, channel] }), tasks: () => ({ tasks: [task] }),
      // A new one, a failed one nobody saw, and one that was seen.
      linked_reviews: () => ({ reviews: [{ state: "ready", fresh: true, unseen: true }, { state: "error", fresh: false, unseen: true }, { state: "error", fresh: false, unseen: false }] }),
    } as any,
  });
  await waitFor(() => expect(seen.at(-1)).toEqual({ count: 4, label: "4 waiting for you" }));
  page.lifecycle.unmount();
});

test("a task can be added from the list, and the box clears only once it is sent", async () => {
  actions.length = 0;
  const page = render("tasks/c1");
  const box = (await page.findByRole("textbox", { name: "Add a task" })) as HTMLInputElement;
  expect(page.queryByRole("button", { name: "Send" })).toBeNull();
  fireEvent.change(box, { target: { value: "Book a ferry" } });
  fireEvent.click(page.getByRole("button", { name: "Send" }));
  await page.findByText(/Sent to Travel/);
  expect(actions).toEqual([{ channelId: "c1", text: "Book a ferry" }]);
  expect(box.value).toBe("");
  page.lifecycle.unmount();
});

test("a new channel takes its agent from Everything but the most careful permissions", async () => {
  const saved: any[] = [];
  const page = render("new", (input) => (saved.push(input.settings), { result: "saved", id: "c2" }));
  fireEvent.change(await page.findByRole("textbox", { name: "Name" }), { target: { value: "Garden" } });
  fireEvent.change(page.getByRole("textbox", { name: "Purpose" }), { target: { value: "Plants" } });
  fireEvent.click(page.getByRole("button", { name: "Teal" }));
  fireEvent.click(page.getByRole("button", { name: "Create channel" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toMatchObject({ name: "Garden", color: "#10b981", providerId: "claude-code", model: "sonnet", permissionMode: "accept-edits", closeFinished: false });
  page.lifecycle.unmount();
});

test("a closed group hides its channels but still shows their news, and can be renamed", async () => {
  actions.length = 0;
  localStorage.clear();
  const list = renderSidebar("");
  const group = await list.findByRole("button", { name: "Trips" });
  await list.findByRole("button", { name: /^Packing/ });
  fireEvent.click(group);
  expect(list.queryByRole("button", { name: /^Packing/ })).toBeNull();
  await list.findByRole("button", { name: /Trips.*New reply/ });
  list.lifecycle.unmount();
  // Still closed next time, unless the open channel is in it.
  const again = renderSidebar("c2");
  await again.findByRole("button", { name: /^Packing/ });
  expect(again.getByRole("button", { name: "Trips" }).getAttribute("aria-expanded")).toBe("false");

  fireEvent.keyDown(again.getByRole("button", { name: "Trips actions" }), { key: "Enter" });
  fireEvent.click(await again.findByRole("menuitem", { name: "Rename group" }));
  fireEvent.change(await again.findByRole("textbox", { name: "Group name" }), { target: { value: "Travels" } });
  fireEvent.click(again.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(actions).toEqual([{ group: "Trips", name: "Travels" }]));
  again.lifecycle.unmount();
});

test("a channel can be moved to a new group, and a new one starts in the group it was added from", async () => {
  actions.length = 0;
  const page = render("c1");
  fireEvent.keyDown(await page.findByRole("button", { name: "Travel" }), { key: "Enter" });
  await page.findByRole("menuitem", { name: "Trips" });
  fireEvent.click(page.getByRole("menuitem", { name: "New group" }));
  expect(JSON.stringify(page.inspection.navigateCalls)).toContain("c1/group");
  page.lifecycle.unmount();
  const naming = render("c1/group");
  fireEvent.change(await naming.findByRole("textbox", { name: "New group name" }), { target: { value: "Fun" } });
  fireEvent.click(naming.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(actions).toEqual([{ id: "c1", group: "Fun" }]));
  naming.lifecycle.unmount();

  const saved: any[] = [];
  const form = render("new/c2", (input) => (saved.push(input), { result: "saved", id: "c3" }));
  await form.findByRole("heading", { name: "New channel in Trips" });
  fireEvent.change(await form.findByRole("textbox", { name: "Name" }), { target: { value: "Maps" } });
  fireEvent.change(form.getByRole("textbox", { name: "Purpose" }), { target: { value: "Maps" } });
  fireEvent.click(form.getByRole("button", { name: "Create channel" }));
  await waitFor(() => expect(saved[0]).toMatchObject({ group: "Trips", settings: { name: "Maps" } }));
  form.lifecycle.unmount();
});

test("keyboard commands follow the channel that is open", async () => {
  const run = (id: string) => {
    const went: string[] = [];
    void app.commands.find((c) => c.id === id)!.run({ navigate: { toPluginPanel: (_: string, o: any) => went.push(o.subPath) } } as any);
    return went;
  };
  expect(run("next")).toEqual([""]);
  const page = render("c1");
  await page.findByRole("heading", { name: "Travel" });
  expect([run("next"), run("previous"), run("toggle-tasks"), run("go-2")]).toEqual([["c2"], ["everything"], ["tasks/c1"], ["c2"]]);
  page.lifecycle.unmount();
  const list = render("tasks/c1/add");
  expect(await list.findByRole("textbox", { name: "Add a task" })).toBe(document.activeElement);
  expect(run("toggle-tasks")).toEqual(["c1"]);
  list.lifecycle.unmount();
});

test("schedules can be switched, edited, planned and all paused", async () => {
  const page = render("tasks/c1");
  fireEvent.click(await page.findByRole("button", { name: "Scheduled" }));
  await page.findByText(/^Weekdays at 0?8:30/);
  fireEvent.click(page.getByRole("switch", { name: "Check fares" }));
  await waitFor(() => expect(actions.at(-1)).toEqual({ id: "s1", on: false }));
  fireEvent.click(page.getByRole("switch", { name: "Pause everything" }));
  await waitFor(() => expect(actions.at(-1)).toMatchObject({ paused: true, dailyLimit: 10 }));

  fireEvent.click(page.getByText(/^Weekdays at 0?8:30/));
  fireEvent.change(await page.findByLabelText("Time"), { target: { value: "09:05" } });
  fireEvent.click(page.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(actions.at(-1)).toMatchObject({ id: "s1", channelId: "c1", cron: "5 9 * * 1-5" }));
  page.lifecycle.unmount();
});

test("a task's page lists its decisions and files", async () => {
  const page = render("task/k1");
  await page.findByText("1 decision, 1 file");
  expect(page.getByText("Skipped buses")).toBeTruthy();
  page.lifecycle.unmount();
});

test("the library opens files and searches everything", async () => {
  const page = render("library");
  fireEvent.click(await page.findByRole("button", { name: /Rail plan/ }));
  expect(JSON.stringify(page.inspection.navigateCalls.at(-1))).toContain("item/f1");
  fireEvent.change(page.getByRole("searchbox"), { target: { value: "old" } });
  fireEvent.click(await page.findByText("Old plan"));
  expect(JSON.stringify(page.inspection.navigateCalls.at(-1))).toContain("task/k9");
  page.lifecycle.unmount();
});

test("a file can be pinned and changed from its page", async () => {
  const page = render("item/f1");
  fireEvent.click(await page.findByRole("button", { name: "Pin" }));
  await waitFor(() => expect(actions.at(-1)).toEqual({ id: "f1", title: null, pinned: true }));
  fireEvent.change(page.getByLabelText("Ask for a change"), { target: { value: "Shorter" } });
  fireEvent.click(page.getByRole("button", { name: "Send" }));
  await page.findByText(/^Asked/);
  expect(actions.at(-1)).toEqual({ id: "f1", text: "Shorter" });
  page.lifecycle.unmount();
});

test("a coding task shows its pull request, and only ticked findings are fixed", async () => {
  coding = true;
  localStorage.setItem("channels:tasks-open", "no");
  const page = render("task/k4");
  try {
    fireEvent.click(await page.findByRole("button", { name: "Changes" }));
    await page.findByText("1 of 2 checks failed.");
    // A failing pull request cannot be merged from here.
    expect((page.getByRole("button", { name: "Merge" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(page.getByRole("button", { name: "Fix 1 selected" }));
    await waitFor(() => expect(actions.at(-1)).toEqual({ id: "k4", findings: ["Big"] }));
    fireEvent.click(page.getByRole("switch", { name: "Auto-fix" }));
    await waitFor(() => expect(actions.at(-1)).toEqual({ id: "k4", on: true }));
    actions.length = 0;
    await waitFor(() => expect((page.getByRole("button", { name: "Ship" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(page.getByRole("button", { name: "Ship" }));
    await waitFor(() => expect(actions).toEqual([{ id: "k4", on: true }]));
  } finally {
    page.lifecycle.unmount();
    localStorage.removeItem("channels:tasks-open");
    coding = false;
  }
});

test("checks run once the user agrees to them, and show what proved them", async () => {
  coding = true;
  const checks = [
    { id: "C1", kind: "command", text: "It adds", run: "npm test", url: "" },
    { id: "C2", kind: "page", text: "The sum shows", run: "npm start", url: "http://localhost:3000" },
  ];
  proving = { checks: { approved: false, error: null, asks: [], checks } };
  const page = render("review/k4");
  fireEvent.change(await page.findByLabelText("Command of check 1"), { target: { value: "npm run sum" } });
  fireEvent.click(page.getByRole("button", { name: "Remove check 2" }));
  fireEvent.click(page.getByRole("button", { name: "Agree and run" }));
  await waitFor(() => expect(actions.at(-1)).toEqual({ id: "k4", checks: [{ kind: "command", text: "It adds", run: "npm run sum", url: "" }] }));
  page.lifecycle.unmount();

  proving = {
    checks: { approved: true, error: null, asks: [], checks },
    proof: { state: "done", startedAt: 1, results: [{ ...checks[0], status: "failed", reason: "It ended with exit code 1.", output: "2 is not 3" }, { ...checks[1], status: "passed", reason: "It says 3.", shot: true }] },
  };
  const done = render("review/k4");
  await done.findByText("1 of 2 checks proven");
  expect(done.getByText("2 is not 3")).toBeTruthy();
  const picture = done.getByText("Picture of the page").closest("details")!;
  picture.open = true;
  fireEvent(picture, new Event("toggle"));
  await done.findByAltText("The page at http://localhost:3000");
  fireEvent.click(done.getByRole("button", { name: "Have it fixed" }));
  await waitFor(() => expect(actions.at(-1)).toEqual({ id: "k4", findings: null }));
  done.lifecycle.unmount();
  proving = {};
  coding = false;
});

test("a pasted link opens a guided review, where lines take comments and only a press sends", async () => {
  const list = render("reviews");
  await list.findByText("2 findings");
  fireEvent.change(list.getByLabelText("Link to a pull or merge request"), { target: { value: "https://gitlab.com/a/b/-/merge_requests/3" } });
  fireEvent.click(list.getByRole("button", { name: "Review" }));
  await waitFor(() => expect(JSON.stringify(list.inspection.navigateCalls.at(-1))).toContain("review/v2"));
  fireEvent.contextMenu(list.getByRole("button", { name: /Fix add/ }));
  fireEvent.click(await list.findByRole("menuitem", { name: "Remove this review" }));
  await waitFor(() => expect(actions.at(-1)).toEqual({ id: "v1" }));
  list.lifecycle.unmount();

  const page = render("review/v1");
  await page.findByText("The sum");
  await page.findByText(/Not reviewed: x.lock \(lock file\)/);
  // No agent works on somebody else's request.
  expect(page.queryByRole("button", { name: /^Fix/ })).toBeNull();
  expect(page.queryByRole("button", { name: "Ship" })).toBeNull();
  fireEvent.click(page.getByRole("button", { name: "Comment on line 1" }));
  fireEvent.change(page.getByRole("textbox", { name: "Comment on line 1" }), { target: { value: "Name it" } });
  fireEvent.click(page.getAllByRole("button", { name: "Send" }).find((each) => !(each as HTMLButtonElement).disabled)!);
  await waitFor(() => expect(actions.at(-1)).toEqual({ id: "v1", hunk: "h1", line: 1, text: "Name it" }));
  fireEvent.click(page.getByText("Send a review to GitHub"));
  expect((page.getByRole("button", { name: "Comment" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(page.getByRole("checkbox", { name: "Big" }));
  await page.findByText(/\*\*Bug: Big\*\*/);
  fireEvent.click(page.getByRole("button", { name: "Request changes" }));
  await waitFor(() => expect(actions.at(-1)).toEqual({ id: "v1", event: "REQUEST_CHANGES", body: "", findings: ["Big"] }));
  await page.findByText("Sent to GitHub.");
  page.lifecycle.unmount();
});

test("a repository is switched on for automatic reviews, and what was left alone can be reviewed", async () => {
  const list = render("reviews");
  await list.findByText("New");
  fireEvent.click(await list.findByRole("switch", { name: "Review new requests in github.com/me/app" }));
  await waitFor(() => expect(actions.at(-1)).toEqual({ repo: "github.com/me/app", on: true }));
  await list.findByText(/Opened by a bot/);
  fireEvent.click(list.getByRole("button", { name: "Review Bump lib now" }));
  await waitFor(() => expect(actions.at(-1)).toEqual({ url: "https://github.com/me/app/pull/9" }));
  list.lifecycle.unmount();
  const sidebar = renderSidebar("");
  await sidebar.findByRole("img", { name: "1 new review" });
  sidebar.lifecycle.unmount();
});

test("a named reviewer is added from a starter, and a finding says who raised it and what happened to it", async () => {
  const list = render("reviews");
  fireEvent.click(await list.findByText("Named reviewers"));
  fireEvent.click(list.getByRole("button", { name: "Add Security" }));
  fireEvent.change(list.getByLabelText("Files it reads"), { target: { value: "api/" } });
  fireEvent.click(list.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(actions.at(-1)).toMatchObject({ reviewers: [{ name: "Style" }, { name: "Security", paths: "api/", on: true }] }));
  fireEvent.click(list.getByRole("switch", { name: "Use Style" }));
  await waitFor(() => expect(actions.at(-1)).toMatchObject({ reviewers: [{ name: "Style", on: false }] }));
  list.lifecycle.unmount();

  const page = render("review/v1");
  await page.findByText("Round 2: moved. b.ts:4 -> a.ts:1");
  expect(page.getAllByText(/by Security/).length).toBeGreaterThan(0);
  expect(page.getByText(/failed: Out of credit/)).toBeTruthy();
  page.lifecycle.unmount();
});

test("helpers sit under their task, and only a question from one is for the user", async () => {
  helping = true;
  try {
    const list = render("tasks/c1");
    const helpers = await list.findByRole("list", { name: "Helpers" });
    expect(helpers.closest("li")?.textContent).toContain("Book hotel");
    expect(helpers.textContent).toMatch(/Footer.*Hero|Hero.*Footer/);
    list.lifecycle.unmount();
    const side = renderSidebar("");
    await side.findByRole("button", { name: /Travel.*3 tasks waiting/ });
    side.lifecycle.unmount();
    const page = render("task/k2");
    await page.findByText("1 of 2 helpers done");
    page.lifecycle.unmount();
    const helper = render("task/h1");
    fireEvent.click(await helper.findByRole("button", { name: "Back" }));
    expect(JSON.stringify(helper.inspection.navigateCalls)).toContain("task/k2");
    helper.lifecycle.unmount();
  } finally {
    helping = false;
  }
});

test("a channel's settings hold its notes and connectors", async () => {
  actions.length = 0;
  const page = render("c1/settings");
  fireEvent.click(await page.findByRole("button", { name: "Forget: Prefers trains" }));
  fireEvent.click(await page.findByRole("switch", { name: "Use Notes" }));
  await waitFor(() => expect(actions).toEqual([{ id: "c1", memoryId: "m1" }, { id: "c1", connector: "c_notes", on: false }]));
  page.lifecycle.unmount();
});

test("a Claude Code chat is sent to an agent only after a second tap that names it", async () => {
  actions.length = 0;
  const page = render("import");
  fireEvent.click(await page.findByRole("button", { name: /Fix the login page/ }));
  await page.findByText(/goes to Claude, the agent Everything uses/);
  expect(actions).toEqual([]);
  fireEvent.click(page.getByRole("button", { name: "Continue in a new channel" }));
  await waitFor(() => expect(JSON.stringify(page.inspection.navigateCalls)).toContain("c2"));
  expect(actions).toEqual([{ id: "s9" }]);
  page.lifecycle.unmount();
});

test("links to chats inside a page stay in Hearth", async () => {
  const page = render("task/k1");
  const back = await page.findByRole("button", { name: "Back" });
  const click = (href: string, init = {}) => {
    const link = document.createElement("a");
    link.href = href;
    back.closest("section")!.append(link);
    const stayed = !fireEvent.click(link, init);
    link.remove();
    return [stayed, JSON.stringify(page.inspection.navigateCalls.at(-1) ?? null)] as const;
  };
  // Everything and Travel share this chat in the test data.
  expect(click("/threads/thr_1")).toEqual([true, expect.stringContaining('"everything"')]);
  expect(click("/projects/p1/threads/thr_9#message=4")).toEqual([true, expect.stringContaining('"task/k1"')]);
  expect(click("/projects/p1/threads/thr_else")).toEqual([true, expect.stringContaining('"chat/thr_else"')]);
  const before = page.inspection.navigateCalls.length;
  // A new tab, another site and the rest of bb are left alone.
  expect(click("/threads/thr_1", { metaKey: true })[0]).toBe(false);
  expect(click("https://example.com/threads/thr_1")[0]).toBe(false);
  expect(click("/projects/p1")[0]).toBe(false);
  expect(page.inspection.navigateCalls.length).toBe(before);
  page.lifecycle.unmount();
});

test("a chat without a page of its own opens in Hearth, and an older task's chat leads to the task", async () => {
  const page = render("chat/thr_review");
  await page.findByRole("heading", { name: /Review of Fix add/ });
  page.lifecycle.unmount();
  const old = render("chat/thr_old_task");
  await waitFor(() => expect(JSON.stringify(old.inspection.navigateCalls)).toContain('"task/k1"'));
  old.lifecycle.unmount();
});

test("a right click opens what can be done with a channel, a task and a file", async () => {
  const list = renderSidebar("");
  fireEvent.contextMenu(await list.findByRole("button", { name: /Travel.*Needs input/ }));
  fireEvent.click(await list.findByRole("menuitem", { name: "Delete channel" }));
  // It only opens the question.
  expect(JSON.stringify(list.inspection.navigateCalls)).toContain("c1/delete");
  list.lifecycle.unmount();

  const tasks = render("tasks/c1");
  fireEvent.contextMenu(await tasks.findByRole("button", { name: /Compare trains/ }));
  fireEvent.click(await tasks.findByRole("menuitem", { name: "Mark done" }));
  await waitFor(() => expect(actions).toContainEqual({ id: "k1", action: "done" }));
  tasks.lifecycle.unmount();

  const files = render("library");
  fireEvent.contextMenu(await files.findByRole("button", { name: /Rail plan/ }));
  fireEvent.click(await files.findByRole("menuitem", { name: "Remove from library" }));
  await waitFor(() => expect(actions).toContainEqual({ id: "f1" }));
  files.lifecycle.unmount();
});

test("a file that already refreshes on a schedule opens that schedule from the list", async () => {
  Object.assign(plan, { itemId: "f1" });
  const page = render("item/f1/schedule");
  try {
    await page.findByDisplayValue("Check fares");
  } finally {
    page.lifecycle.unmount();
    Object.assign(plan, { itemId: null });
  }
});

test("deleting a channel asks first", async () => {
  const page = render("c1/delete");
  await page.findByText("Delete Travel?");
  expect(actions).not.toContainEqual({ id: "c1" });
  fireEvent.click(page.getByRole("button", { name: "Delete channel" }));
  await waitFor(() => expect(actions).toContainEqual({ id: "c1" }));
  await waitFor(() => expect(JSON.stringify(page.inspection.navigateCalls)).toContain('"replace":true'));
  // Once the channel is gone, Everything takes its place and the question goes with it.
  await page.findByRole("button", { name: "Everything" });
  expect(page.queryByText("Delete Travel?")).toBeNull();
  page.lifecycle.unmount();
  deleted = false;
});

test("a task opened from a channel's chat shows beside it, and the arrows go through that channel's tasks", async () => {
  const page = render("c1");
  fireEvent.click(await page.findByRole("button", { name: /Compare trains/ }));
  expect(JSON.stringify(page.inspection.navigateCalls.at(-1))).toContain("c1/task/k1");
  page.lifecycle.unmount();
  const side = render("c1/task/k1");
  await side.findByRole("heading", { name: "Compare trains" });
  // The channel is still there.
  expect(side.getByRole("button", { name: "Travel" })).toBeTruthy();
  expect(side.getByLabelText("Task 1 of 3")).toBeTruthy();
  fireEvent.click(side.getByRole("button", { name: "Next task" }));
  expect(JSON.stringify(side.inspection.navigateCalls.at(-1))).toContain("c1/task/k3");
  fireEvent.click(side.getByRole("button", { name: "Back" }));
  expect(JSON.stringify(side.inspection.navigateCalls.at(-1))).toMatch(/"c1"/);
  side.lifecycle.unmount();
});

test("tasks can be searched, and show the file they made", async () => {
  const page = render("tasks/c1");
  await page.findByRole("button", { name: /Rail plan/ });
  fireEvent.click(page.getByRole("button", { name: "Search tasks" }));
  fireEvent.change(page.getByRole("searchbox", { name: "Search these tasks" }), { target: { value: "hotel book" } });
  expect(page.queryByText("Compare trains")).toBeNull();
  expect(page.getByText("Book hotel")).toBeTruthy();
  page.lifecycle.unmount();
});

test("coding tasks are listed as sessions, and channels with a project as projects", async () => {
  coding = true;
  const was = packing.group;
  Object.assign(packing, { group: null, projectId: "p1" });
  const side = renderSidebar("");
  try {
    fireEvent.click(await side.findByRole("button", { name: /^Fix add/ }));
    expect(JSON.stringify(side.inspection.navigateCalls.at(-1))).toContain("task/k4");
    const under = (name: string) => side.getByRole("heading", { name }).parentElement!.parentElement!.textContent;
    expect([under("Projects"), under("Sessions")]).toEqual([expect.stringContaining("Packing"), expect.not.stringContaining("Compare trains")]);
    expect(under("Channels")).not.toContain("Packing");
  } finally {
    side.lifecycle.unmount();
    Object.assign(packing, { group: was, projectId: "proj_personal" });
    coding = false;
  }
});

test("a task shows its plan, and the list says what a working one is doing", async () => {
  const page = render("task/k2");
  await page.findByText("1 of 3 steps done");
  expect(page.getByText("Compare prices", { selector: "li span" }).closest("li")?.getAttribute("aria-current")).toBe("step");
  expect(page.getByText("1 earlier step")).toBeTruthy();
  const list = page.getByRole("region", { name: "Task list" });
  expect(list.textContent).toContain("Compare prices: 2 of 3 checked");
  page.lifecycle.unmount();
});

test("a task in review and a linked review carry their risk, and the Reviews page the record", async () => {
  Object.assign(task, { risk: "low" });
  try {
    const list = render("tasks/c1");
    expect((await list.findByRole("button", { name: /Compare trains/ })).textContent).toContain("Low risk");
    list.lifecycle.unmount();
    const page = render("task/k1");
    await waitFor(() => expect(page.getByRole("heading", { name: "Compare trains" }).parentElement!.textContent).toContain("Low risk"));
    page.lifecycle.unmount();
  } finally {
    // A key left as undefined is not JSON, and breaks every later load.
    delete (task as { risk?: string }).risk;
  }
  const reviews = render("reviews");
  expect((await reviews.findByRole("button", { name: /Fix add/ })).textContent).toContain("Critical risk");
  await reviews.findByText("Hearth would have approved 12 changes. You asked for changes in 2 of them.");
  reviews.lifecycle.unmount();
});

test("a review shows the judged risk, the reviewer's words and what keeps it from being lower", async () => {
  Object.assign(reviewDoc, { risk: { level: "low", explanation: "Only a sum." } });
  try {
    const page = render("review/v1");
    await page.findByText("Medium risk.");
    expect(page.getAllByText("Only a sum.")).toHaveLength(1);
    const why = page.getByRole("list", { name: "Why the risk is not lower" });
    expect(Array.from(why.children, (li) => li.textContent)).toEqual(["Checks are failing", "Bugs or warnings are still open"]);
    page.lifecycle.unmount();
  } finally {
    Object.assign(reviewDoc, { risk: undefined });
  }
});

test("a task that waits for a limit says when it goes on, and does not wait for the user", async () => {
  const at = new Date().setHours(14, 0, 0, 0);
  const text = `Continues at ${new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  Object.assign(task, { state: "working", continuesAt: at });
  Object.assign(channel, { status: "working", continuesAt: at });
  try {
    const list = render("tasks/c1");
    const row = await list.findByRole("button", { name: /Compare trains/ });
    expect(row.textContent).toContain(text);
    expect(list.getByText("Waiting for you \u00b7 1")).toBeTruthy();
    list.lifecycle.unmount();

    const page = render("task/k1");
    await page.findAllByText(text);
    expect(page.queryByRole("button", { name: "Mark done" })).toBeNull();
    page.lifecycle.unmount();

    const side = renderSidebar("");
    expect((await side.findByRole("button", { name: /^Travel/ })).textContent).toContain(text);
    side.lifecycle.unmount();
    // Another day is named.
    Object.assign(task, { continuesAt: at + 86_400_000 });
    const later = render("task/k1");
    await later.findAllByText(new RegExp(`^Continues at ${new Date(at + 86_400_000).toLocaleDateString(undefined, { weekday: "short" })} `));
    later.lifecycle.unmount();
  } finally {
    Object.assign(task, { state: "review", continuesAt: null });
    Object.assign(channel, { status: "needs-input", continuesAt: null });
  }
});

test("a task is handed over only after a second press, and links its earlier chats", async () => {
  const open = async (page: ReturnType<typeof render>) => fireEvent.keyDown(await page.findByRole("button", { name: "Task actions" }), { key: "Enter" });
  const without = render("task/k1");
  await open(without);
  await without.findByRole("menuitem", { name: "Cancel task" });
  expect(without.queryByRole("menuitem", { name: /Hand over/ })).toBeNull();
  expect(without.queryByText(/Earlier chat/)).toBeNull();
  without.lifecycle.unmount();

  Object.assign(task, { handOver: { to: "Pi", fullAccess: true }, earlier: [{ threadId: "thr_old", agent: "Claude", endedAt: 1 }] });
  try {
    actions.length = 0;
    const page = render("task/k1");
    fireEvent.click(await page.findByRole("button", { name: "Earlier chat with Claude" }));
    expect(JSON.stringify(page.inspection.navigateCalls.at(-1))).toContain("chat/thr_old");
    await open(page);
    fireEvent.click(await page.findByRole("menuitem", { name: "Hand over to Pi" }));
    expect((await page.findByRole("alert")).textContent).toContain("full access");
    expect(actions).toEqual([]);
    fireEvent.click(page.getByRole("button", { name: "Hand over" }));
    await waitFor(() => expect(actions).toEqual([{ id: "k1" }]));
    page.lifecycle.unmount();
  } finally {
    Object.assign(task, { handOver: null, earlier: [] });
  }
});
