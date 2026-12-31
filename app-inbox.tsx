import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { ListLoadingPlaceholder } from "@/components/ui/list-loading-placeholder";
import { cn } from "@/lib/utils";
import { ago, StateIcon, STATES } from "./app-tasks";
import type { AutoReviews, ChannelView, LinkedReview, RiskView, rpcContract, TaskView } from "./contract";
import { shared } from "./lib/shared";
import { plural } from "./review/protocol";
import { APPEAR, ChannelIcon, messageOf, Problem, Row, SectionLabel } from "./ui";

export const STATUS: Record<ChannelView["status"], string> = {
  none: "No chat yet",
  idle: "",
  working: "Working",
  "needs-input": "Needs input",
  failed: "Failed",
  unread: "New reply",
  switching: "Starting a new chat",
};
export const isBlocked = (c: ChannelView) => !c.archived && (c.status === "needs-input" || c.status === "failed");

/** Loads something and keeps it fresh. */
function useFresh<T>(key: string, call: () => Promise<T>, subPath = "") {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(call);
  latest.current = call;
  const refetch = useCallback(
    () => void shared(key, async () => latest.current()).then((next) => (setData(next), setError(null)), (cause) => setError(messageOf(cause))),
    [key],
  );
  const connection = useRealtimeConnectionState();
  useEffect(refetch, [refetch, connection, subPath]);
  useRealtime("changed", refetch);
  return { data, error };
}

export function useLinked(subPath: string) {
  const rpc = useRpc<typeof rpcContract>();
  const { data, error } = useFresh("linked_reviews", () => rpc.call("linked_reviews", null), subPath);
  return { reviews: data?.reviews ?? null, error };
}

type Entry = { key: string; to: string; icon: ReactNode; title: string; note: string; at: number | null; risk?: RiskView | null };
const DOT = " \u00b7 ";
const small = "size-4 shrink-0 text-muted-foreground";
/** Newest first. A chat without a time is a question that is open now, so it leads. */
const newest = (list: Entry[]) => list.sort((a, b) => (b.at ?? Number.MAX_SAFE_INTEGER) - (a.at ?? Number.MAX_SAFE_INTEGER));

/** What waits for the user, from what is already loaded. The sidebar and the badge count the first two groups. */
export function inboxOf({ waiting, channels, reviews, auto }: {
  /** As `useTasks` gives them. */
  waiting: TaskView[];
  channels: ChannelView[];
  reviews: LinkedReview[] | null;
  auto?: AutoReviews | null;
}) {
  const nameOf = (id: string) => channels.find((c) => c.id === id)?.name;
  const task = (t: TaskView): Entry => ({
    key: t.id, to: `task/${t.id}`, icon: <StateIcon state={t.state} />, title: t.title,
    note: [STATES[t.state], nameOf(t.channelId), t.error ?? t.summary].filter(Boolean).join(DOT), at: t.updatedAt, risk: t.risk,
  });
  const chat = (c: ChannelView): Entry => ({
    key: c.id, to: c.id, icon: <ChannelIcon channel={c} className="size-4" />, title: c.name,
    note: [STATUS[c.status], c.error].filter(Boolean).join(DOT), at: c.at ?? null,
  });
  const review = (r: LinkedReview): Entry => ({
    key: r.id, to: `review/${r.id}`, title: r.title,
    icon: <Icon name={r.state === "error" ? "AlertCircle" : "GitPullRequest"} aria-hidden="true" className={cn(small, r.state === "error" && "text-destructive-text")} />,
    note: [r.state === "error" ? "Review failed" : r.open ? `Reviewed, ${plural(r.open, "finding")}` : "Reviewed, clear", `${r.repo}${r.ref}`].join(DOT),
    at: r.updatedAt, risk: r.risk,
  });
  const skipped = auto?.skipped.length ?? 0;
  const line = (key: string, title: string, note: string): Entry => ({ key, to: "reviews", icon: <Icon name="Info" aria-hidden="true" className={small} />, title, note, at: null });
  return {
    needs: newest([
      ...waiting.filter((t) => t.state !== "review").map(task),
      ...channels.filter(isBlocked).map(chat),
      ...(reviews ?? []).filter((r) => r.state === "error" && r.unseen).map(review),
    ]),
    ready: newest([...waiting.filter((t) => t.state === "review").map(task), ...(reviews ?? []).filter((r) => r.fresh).map(review)]),
    info: [
      ...newest(channels.filter((c) => !c.archived && c.status === "unread").map(chat)),
      ...(skipped ? [line("skipped", `Automatic reviews left ${plural(skipped, "request")} alone`, "See why under Reviews")] : []),
      ...(auto?.repos ?? []).filter((r) => r.error).map((r) => line(r.repo, `Could not check ${r.repo}`, r.error!)),
    ],
  };
}
/** The one number for the sidebar and bb's own badge. */
export const waitingFor = ({ needs, ready }: ReturnType<typeof inboxOf>) => needs.length + ready.length;

