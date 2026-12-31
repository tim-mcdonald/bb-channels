import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useBbNavigate, useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import { Changes } from "./app-code";
import { Card } from "./app-library";
import { ScheduleList, timeOf, useSchedules } from "./app-schedules";
import type { ChannelView, ItemView, rpcContract, Step, TaskDetails, TaskView } from "./contract";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ListLoadingPlaceholder } from "@/components/ui/list-loading-placeholder";
import { Icon } from "@/components/ui/icon";
import { usePointerCoarse } from "@/components/ui/hooks/use-pointer-coarse";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { ChatView } from "./chat-view";
import { shared } from "./lib/shared";
import { APPEAR, Bar, ChannelIcon, IconButton, messageOf, Problem, RightClick, RiskLabel, Row, SectionLabel, Spinner, Tabs, TOUCH } from "./ui";

// In the order they are listed: what needs the user comes first.
export const STATES: Record<TaskView["state"], string> = {
  "needs-input": "Needs input",
  review: "Ready for review",
  failed: "Failed",
  stopped: "Stopped, not handed in",
  working: "Working",
  done: "Done",
  canceled: "Canceled",
};
const ORDER = Object.keys(STATES) as TaskView["state"][];
const WAITING: TaskView["state"][] = ["needs-input", "review", "failed", "stopped"];
export const isClosed = (task: TaskView) => task.state === "done" || task.state === "canceled";

const byState = (a: TaskView, b: TaskView) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.updatedAt - a.updatedAt;
/** One channel's open tasks, or everyone's for null, in the order they are listed. */
const openTasks = (tasks: TaskView[], channelId: string | null) =>
  tasks.filter((t) => !t.parentId && !isClosed(t) && (!channelId || t.channelId === channelId)).sort(byState);

export function useTasks(subPath: string) {
  const rpc = useRpc<typeof rpcContract>();
  const [tasks, setTasks] = useState<TaskView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const also = /(?:^|\/)task\/([^/]+)/.exec(subPath)?.[1] ?? null;
  const refetch = useCallback(async () => {
    try {
      setTasks((await shared(`tasks:${also ?? ""}`, () => rpc.call("tasks", also ? { also } : null))).tasks);
      setError(null);
    } catch (cause) {
      setError(messageOf(cause));
    }
  }, [rpc, also]);
  const connection = useRealtimeConnectionState();
  // Tasks edited in bb's own tracker send no signal, so opening a page also refetches.
  useEffect(() => void refetch(), [refetch, connection, subPath]);
  useRealtime("changed", refetch);
  // A helper's result goes to its task. Only a question from it is for the user.
  const waiting = tasks?.filter((t) => (t.parentId ? t.state === "needs-input" : WAITING.includes(t.state))) ?? [];
  return { tasks, error, refetch, waiting };
}

const TONE: Partial<Record<TaskView["state"], string>> = {
  "needs-input": "text-warning-text",
  review: "text-success-foreground",
  failed: "text-destructive-text",
};
// Rings, like a progress circle: nearly closed when it is ready, dotted when nothing is happening.
const RING: Partial<Record<TaskView["state"], string>> = {
  review: "border-2 border-success border-r-transparent -rotate-45",
  stopped: "border-2 border-dotted border-muted-foreground",
};
const ICON: Partial<Record<TaskView["state"], string>> = {
  "needs-input": "CircleQuestion",
  failed: "AlertCircle",
  done: "CircleCheck",
  canceled: "CircleX",
};

/** "Continues at 14:00", with the day if that is not today. */
export function continuesText(at: number) {
  const day = new Date(at).toDateString() === new Date().toDateString() ? "" : `${new Date(at).toLocaleDateString(undefined, { weekday: "short" })} `;
  return `Continues at ${day}${timeOf(at)}`;
}
export const stateText = (task: Pick<TaskView, "state" | "continuesAt">) => (task.continuesAt ? continuesText(task.continuesAt) : STATES[task.state]);

