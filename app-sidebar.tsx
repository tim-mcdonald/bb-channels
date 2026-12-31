import { useCallback, useEffect, useState, type DragEvent, type ReactNode } from "react";
import { useBbNavigate, useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { ListLoadingPlaceholder } from "@/components/ui/list-loading-placeholder";
import { cn } from "@/lib/utils";
import { usePointerCoarse } from "@/components/ui/hooks/use-pointer-coarse";
import { continuesText, isClosed, StateIcon, stateText, useTasks } from "./app-tasks";
import { PERSONAL_PROJECT, type ChannelView, type rpcContract } from "./contract";
import { shared } from "./lib/shared";
import { APPEAR, ChannelIcon, Count, IconButton, messageOf, NameForm, Problem, RightClick, Row, Spinner } from "./ui";

export const PANEL = "channels";
export const NEW = "new";

const STATUS: Record<ChannelView["status"], string> = {
  none: "No chat yet",
  idle: "",
  working: "Working",
  "needs-input": "Needs input",
  failed: "Failed",
  unread: "New reply",
  switching: "Starting a new chat",
};
export const isBlocked = (c: ChannelView) => !c.archived && (c.status === "needs-input" || c.status === "failed");

/** Reviews that finished, or failed, since the user last looked at them. */
export function useNewReviews() {
  const rpc = useRpc<typeof rpcContract>();
  const [count, setCount] = useState(0);
  // The Reviews page says so when they cannot be read.
  const load = useCallback(() => void shared("linked_reviews", () => rpc.call("linked_reviews", null)).then(({ reviews }) => setCount(reviews.filter((r) => r.unseen).length), () => {}), [rpc]);
  const connection = useRealtimeConnectionState();
  useEffect(load, [load, connection]);
  useRealtime("changed", load);
  return count;
}

export function useChannels(subPath: string) {
  const rpc = useRpc<typeof rpcContract>();
  const [channels, setChannels] = useState<ChannelView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refetch = useCallback(async () => {
    try {
      setChannels((await rpc.call("list", null)).channels);
      setError(null);
    } catch (cause) {
      setError(messageOf(cause));
    }
  }, [rpc]);
  const connection = useRealtimeConnectionState();
  // Signals are not replayed, so refetch after a reconnect. Opening a chat also marks it read.
  useEffect(() => void refetch(), [refetch, connection, subPath]);
  useRealtime("changed", refetch);
  return { channels, error, refetch };
}

function Status({ channel, selected }: { channel: ChannelView; selected: boolean }) {
  const { status } = channel;
  if (channel.continuesAt) return <span className="shrink-0 text-xs text-muted-foreground">{continuesText(channel.continuesAt)}</span>;
  if (status === "working" || status === "switching") return <Spinner label={STATUS[status]} />;
  if (isBlocked(channel)) return <span className="shrink-0 text-xs text-destructive-text">{STATUS[status]}</span>;
  // Opening a chat marks it read a moment later.
  if (status !== "unread" || selected) return null;
  return (
    <span className="size-2 shrink-0 rounded-full bg-timeline-accent">
      <span className="sr-only">{STATUS.unread}</span>
    </span>
  );
}

/** A channel that works in a project of its own. One in a group is listed there instead. */
const isProject = (c: ChannelView) => !c.group && c.projectId !== PERSONAL_PROJECT;

/** Channels in the order they are listed: Everything and loose ones, groups, then projects. */
export const inOrder = (channels: ChannelView[]) => {
  const live = channels.filter((c) => !c.archived);
  return [...live.filter((c) => !c.group && !isProject(c)), ...groupsOf(live).flatMap((group) => live.filter((c) => c.group === group)), ...live.filter(isProject)];
};
/** Coding tasks shown before "Show all". */
const SESSIONS = 5;

const COLLAPSED = "channels:collapsed";
export const groupsOf = (channels: ChannelView[]) => [...new Set(channels.filter((c) => !c.archived).flatMap((c) => c.group ?? []))];

/** What can be done with a channel, for its name's menu and a right click. */
export function ChannelActions({ channel, groups, open, onError, refetch }: {
  channel: ChannelView;
  groups: string[];
  open: (subPath: string) => void;
  onError: (error: string | null) => void;
  refetch: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const run = (work: Promise<unknown>) => {
    onError(null);
    work.then(refetch, (cause) => onError(messageOf(cause)));
  };
  const { id, archived } = channel;
  return (
    <>
      <DropdownMenuItem onSelect={() => open(`${id}/settings`)}>Settings</DropdownMenuItem>
      {channel.kind === "channel" && (
        <>
          {!archived && (
            <>
              <DropdownMenuItem onSelect={() => run(rpc.call("move", { id, by: -1 }))}>Move up</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => run(rpc.call("move", { id, by: 1 }))}>Move down</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Move to group</DropdownMenuLabel>
              {groups.filter((g) => g !== channel.group).map((group) => (
                <DropdownMenuItem key={group} onSelect={() => run(rpc.call("set_group", { id, group }))}>
                  {group}
                </DropdownMenuItem>
              ))}
              {channel.group && (
                <DropdownMenuItem onSelect={() => run(rpc.call("set_group", { id, group: null }))}>No group</DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => open(`${id}/group`)}>New group</DropdownMenuItem>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => run(rpc.call("archive", { id, archived: !archived }))}>
            {archived ? "Restore channel" : "Archive channel"}
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => open(`${id}/delete`)}>Delete channel</DropdownMenuItem>
        </>
      )}
    </>
  );
}

type Place = { group: string | null; before: string | null };

function GroupHeader({ name, open, badge, onToggle, onAdd, refetch }: {
  name: string;
  open: boolean;
  /** What a closed group is hiding. */
  badge: ReactNode;
  onToggle: () => void;
  onAdd: () => void;
  refetch: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [renaming, setRenaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (work: Promise<unknown>) => {
    setError(null);
    work.then(refetch, (cause) => setError(messageOf(cause)));
  };
  if (renaming)
    return (
      <NameForm
        label="Group name"
        initial={name}
        onDone={(next) => {
          setRenaming(false);
          if (next && next !== name) run(rpc.call("rename_group", { group: name, name: next }));
        }}
      />
    );
  const actions = (
    <>
      <DropdownMenuItem onSelect={() => setRenaming(true)}>Rename group</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => run(rpc.call("move_group", { group: name, by: -1 }))}>Move up</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => run(rpc.call("move_group", { group: name, by: 1 }))}>Move down</DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => run(rpc.call("rename_group", { group: name, name: null }))}>Ungroup channels</DropdownMenuItem>
    </>
  );
  const quiet = "pointer-fine:opacity-0 group-hover/head:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100";
  return (
    <>
      <RightClick menu={actions} className="group/head flex items-center rounded-lg pr-1 hover:bg-state-hover">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-left text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:min-h-11"
        >
          <span className="truncate font-semibold">{name}</span>
          <Icon name="ChevronDown" className={cn("size-3.5 shrink-0 motion-safe:transition-transform", !open && "-rotate-90")} />
          <span className="flex-1" />
          {!open && badge}
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={`${name} actions`} className={cn("size-7 shrink-0 text-muted-foreground max-md:pointer-coarse:size-11", quiet)}>
              <Icon name="MoreHorizontal" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">{actions}</DropdownMenuContent>
        </DropdownMenu>
        <IconButton icon="Plus" label={`New channel in ${name}`} className={quiet} onClick={onAdd} />
      </RightClick>
      {error && <Problem>{error}</Problem>}
    </>
  );
}

const Heading = ({ children, action }: { children: ReactNode; action?: ReactNode }) => (
  <div className="flex min-h-7 items-center pr-1">
    <h3 className="min-w-0 flex-1 truncate px-2 text-xs font-semibold text-muted-foreground">{children}</h3>
    {action}
  </div>
);

/** Takes the place of bb's thread list while the Hearth page is open. On phones bb shows it as a drawer. */
export function ChannelsSidebar({ subPath }: { subPath: string }) {
  const navigate = useBbNavigate();
  const { channels, error, refetch } = useChannels(subPath);
  const [collapsed, setCollapsed] = useState<string[]>(() => JSON.parse(localStorage.getItem(COLLAPSED) ?? "[]"));
  const { tasks, waiting } = useTasks(subPath);
  const [allSessions, setAllSessions] = useState(false);
  const rpc = useRpc<typeof rpcContract>();
  const newReviews = useNewReviews();
  const coarse = usePointerCoarse();
  const [dragged, setDragged] = useState<string | null>(null);
  const [target, setTarget] = useState<Place | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [id = "", view] = subPath.split("/");
  const open = (next: string) => navigate.toPluginPanel(PANEL, { subPath: next });
  if (!channels) return error ? <Problem>{error}</Problem> : <ListLoadingPlaceholder label="Loading channels" />;

  const known = channels.some((c) => c.id === id);
  const selectedId = known || [NEW, "import", "chat", "tasks", "task", "reviews", "review", "library", "item", "search"].includes(id) ? id : "everything";
  const count = (tasks: typeof waiting) => (
    <Count value={tasks.length} label={(n) => `${n} ${n === 1 ? "task" : "tasks"} waiting for you`} />
  );
  const row = (channel: ChannelView) => {
    const main = channel.kind === "everything";
    const about = main ? "Your main channel" : (channel.summary ?? channel.purpose);
    const selected = channel.id === selectedId;
    return (
      <RightClick menu={<ChannelActions channel={channel} groups={groupsOf(channels)} open={open} onError={setActionError} refetch={refetch} />}>
        <Row active={selected} onClick={() => open(channel.id)}>
          <ChannelIcon channel={channel} />
          <span className="min-w-0 flex-1" title={about}>
            <span className={cn("block truncate font-medium", !selected && !main && channel.status !== "unread" && "md:text-muted-foreground")}>
              {channel.name}
            </span>
            {about && <span className="block truncate text-xs text-muted-foreground md:hidden">{about}</span>}
          </span>
          <Status channel={channel} selected={selected} />
          {!main && count(waiting.filter((t) => t.channelId === channel.id))}
        </Row>
      </RightClick>
    );
  };
  const live = channels.filter((c) => c.kind === "channel" && !c.archived);
  const archived = channels.filter((c) => c.archived);
  /** Lets a dragged channel be dropped on an element. Touch screens use the channel's menu instead. */
  const drop = (find: (event: DragEvent) => Place) => ({
    onDragOver(event: DragEvent) {
      if (!dragged) return;
      event.preventDefault();
      const next = find(event);
      if (next.group !== target?.group || next.before !== target.before) setTarget(next);
    },
    onDrop(event: DragEvent) {
      event.preventDefault();
      const to = find(event);
      if (dragged && to.before !== dragged)
        rpc.call("place", { id: dragged, ...to }).then(refetch, (cause) => setActionError(messageOf(cause)));
      stop();
    },
  });
  const stop = () => {
    setDragged(null);
    setTarget(null);
  };
  const lands = (group: string | null, before: string | null) => dragged && target?.group === group && target.before === before;
  /** Loose channels and projects share one order, so only the list the dragged one belongs to shows the line. */
  const fits = (c: ChannelView) => !!c.group || isProject(c) === live.some((d) => d.id === dragged && d.projectId !== PERSONAL_PROJECT);
  const LINE = "absolute inset-x-0 h-0.5 rounded-full bg-primary";
  const branch = (items: ChannelView[]) =>
    items.map((c, i) => (
      <li
        key={c.id}
        className={cn("relative", APPEAR, dragged === c.id && "opacity-40")}
        draggable={!coarse}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", c.name);
          setActionError(null);
          setDragged(c.id);
        }}
        onDragEnd={stop}
        {...drop((event) => {
          const box = event.currentTarget.getBoundingClientRect();
          return { group: c.group, before: event.clientY < box.top + box.height / 2 ? c.id : (items[i + 1]?.id ?? null) };
        })}
      >
        {lands(c.group, c.id) && fits(c) && <span aria-hidden="true" className={cn(LINE, "-top-0.75")} />}
        {row(c)}
        {i === items.length - 1 && lands(c.group, null) && fits(c) && <span aria-hidden="true" className={cn(LINE, "-bottom-0.75")} />}
      </li>
    ));
  const loose = live.filter((c) => !c.group);
  const projects = loose.filter(isProject);
  const plain = loose.filter((c) => !isProject(c));
  const sessions = (tasks ?? []).filter((t) => t.code && !t.parentId && !isClosed(t)).sort((a, b) => b.updatedAt - a.updatedAt);
  // The open one stays in view.
  const shownSessions = sessions.filter((t, i) => allSessions || i < SESSIONS || (id === "task" && t.id === view));
  const toggle = (group: string) => {
    const next = collapsed.includes(group) ? collapsed.filter((g) => g !== group) : [...collapsed, group];
    localStorage.setItem(COLLAPSED, JSON.stringify(next));
    setCollapsed(next);
  };
  return (
    <nav aria-label="Channels" className="h-full space-y-1 overflow-y-auto p-2">
      {(error ?? actionError) && <Problem>{error ?? actionError}</Problem>}
      {channels.filter((c) => c.kind === "everything").map((c) => (
        // Dropping here takes a channel out of its group.
        <div key={c.id} {...drop(() => ({ group: null, before: loose[0]?.id ?? null }))}>{row(c)}</div>
      ))}
      <Row active={selectedId === "tasks" || (id === "task" && !sessions.some((t) => t.id === view))} onClick={() => open("tasks")}>
        <Icon name="ListTodo" className="size-6 shrink-0 p-1 text-muted-foreground" />
        <span className="flex-1">Tasks</span>
        {count(waiting)}
      </Row>
      <Row active={selectedId === "reviews" || selectedId === "review"} onClick={() => open("reviews")}>
        <Icon name="GitPullRequest" className="size-6 shrink-0 p-1 text-muted-foreground" />
        <span className="flex-1">Reviews</span>
        <Count value={newReviews} label={(n) => `${n} new ${n === 1 ? "review" : "reviews"}`} />
      </Row>
      <Row active={selectedId === "library" || selectedId === "item"} onClick={() => open("library")}>
        <Icon name="Folder" className="size-6 shrink-0 p-1 text-muted-foreground" />
        <span className="flex-1">Library</span>
      </Row>
      <Row active={selectedId === "search"} onClick={() => open("search")}>
        <Icon name="Search" className="size-6 shrink-0 p-1 text-muted-foreground" />
        <span className="flex-1">Search</span>
      </Row>
      <div className="pt-3">
        <Heading action={<IconButton icon="Plus" label="New channel" onClick={() => open(NEW)} />}>Channels</Heading>
        <ul className="space-y-1">{branch(plain)}</ul>
        {!live.length && (
          <Row active={selectedId === NEW} onClick={() => open(NEW)}>
            <Icon name="Plus" className="size-6 shrink-0 p-1 text-muted-foreground" />
            <span className="md:text-muted-foreground">Create your first channel</span>
          </Row>
        )}
      </div>
      <ul>
        {groupsOf(live).map((group) => {
          const members = live.filter((c) => c.group === group);
          const shown = !collapsed.includes(group);
          // The open channel stays in view, as its group may have been closed around it.
          const hidden = shown ? [] : members.filter((c) => c.id !== selectedId);
          const news = hidden.find(isBlocked) ?? hidden.find((c) => c.status === "unread");
          return (
            <li key={group} className="pt-3">
              <div className={cn("rounded-lg", lands(group, null) && "ring-1 ring-primary")} {...drop(() => ({ group, before: null }))}>
                <GroupHeader
                  name={group}
                  open={shown}
                  badge={
                    <>
                      {news && <Status channel={news} selected={false} />}
                      {count(waiting.filter((t) => hidden.some((c) => c.id === t.channelId)))}
                    </>
                  }
                  onToggle={() => toggle(group)}
                  onAdd={() => open(`${NEW}/${members[0]!.id}`)}
                  refetch={refetch}
                />
              </div>
              <ul className="space-y-1">{branch(members.filter((c) => !hidden.includes(c)))}</ul>
            </li>
          );
        })}
      </ul>
      {projects.length > 0 && (
        <div className="pt-3">
          <Heading>Projects</Heading>
          <ul className="space-y-1">{branch(projects)}</ul>
        </div>
      )}
      {sessions.length > 0 && (
        <div className="pt-3">
          <Heading>Sessions</Heading>
          <ul className="space-y-1">
            {shownSessions.map((task) => (
              <li key={task.id} className={APPEAR}>
                <Row active={id === "task" && view === task.id} onClick={() => open(`task/${task.id}`)}>
                  <span className="flex size-6 shrink-0 items-center justify-center"><StateIcon state={task.state} continuesAt={task.continuesAt} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{task.title}</span>
                    {(task.state !== "working" || task.continuesAt) && <span className="block truncate text-xs text-muted-foreground">{stateText(task)}</span>}
                  </span>
                </Row>
              </li>
            ))}
          </ul>
          {sessions.length > SESSIONS && (
            <Row onClick={() => setAllSessions(!allSessions)}>
              <span className="pl-8 text-muted-foreground">{allSessions ? "Show fewer" : `Show all ${sessions.length}`}</span>
            </Row>
          )}
        </div>
      )}
      {archived.length > 0 && (
        <details>
          <summary className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-state-hover max-md:pointer-coarse:min-h-11">
            <Icon name="Archive" className="size-6 shrink-0 p-1 text-muted-foreground" />
            Archived ({archived.length})
          </summary>
          <ul className="space-y-1">
            {archived.map((c) => (
              <li key={c.id}>{row(c)}</li>
            ))}
          </ul>
        </details>
      )}
    </nav>
  );
}