const RISK: Record<RiskView["level"], string> = { low: "text-success-foreground", medium: "text-warning-text", high: "text-destructive-text", critical: "text-destructive-text" };

function InboxRow({ entry, open }: { entry: Entry; open: (subPath: string) => void }) {
  const { icon, title, note, at, risk } = entry;
  return (
    <Row onClick={() => open(entry.to)}>
      <span className="flex h-5 items-center self-start">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="flex gap-2">
          <span className="line-clamp-2 min-w-0 flex-1 font-medium">{title}</span>
          {at !== null && <time dateTime={new Date(at).toISOString()} className="shrink-0 text-xs leading-5 text-muted-foreground">{ago(at)}</time>}
        </span>
        <span className="block truncate text-xs text-muted-foreground">{note}</span>
        {risk && (
          <span className="mt-1 flex flex-wrap items-baseline gap-x-2 text-xs">
            <span className={cn("shrink-0 rounded-full bg-foreground/7 px-1.5 font-semibold", RISK[risk.level])}>{risk.level[0]!.toUpperCase() + risk.level.slice(1)} risk</span>
            {risk.reasons.map((why) => <span key={why} className="w-full break-words text-muted-foreground">{why.replaceAll("`", "")}</span>)}
          </span>
        )}
      </span>
    </Row>
  );
}

const GROUPS = [["needs", "Needs you"], ["ready", "Ready to look at"], ["info", "For your information"]] as const;

export function InboxPage({ channels, tasks, open }: {
  channels: ChannelView[];
  /** What `useTasks` gave the page. */
  tasks: { tasks: TaskView[] | null; waiting: TaskView[]; error: string | null };
  open: (subPath: string) => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const linked = useLinked("inbox");
  const auto = useFresh("auto_reviews", () => rpc.call("auto_reviews", null));
  const record = useFresh("track_record", () => rpc.call("track_record", null));
  const problem = tasks.error ?? linked.error ?? auto.error ?? record.error;
  const groups = inboxOf({ waiting: tasks.waiting, channels, reviews: linked.reviews, auto: auto.data });
  const loading = (!tasks.tasks && !tasks.error) || (!linked.reviews && !linked.error);
  const { approve = 0, changes = 0 } = record.data ?? {};
  return (
    <div className="mx-auto min-h-0 w-full max-w-3xl flex-1 space-y-4 overflow-y-auto p-3">
      {problem && <Problem>{problem}</Problem>}
      {loading ? (
        <ListLoadingPlaceholder label="Loading inbox" />
      ) : GROUPS.every(([key]) => !groups[key].length) ? (
        !problem && (
          <div className="mx-auto flex max-w-72 flex-col items-center gap-1 py-12 text-center text-sm">
            <ChannelIcon channel={{ icon: "BellDot", color: "var(--channel)" }} className="mb-3 size-14" />
            <p className="font-medium">Nothing waits for you</p>
            <p className="text-muted-foreground">Questions, finished tasks and reviews appear here.</p>
          </div>
        )
      ) : (
        GROUPS.map(([key, label]) => groups[key].length > 0 && (
          <section key={key} aria-label={label}>
            <SectionLabel>{label} ({groups[key].length})</SectionLabel>
            <ul className="space-y-1">
              {groups[key].map((entry) => (
                <li key={entry.key} className={APPEAR}>
                  <InboxRow entry={entry} open={open} />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      {approve + changes > 0 && (
        <p className="px-2 text-xs text-muted-foreground">
          Hearth would have approved {plural(approve + changes, "change")}. You asked for changes in {changes} of them.
        </p>
      )}
    </div>
  );
}