export function StateIcon({ state, continuesAt }: { state: TaskView["state"]; continuesAt?: number | null }) {
  // Nothing happens until then, so nothing spins.
  if (continuesAt) return <Icon name="Calendar" aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />;
  if (state === "working") return <Spinner label={STATES.working} />;
  if (RING[state]) return <span aria-hidden="true" className={cn("size-4 shrink-0 rounded-full", RING[state])} />;
  return <Icon name={ICON[state]!} aria-hidden="true" className={cn("size-4 shrink-0", TONE[state] ?? "text-muted-foreground")} />;
}

export function ago(time: number) {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  return minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}

const TABS = ["All", "Scheduled", "Resolved"] as const;
const EMPTY = {
  All: ["Nothing in progress", "Add a task above, or ask for one in the chat."],
  Resolved: ["Nothing finished yet", "Finished tasks appear here."],
};

/** What can be done with a task besides opening it. */
function TaskActions({ task, act, handOver }: { task: TaskView; act: (id: string, action: "done" | "cancel" | "retry") => void; handOver?: () => void }) {
  const navigate = useBbNavigate();
  const closed = isClosed(task);
  return (
    <>
      {!closed && task.threadId && !["working", "needs-input"].includes(task.state) && <DropdownMenuItem onSelect={() => act(task.id, "done")}>Mark done</DropdownMenuItem>}
      {!closed && (task.state === "failed" || task.error) && <DropdownMenuItem onSelect={() => act(task.id, "retry")}>Try again</DropdownMenuItem>}
      {handOver && task.handOver && <DropdownMenuItem onSelect={handOver}>Hand over to {task.handOver.to}</DropdownMenuItem>}
      {task.threadId && <DropdownMenuItem onSelect={() => navigate.toThread(task.threadId!)}>{task.code ? "Open in bb, with a terminal" : "Open in bb"}</DropdownMenuItem>}
      {!closed && <DropdownMenuItem variant="destructive" onSelect={() => act(task.id, "cancel")}>Cancel task</DropdownMenuItem>}
    </>
  );
}

/** The parts a task was split into, in the order they were started. */
function Helpers({ tasks, selectedId, open, className }: { tasks: TaskView[]; selectedId?: string; open: (subPath: string) => void; className?: string }) {
  if (!tasks.length) return null;
  return (
    <ul aria-label="Helpers" className={className}>
      {tasks.map((task) => (
        <li key={task.id} className={APPEAR}>
          <Row active={task.id === selectedId} onClick={() => open(`task/${task.id}`)}>
            <StateIcon state={task.state} continuesAt={task.continuesAt} />
            <span className="min-w-0 flex-1 truncate">{task.title}</span>
            <span className={cn("shrink-0 text-xs text-muted-foreground", TONE[task.state])}>{stateText(task)}</span>
          </Row>
        </li>
      ))}
    </ul>
  );
}

/** One channel's tasks, or everyone's when `channel` is Everything. */
export function TaskList({ tasks, items, error, channels, channel, selectedId, adding, header, open }: {
  tasks: TaskView[] | null;
  /** Library files, to preview what a task made. */
  items: ItemView[] | null;
  error: string | null;
  channels: ChannelView[];
  channel: ChannelView;
  selectedId?: string;
  /** Start with the cursor in the Add a task box. */
  adding?: boolean;
  /** Height of the title row, which only the panel beside a chat has. */
  header?: string;
  open: (subPath: string) => void;
}) {
  const [tab, setTab] = useState<(typeof TABS)[number]>("All");
  /** Null while the search box is closed. */
  const [query, setQuery] = useState<string | null>(null);
  const words = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const planned = useSchedules();
  const rpc = useRpc<typeof rpcContract>();
  const [failure, setFailure] = useState<string | null>(null);
  // The list follows by itself: the server tells every page about a change.
  const act = (id: string, action: "done" | "cancel" | "retry") => {
    setFailure(null);
    rpc.call("task_action", { id, action }).catch((cause) => setFailure(messageOf(cause)));
  };
  const all = channel.kind === "everything";
  const nameOf = (id: string) => channels.find((c) => c.id === id)?.name;
  const helpersOf = (id: string) => (tasks ?? []).filter((t) => t.parentId === id).reverse();
  const mine = (tasks ?? []).filter((t) => !t.parentId && isClosed(t) && (all || t.channelId === channel.id)).sort((a, b) => b.updatedAt - a.updatedAt);
  const shown = (tab === "Resolved" ? mine : openTasks(tasks ?? [], all ? null : channel.id))
    .filter((t) => words.every((word) => `${t.key} ${t.title} ${t.summary ?? ""} ${all ? nameOf(t.channelId) : ""}`.toLowerCase().includes(word)));
  const later = planned.proactive?.paused
    ? []
    : (planned.schedules ?? []).filter((s) => (all || s.channelId === channel.id) && s.nextRunAt && s.nextRunAt < new Date().setHours(24, 0, 0, 0));
  const sections: [string | null, TaskView[]][] =
    tab === "Resolved" ? [[null, shown]] : [["Waiting for you", shown.filter((t) => t.state !== "working")], ["Working", shown.filter((t) => t.state === "working")]];
  const row = (task: TaskView) => {
    const now = task.state === "working" && !task.continuesAt ? task.steps.find((s) => s.state === "now") : undefined;
    const doing = now && [now.title, now.note].filter(Boolean).join(": ");
    const plan = task.steps.map((s) => `${{ done: "\u2713", now: "\u25b8", next: "\u25cb" }[s.state]} ${s.title}`);
    const note = [all && nameOf(task.channelId), task.error ?? doing ?? task.summary].filter(Boolean).join(" \u00b7 ");
    const made = tab === "All" ? items?.filter((f) => f.taskId === task.id).sort((a, b) => b.updatedAt - a.updatedAt)[0] : undefined;
    return (
      <li key={task.id} className={APPEAR}>
        <RightClick menu={(!isClosed(task) || task.threadId) && <TaskActions task={task} act={act} />}>
          <Row active={task.id === selectedId} onClick={() => open(`task/${task.id}`)}>
            <span className="flex h-5 items-center self-start">
              <StateIcon state={task.state} continuesAt={task.continuesAt} />
            </span>
            <span className="min-w-0 flex-1" title={[task.summary, plan.join("\n")].filter(Boolean).join("\n\n") || undefined}>
              <span className="flex gap-2">
                <span className="line-clamp-2 min-w-0 flex-1">{task.title}</span>
                <time dateTime={new Date(task.updatedAt).toISOString()} className="shrink-0 text-xs leading-5 text-muted-foreground">
                  {ago(task.updatedAt)}
                </time>
              </span>
              <span className="flex gap-2">
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                  <span className={TONE[task.state]}>{stateText(task)}</span>
                  {note && ` \u00b7 ${note}`}
                </span>
                {task.risk && <RiskLabel level={task.risk} />}
              </span>
            </span>
          </Row>
        </RightClick>
        <Helpers tasks={helpersOf(task.id)} selectedId={selectedId} open={open} className="ml-4 border-l border-border-seam pl-2" />
        {made && (
          <div className="mb-2 ml-4 w-52 border-l border-border-seam pl-4 pt-1">
            <Card item={made} onClick={() => open(`item/${made.id}`)} />
          </div>
        )}
      </li>
    );
  };
  return (
    <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col">
      {header && <h2 className={cn("flex shrink-0 items-center px-5 text-sm font-medium", header)}>Tasks</h2>}
      <div className={cn("flex shrink-0 items-center gap-1 px-3", !header && "pt-3")}>
        <Tabs label="Tasks" tabs={TABS} value={tab} onChange={setTab} />
        <span className="flex-1" />
        {tab !== "Scheduled" && <IconButton icon="Search" label="Search tasks" aria-pressed={query !== null} onClick={() => setQuery(query === null ? "" : null)} />}
      </div>
      {query !== null && tab !== "Scheduled" && (
        <div className="px-3 pt-2">
          <Input
            type="search"
            aria-label="Search these tasks"
            placeholder="Search these tasks"
            autoFocus
            className={cn("h-9 rounded-full bg-card px-4", TOUCH)}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery(null)}
          />
        </div>
      )}
      {!channel.archived && tab === "All" && <AddTask channel={channel} focus={adding} />}
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {tab === "Scheduled" ? (
          <ScheduleList channels={channels} channel={channel} state={planned} />
        ) : (
          <>
            {(error ?? failure) && <Problem>{error ?? failure}</Problem>}
            {!tasks && !error && <ListLoadingPlaceholder label="Loading tasks" />}
            {tasks && !error && shown.length === 0 && words.length > 0 && <p role="status" className="py-12 text-center text-sm text-muted-foreground">No task matches.</p>}
            {tasks && !error && shown.length === 0 && !words.length && !(tab === "All" && later.length) && (
              <div className="mx-auto flex max-w-64 flex-col items-center gap-1 py-12 text-center text-sm">
                <ChannelIcon channel={{ icon: tab === "Resolved" ? "CircleCheck" : "ListTodo", color: channel.color }} className="mb-3 size-14" />
                <p className="font-medium">{EMPTY[tab][0]}</p>
                <p className="text-muted-foreground">{EMPTY[tab][1]}</p>
              </div>
            )}
            {sections.filter(([, found]) => found.length).map(([name, found]) =>
              name ? (
                <details key={name} open className="group/section pb-2">
                  <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
                    {`${name} \u00b7 ${found.length}`}
                    <Icon name="ChevronDown" aria-hidden="true" className="size-3.5 -rotate-90 group-open/section:rotate-0 motion-safe:transition-transform" />
                  </summary>
                  <ul className="space-y-1">{found.map(row)}</ul>
                </details>
              ) : (
                <ul key="all" className="space-y-1">{found.map(row)}</ul>
              ),
            )}
            {tab === "All" && !words.length && later.length > 0 && (
              <div className="pt-4">
                <SectionLabel>Later today</SectionLabel>
                <ul>
                  {later.map((s) => (
                    <li key={s.id} className="flex gap-2 px-2 py-1.5 text-sm">
                      <Icon name="Calendar" aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{s.title}</span>
                      <time dateTime={new Date(s.nextRunAt!).toISOString()} className="shrink-0 text-xs leading-5 text-muted-foreground">
                        {timeOf(s.nextRunAt!)}
                      </time>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function AddTask({ channel, focus }: { channel: ChannelView; focus?: boolean }) {
  const rpc = useRpc<typeof rpcContract>();
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<{ sent: boolean; text: string } | null>(null);
  const add = async () => {
    setPending(true);
    setNote(null);
    try {
      await rpc.call("add_task", { channelId: channel.id, text });
      setText("");
      setNote({ sent: true, text: `Sent to ${channel.name}. It shows up here once the agent starts it.` });
    } catch (cause) {
      setNote({ sent: false, text: messageOf(cause) });
    } finally {
      setPending(false);
    }
  };
  return (
    <form
      className="shrink-0 space-y-2 p-3 pb-0"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim() && !pending) void add();
      }}
    >
      {note && (note.sent ? <p role="status" className="px-2 text-xs text-muted-foreground">{note.text}</p> : <Problem>{note.text}</Problem>)}
      <div className="relative">
        <Input
          aria-label="Add a task"
          data-channels-add-task=""
          autoFocus={focus}
          placeholder={`Add a task and ${channel.providerId === "pi" ? "Pi" : "Claude"} starts on it`}
          className={cn("h-11 rounded-full bg-card pl-4 pr-12", TOUCH)}
          value={text}
          maxLength={20000}
          onChange={(e) => setText(e.target.value)}
        />
        {text.trim() && (
          <Button type="submit" size="icon" aria-label="Send" disabled={pending} className="absolute right-1 top-1 size-9 rounded-full">
            <Icon name="Plus" />
          </Button>
        )}
      </div>
    </form>
  );
}

/** A task's plan: what is done folded away, then what happens now and what comes next. */
function Steps({ task }: { task: TaskView }) {
  const coarse = usePointerCoarse();
  const { steps } = task;
  if (!steps.length) return null;
  const done = steps.filter((s) => s.state === "done");
  const now = steps.find((s) => s.state === "now");
  const item = (step: Step, i: number) => (
    <li key={i} className="flex gap-2.5" aria-current={step.state === "now" ? "step" : undefined}>
      <span className="flex h-5 shrink-0 items-center">
        {step.state === "done" ? (
          <Icon name="CircleCheck" aria-hidden="true" className="size-4 text-muted-foreground" />
        ) : step.state === "now" ? (
          <StateIcon state={task.state === "done" ? "canceled" : task.state} continuesAt={task.continuesAt} />
        ) : (
          <span aria-hidden="true" className="size-4 rounded-full border-2 border-dotted border-muted-foreground" />
        )}
      </span>
      <span className="min-w-0">
        <span className={step.state === "now" ? "font-medium" : "text-muted-foreground"}>{step.title}</span>
        {step.note && step.state !== "next" && <span className="block text-xs text-muted-foreground">{step.note}</span>}
        <span className="sr-only">{{ done: "Done", now: "Now", next: "Next" }[step.state]}</span>
      </span>
    </li>
  );
  return (
    // A phone has little room above the chat, so it starts closed there.
    <details open={!coarse} className="group/steps mx-3 mb-2 shrink-0 rounded-xl border border-border bg-card text-sm @3xl:mx-4">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2 text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1 truncate">
          <span>{done.length} of {steps.length} steps done</span>
          {now && <span className="group-open/steps:hidden">{` \u00b7 ${now.title}`}</span>}
        </span>
        <Icon name="ChevronDown" className="size-4 shrink-0 group-open/steps:rotate-180 motion-safe:transition-transform" />
      </summary>
      <div className="max-h-56 space-y-2.5 overflow-y-auto px-3 pb-3">
        {done.length > 0 && done.length < steps.length ? (
          <details className="group/earlier">
            <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
              <Icon name="ChevronDown" aria-hidden="true" className="size-4 -rotate-90 group-open/earlier:rotate-0" />
              {done.length} earlier {done.length === 1 ? "step" : "steps"}
            </summary>
            <ol className="space-y-2.5 pt-2.5">{done.map(item)}</ol>
          </details>
        ) : (
          done.length > 0 && <ol className="space-y-2.5">{done.map(item)}</ol>
        )}
        {done.length < steps.length && <ol className="space-y-2.5">{steps.filter((s) => s.state !== "done").map(item)}</ol>}
      </div>
    </details>
  );
}

/** What the agent is doing, chose and touched. Draws nothing until there is something to show. */
function Details({ task }: { task: TaskView }) {
  const rpc = useRpc<typeof rpcContract>();
  const [details, setDetails] = useState<TaskDetails | null>(null);
  const load = useCallback(() => void rpc.call("task_details", { id: task.id }).then(setDetails, () => {}), [rpc, task.id]);
  const working = task.state === "working" && !task.continuesAt;
  useEffect(load, [load, task.state, task.updatedAt]);
  // The steps of a running turn send no signal.
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [load, working]);
  if (!details) return null;
  const { decisions, files } = details;
  const now = working ? details.now : null;
  if (!now && !decisions.length && !files.length) return null;
  const count = (n: number, one: string) => n > 0 && `${n} ${one}${n === 1 ? "" : "s"}`;
  return (
    <details className="group/details mx-3 shrink-0 rounded-xl border border-border bg-card text-sm @3xl:mx-4">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {now ?? [count(decisions.length, "decision"), count(files.length, "file")].filter(Boolean).join(", ")}
        </span>
        <Icon name="ChevronDown" className="size-4 shrink-0 text-muted-foreground group-open/details:rotate-180 motion-safe:transition-transform" />
      </summary>
      <div className="max-h-64 space-y-3 overflow-y-auto px-1 pb-3 pt-1">
        {decisions.length > 0 && (
          <div>
            <SectionLabel>Decisions</SectionLabel>
            <ul className="list-disc space-y-1 pl-6 pr-2">{decisions.map((each) => <li key={each}>{each}</li>)}</ul>
          </div>
        )}
        {files.length > 0 && (
          <div>
            <SectionLabel>Files</SectionLabel>
            <ul className="space-y-1 px-2">
              {files.map(({ path, changed }) => (
                <li key={path} className="flex gap-2">
                  <span className="min-w-0 flex-1 break-all font-mono text-xs leading-5">{path}</span>
                  <span className="shrink-0 text-xs leading-5 text-muted-foreground">{changed ? "Changed" : "Read"}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
}

/** `beside` means its changes are already shown next to the chat on a wide screen. `scope` is the channel whose open tasks the arrows go through, or null for all. */
export function TaskPage({ task, tasks, scope, open, onBack, extra, beside, refetch }: { task: TaskView; tasks: TaskView[]; scope: string | null; open: (subPath: string) => void; onBack: () => void; extra: ReactNode; beside: boolean; refetch: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [part, setPart] = useState<"Chat" | "Changes">("Chat");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The task whose hand-over is being asked about. The arrows keep this page, so it names one. */
  const [asking, setAsking] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>) => {
    setPending(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setPending(false);
      refetch();
    }
  };
  const act = (action: "done" | "cancel" | "retry") => run(() => rpc.call("task_action", { id: task.id, action }));
  const handOver = () => {
    setAsking(null);
    void run(() => rpc.call("hand_over", { id: task.id }));
  };
  const helpers = tasks.filter((t) => t.parentId === task.id).reverse();
  const queue = openTasks(tasks, scope);
  const at = queue.findIndex((t) => t.id === task.id);
  const step = (by: number) => queue[at + by] && open(`task/${queue[at + by]!.id}`);
  const settled = !["working", "needs-input"].includes(task.state);
  const failed = task.state === "failed" || !!task.error;
  const problem = error ?? task.error;
  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-1 px-2 @3xl:px-4">
        <IconButton icon="ChevronLeft" label="Back" onClick={onBack} />
        <span className="flex-1" />
        {at >= 0 && queue.length > 1 && (
          <>
            <span className="text-xs tabular-nums text-muted-foreground" aria-label={`Task ${at + 1} of ${queue.length}`}>{at + 1}/{queue.length}</span>
            <IconButton icon="ChevronUp" label="Previous task" disabled={at === 0} onClick={() => step(-1)} />
            <IconButton icon="ChevronDown" label="Next task" disabled={at === queue.length - 1} onClick={() => step(1)} />
          </>
        )}
        {!isClosed(task) && settled && task.threadId && (
          <Button
            size="sm"
            aria-label="Mark done"
            className={cn("rounded-full max-md:pointer-coarse:w-11", TOUCH)}
            variant={task.state === "review" ? "default" : "outline"}
            disabled={pending} onClick={() => void act("done")}>
            <Icon name="Check" />
            <span className="max-md:pointer-coarse:hidden">Mark done</span>
          </Button>
        )}
        {(!isClosed(task) || task.threadId) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Task actions" disabled={pending} className="size-7 shrink-0 text-muted-foreground max-md:pointer-coarse:size-11">
                <Icon name="MoreHorizontal" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <TaskActions task={task} act={(_, action) => void act(action)} handOver={() => setAsking(task.id)} />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {task.code && <IconButton icon="Maximize2" label="Open changes on their own page" onClick={() => open(`review/${task.id}`)} />}
        {extra}
      </header>
      <div className="mx-3 mb-2 shrink-0 space-y-1.5 rounded-2xl border border-[color-mix(in_oklab,var(--channel)_22%,transparent)] bg-[color-mix(in_oklab,var(--channel)_12%,var(--card))] px-4 py-3 @3xl:mx-4">
        <h2 className="line-clamp-2 text-base font-medium">{task.title}</h2>
        {task.summary && <p className="line-clamp-2 whitespace-pre-line text-sm text-muted-foreground @3xl:line-clamp-4" title={task.summary}>{task.summary}</p>}
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className={cn("shrink-0", TONE[task.state])}>{stateText(task)}</span>
          {task.risk && <RiskLabel level={task.risk} />}
          <span className="truncate">{[`Updated ${ago(task.updatedAt).replace(/\d.$/, "$& ago")}`, task.key].filter(Boolean).join(" \u00b7 ")}</span>
        </p>
        {task.earlier.map((chat) => (
          <button
            key={chat.threadId}
            type="button"
            className="block cursor-pointer rounded text-xs text-muted-foreground underline underline-offset-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:min-h-11"
            onClick={() => open(`chat/${chat.threadId}`)}
          >
            Earlier chat with {chat.agent}
          </button>
        ))}
      </div>
      {asking === task.id && task.handOver && (
        <Bar>
          <div role="alert" className="min-w-0 flex-1">
            Hand this task to {task.handOver.to}? It starts a new chat in the same folder and is told where things stand.
            {task.handOver.fullAccess && ` ${task.handOver.to} cannot ask before it acts, so it runs with full access.`}
          </div>
          <Button size="sm" className={TOUCH} disabled={pending} onClick={handOver}>
            Hand over
          </Button>
          <Button size="sm" variant="outline" className={TOUCH} onClick={() => setAsking(null)}>
            Cancel
          </Button>
        </Bar>
      )}
      {(problem || (failed && !isClosed(task))) && (
        <Bar>
          <div className="min-w-0 flex-1">{problem ? <Problem>{problem}</Problem> : "This task stopped with an error."}</div>
          {failed && !isClosed(task) && (
            <Button size="sm" className={TOUCH} disabled={pending} onClick={() => void act("retry")}>
              Try again
            </Button>
          )}
        </Bar>
      )}
      {task.code && (
        <div className={cn("shrink-0 px-3 pb-2", beside && "@4xl:hidden")}>
          <Tabs label="Chat and changes" tabs={["Chat", "Changes"]} value={part} onChange={setPart} />
        </div>
      )}
      {part === "Chat" && helpers.length > 0 && (
        <details open={helpers.some((h) => !isClosed(h))} className="group/helpers mx-3 mb-2 shrink-0 rounded-xl border border-border bg-card text-sm @3xl:mx-4">
          <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2 text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
            <span className="min-w-0 flex-1 truncate">
              {helpers.filter((h) => h.state === "done").length} of {helpers.length} helpers done
            </span>
            <Icon name="ChevronDown" className="size-4 shrink-0 group-open/helpers:rotate-180 motion-safe:transition-transform" />
          </summary>
          <Helpers tasks={helpers} open={open} className="max-h-48 overflow-y-auto px-1 pb-1" />
        </details>
      )}
      {part === "Chat" && <Steps task={task} />}
      {part === "Chat" && <Details task={task} />}
      {part === "Changes" && task.code ? (
        <div className={cn("flex min-h-0 flex-1 flex-col", beside && "@4xl:hidden")}><Changes id={task.id} task={task} /></div>
      ) : null}
      {task.threadId ? (
        // Kept while the changes show, so the chat does not lose its place.
        <div className={cn("flex min-h-0 flex-1 flex-col", part === "Changes" && task.code && (beside ? "hidden @4xl:flex" : "hidden"))}>
          <ChatView threadId={task.threadId} />
        </div>
      ) : (
        <p className="m-auto max-w-sm p-4 text-center text-sm text-muted-foreground">
          {task.summary ?? "This task has no chat."}
        </p>
      )}
    </>
  );
}
