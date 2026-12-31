import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Markdown, UrlLink, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { ListLoadingPlaceholder } from "@/components/ui/list-loading-placeholder";
import { SettingsSection, SettingsWithControl } from "@/components/ui/settings-section";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { ago } from "./app-tasks";
import type { AutoReviews as Auto, ChannelView, LinkedReview, ReviewView, rpcContract } from "./contract";
import { shared } from "./lib/shared";
import { coverageGaps, inlineOk, phaseOf, phaseText, postable, postPreview, prNoun, type Named } from "./review/guide";
import { plural, type Answer, type Finding, type Group, type Hunk, type Review, type ReviewEvent } from "./review/protocol";
import { judge } from "./review/risk";
import { APPEAR, ChannelIcon, IconButton, messageOf, Problem, RightClick, RiskLabel, Row, Rows, SectionLabel, Spinner, Switch, TOUCH } from "./ui";

export const CARD = "rounded-xl border border-border bg-card text-sm";
export const FOLD =
  "flex cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden";
export const PILL = cn("rounded-full", TOUCH);
const LEVEL = {
  bug: { name: "Bug", icon: "Bug", tone: "text-destructive-text" },
  warning: { name: "Warning", icon: "AlertTriangle", tone: "text-warning-text" },
  info: { name: "Note", icon: "Info", tone: "text-muted-foreground" },
} as const;
const EVENT = { found: "found", sent: "sent to the agent", open: "still open", fixed: "fixed", dismissed: "dismissed", reopened: "opened again", moved: "moved" } as const;
const RISK = { low: "text-success-foreground", medium: "text-warning-text", high: "text-destructive-text", critical: "text-destructive-text" } as const;

/** Runs one thing at a time and says how it went. */
export function useAction(after: () => void) {
  const [state, setState] = useState<{ pending: boolean; error: string | null; note: string | null }>({ pending: false, error: null, note: null });
  const run = async (work: Promise<unknown>, done?: string): Promise<boolean> => {
    setState({ pending: true, error: null, note: null });
    try {
      const result = await work;
      setState({ pending: false, error: null, note: done ?? (typeof result === "string" ? result : null) });
      return true;
    } catch (cause) {
      setState({ pending: false, error: messageOf(cause), note: null });
      return false;
    } finally {
      after();
    }
  };
  return { ...state, run };
}
export type Run = ReturnType<typeof useAction>["run"];

export function useReview(id: string) {
  const rpc = useRpc<typeof rpcContract>();
  const [review, setReview] = useState<ReviewView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const since = useRef(0);
  const load = useCallback(
    () =>
      void rpc.call("review", { id, since: since.current }).then(
        (next) => {
          // The review itself comes along only when it changed.
          const same = next.updatedAt === since.current;
          since.current = next.updatedAt;
          setReview((last) => ({ ...next, doc: next.doc ?? (same ? (last?.doc ?? null) : null) }));
        },
        (cause) => setError(messageOf(cause)),
      ),
    [rpc, id],
  );
  useEffect(load, [load]);
  useRealtime("changed", load);
  // New commits, checks and other people's comments send no signal.
  useEffect(() => {
    const refresh = () =>
      document.visibilityState === "visible" &&
      void rpc.call("refresh_review", { id }).then(
        () => (setError(null), load()),
        (cause) => setError(messageOf(cause)),
      );
    refresh();
    const timer = setInterval(refresh, 60_000);
    return () => clearInterval(timer);
  }, [rpc, id, load]);
  return { review, error, load };
}

/** What the parts of a review share. */
export type ReviewContext = {
  id: string;
  doc: Review;
  run: Run;
  /** Which box is open: a question about a finding or a hunk, or a comment on a line. */
  box: string | null;
  setBox: (box: string | null) => void;
  jump: (finding: Finding) => void;
};

/** A small box to write in. Cmd+Enter sends, Escape closes. */
function WriteBox({ label, send, onDone }: { label: string; send: (text: string) => Promise<boolean>; onDone?: () => void }) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const submit = async () => {
    if (!text.trim() || pending) return;
    setPending(true);
    const sent = await send(text.trim());
    setPending(false);
    if (!sent) return;
    setText("");
    onDone?.();
  };
  return (
    <form
      className="space-y-2 whitespace-normal font-sans"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") onDone?.();
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void submit();
      }}
    >
      <Textarea aria-label={label} placeholder={label} autoFocus={!!onDone} rows={2} maxLength={4000} value={text} onChange={(event) => setText(event.target.value)} />
      <div className="flex gap-2">
        <Button type="submit" size="sm" className={PILL} disabled={pending || !text.trim()}>{pending ? "Sending" : "Send"}</Button>
        {onDone && <Button type="button" size="sm" variant="ghost" className={PILL} onClick={onDone}>Cancel</Button>}
      </div>
    </form>
  );
}

function Answers({ answers }: { answers: Answer[] }) {
  return answers.map((a) => (
    <div key={a.id} className="space-y-1 rounded-lg bg-foreground/5 px-3 py-2">
      <p className="break-words font-medium">{a.question}</p>
      {a.error ? <Problem>{a.error}</Problem> : a.answer ? <Markdown content={a.answer} /> : <p className="flex items-center gap-2 text-muted-foreground"><Spinner label="Answering" /> The reviewer is reading</p>}
    </div>
  ));
}

/** Plain text from the reviewer, with what it put in backticks shown as code. */
const words = (text: string): ReactNode =>
  text.split(/`([^`\n]+)`/).map((part, i) => (i % 2 ? <code key={i} className="rounded bg-foreground/8 px-1 font-mono text-[0.92em] [overflow-wrap:anywhere]">{part}</code> : part));

const about = (doc: Review, key: "findingId" | "hunkId", id: string) => (doc.answers ?? []).filter((a) => a[key] === id);

export function AskForm({ context: { id, doc, run } }: { context: ReviewContext }) {
  const rpc = useRpc<typeof rpcContract>();
  return (
    <section>
      <SectionLabel>Questions</SectionLabel>
      <div className={cn(CARD, "space-y-3 p-3")}>
        <Answers answers={(doc.answers ?? []).filter((a) => !a.findingId && !a.hunkId)} />
        <WriteBox label="Ask about this change" send={(question) => run(rpc.call("ask_reviewer", { id, question, finding: null, hunk: null }))} />
      </div>
    </section>
  );
}

function FindingCard({ finding: f, context, inline, check }: { finding: Finding; context: ReviewContext; /** It sits in the diff, at its line. */ inline?: boolean; check?: ReactNode }) {
  const rpc = useRpc<typeof rpcContract>();
  const { id, doc, run, box, setBox, jump } = context;
  const { name, icon, tone } = LEVEL[f.severity];
  const key = `${inline ? "line" : "list"}:${f.id}`;
  const settled = f.status === "fixed" || f.status === "dismissed";
  // The diff shows all of it at its line. Someone else's words are never cut where they can be sent to the agent.
  const short = !inline && !!f.line && !settled && f.source !== "pr";
  const link = "h-7 px-2 text-xs text-muted-foreground";
  return (
    <div className="flex gap-2.5 whitespace-normal font-sans text-sm" data-finding={inline ? f.id : undefined}>
      {check ?? <Icon name={f.status === "fixed" ? "Check" : icon} className={cn("mt-0.5 size-4 shrink-0", f.status === "fixed" ? "text-success-foreground" : tone)} />}
      <div className="min-w-0 flex-1 space-y-1">
        <p className={cn("break-words font-medium", settled && "text-muted-foreground")}>{words(f.title)}</p>
        <p className="break-all text-xs text-muted-foreground">
          <span className={settled ? undefined : tone}>{f.source === "you" ? "Your comment" : f.source === "pr" ? `Comment by ${f.author}` : name}</span>
          {f.by && ` by ${f.by}`}
          {!!f.also?.length && `, also by ${f.also.join(" and ")}`}
          {f.status === "fixing" && ", being fixed"}
          {f.outdated && ", outdated: the code has changed since"}
          {f.posted && ", sent"}
          {!inline && (
            <>
              {" \u00b7 "}
              <button type="button" className="cursor-pointer break-all text-left font-mono underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" onClick={() => jump(f)}>
                {f.file}{f.line ? `:${f.line}` : ""}
              </button>
            </>
          )}
        </p>
        {!settled && f.detail !== f.title && <p className={cn("whitespace-pre-wrap break-words text-muted-foreground", short && "line-clamp-3")}>{words(f.detail)}</p>}
        {!settled && !short && f.suggestion && <p className="whitespace-pre-wrap break-words"><span className="font-medium">Suggested fix:</span> {words(f.suggestion)}</p>}
        {!short && f.note && <p className="break-words text-muted-foreground">{words(f.note)}</p>}
        <Answers answers={about(doc, "findingId", f.id)} />
        {!inline && (f.history?.length ?? 0) > 1 && (
          <details>
            <summary className="cursor-pointer text-xs text-muted-foreground max-md:pointer-coarse:py-3">History</summary>
            <ol className="space-y-1 pt-1 text-xs text-muted-foreground">
              {f.history!.map((e, i) => (
                <li key={i} className="break-words">Round {e.round}: {EVENT[e.what]}{e.note && <>. {words(e.note)}</>}</li>
              ))}
            </ol>
          </details>
        )}
        {box === key ? (
          <WriteBox label="Ask about this finding" send={(question) => run(rpc.call("ask_reviewer", { id, question, finding: f.id, hunk: null }))} onDone={() => setBox(null)} />
        ) : (
          <div className="-ml-2 flex flex-wrap">
            {!settled && <Button size="sm" variant="ghost" className={cn(link, TOUCH)} onClick={() => setBox(key)}>Ask</Button>}
            {f.status !== "fixing" && (
              <Button size="sm" variant="ghost" className={cn(link, TOUCH)} onClick={() => void run(rpc.call("set_finding", { id, finding: f.id, status: settled ? "open" : "dismissed" }))}>
                {settled ? "Reopen" : "Dismiss"}
              </Button>
            )}
            {f.url && <UrlLink href={f.url} className="self-center px-2 text-xs text-muted-foreground underline-offset-2 hover:underline">Open the thread</UrlLink>}
          </div>
        )}
      </div>
    </div>
  );
}

/** Findings by what is left to do. `fixable` adds the ticks that send them to the agent. */
export function Findings({ context, fixable, disabled }: { context: ReviewContext; fixable: boolean; disabled: boolean }) {
  const rpc = useRpc<typeof rpcContract>();
  const { id, doc, run } = context;
  const [picked, setPicked] = useState<string[] | null>(null);
  const open = doc.findings.filter((f) => f.status === "open");
  // Until the user picks, bugs and warnings are ticked. Other people's comments are read first.
  const chosen = (picked ?? open.filter((f) => f.severity !== "info" && f.source !== "pr").map((f) => f.id)).filter((each) => open.some((f) => f.id === each));
  const ready = doc.state === "ready";
  const group = (title: string, items: Finding[], ticks = false) =>
    items.length > 0 && (
      <div className="space-y-3">
        <h4 className="text-xs font-medium text-muted-foreground">{title} ({items.length})</h4>
        <ul className="space-y-4">
          {items.map((f) => (
            <li key={f.id}>
              <FindingCard
                finding={f}
                context={context}
                check={
                  ticks && fixable && ready && !doc.fix ? (
                    <input
                      type="checkbox"
                      aria-label={f.title}
                      className="mt-0.5 size-4 shrink-0 cursor-pointer accent-primary max-md:pointer-coarse:size-5"
                      checked={chosen.includes(f.id)}
                      onChange={(e) => setPicked(e.target.checked ? [...chosen, f.id] : chosen.filter((each) => each !== f.id))}
                    />
                  ) : undefined
                }
              />
            </li>
          ))}
        </ul>
      </div>
    );
  const settled = doc.findings.filter((f) => f.status === "fixed" || f.status === "dismissed");
  return (
    <>
      {group("Needs attention", open.filter((f) => f.severity !== "info"), true)}
      {group("Being fixed", doc.findings.filter((f) => f.status === "fixing"))}
      {group("Notes", open.filter((f) => f.severity === "info"), true)}
      {fixable && ready && !doc.fix && open.length > 0 && (
        <Button size="sm" className={PILL} disabled={disabled || !chosen.length} onClick={() => void run(rpc.call("fix_findings", { id, findings: chosen }), "Sent to the agent. The change is reviewed again when it is done.")}>
          Fix {chosen.length} selected
        </Button>
      )}
      {settled.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground max-md:pointer-coarse:py-3">Dealt with ({settled.length})</summary>
          <div className="space-y-4 pt-3">
            {settled.map((f) => <FindingCard key={f.id} finding={f} context={context} />)}
          </div>
        </details>
      )}
    </>
  );
}

/** The reviewer's verdict: risk, summary, what it did not see, and the check command's own result. */
export function Verdict({ review: { doc, busy, progress } }: { review: ReviewView }) {
  const running = doc ? phaseText(phaseOf(doc), doc.findings) : null;
  const gaps = coverageGaps(doc?.coverage);
  const check = doc?.verification;
  // The same judgment as the label in the lists.
  const risk = doc?.state === "ready" ? judge(doc) : null;
  return (
    <>
      {(running || busy) && (
        <div role="status" className="flex gap-2.5">
          <Spinner label="Working" />
          <div>
            <p className="font-medium">{running?.title ?? "Finishing"}</p>
            <p className="text-muted-foreground">{progress ?? running?.detail}</p>
            {doc?.state === "reviewing" && <p className="text-xs text-muted-foreground">Started: {ago(doc.startedAt)}. A big change can take ten minutes.</p>}
          </div>
        </div>
      )}
      {doc?.state === "error" && <Problem>The review failed. {doc.error}</Problem>}
      {risk && (
        <div>
          <p>
            <span className={cn("font-medium", RISK[risk.level])}>{risk.level[0]!.toUpperCase() + risk.level.slice(1)} risk.</span>{" "}
            {doc?.risk && <span className="text-muted-foreground">{words(doc.risk.explanation)}</span>}
          </p>
          {risk.reasons.length > 0 && (
            <ul aria-label="Why the risk is not lower" className="list-inside list-disc break-words text-xs text-muted-foreground">
              {risk.reasons.map((why) => <li key={why}>{why}</li>)}
            </ul>
          )}
        </div>
      )}
      {doc?.summary && <p className="break-words">{words(doc.summary)}</p>}
      {!!doc?.readers?.length && (
        <p className="break-words text-xs text-muted-foreground">
          Also read by {doc.readers.map((r, i) => (
            <Fragment key={r.name}>{i > 0 && ", "}{r.name} {r.error ? <span className="text-warning-text">(failed: {r.error})</span> : `(${r.found ? plural(r.found, "finding") : "nothing found"})`}</Fragment>
          ))}
        </p>
      )}
      {doc?.state === "ready" && gaps.length > 0 && <p className="text-warning-text">Partial review: {gaps.join(", ")}.</p>}
      {check && (
        <details className="rounded-lg bg-foreground/5 px-3 py-2">
          <summary className="cursor-pointer max-md:pointer-coarse:py-2">
            <span className={cn("font-medium", check.status === "passed" ? "text-success-foreground" : check.status === "running" ? undefined : "text-destructive-text")}>
              {{ running: "Check is running", passed: "Check passed", failed: "Check failed", error: "Check could not run" }[check.status]}
            </span>{" "}
            <code className="break-all text-xs text-muted-foreground">{check.command}</code>
          </summary>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap pt-2 text-xs">{check.output || check.error || "It printed nothing."}</pre>
        </details>
      )}
      {!!doc?.verificationPlan?.length && doc.state === "ready" && (
        <details>
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground max-md:pointer-coarse:py-3">What the reviewer would test ({doc.verificationPlan.length})</summary>
          <ul className="space-y-2 pt-2">
            {doc.verificationPlan.map((step, i) => (
              <li key={i}>
                <span className="block">{words(step.title)}</span>
                {step.command && <code className="block break-all text-xs">{step.command}</code>}
                <span className="block text-xs text-muted-foreground">{words(step.why)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {doc?.state === "ready" && !doc.findings.length && doc.files.length > 0 && <p className="text-muted-foreground">The reviewer found no problems.</p>}
    </>
  );
}

const TOKENS =
  /(\/\/.*$|\/\*.*?(?:\*\/|$)|(?:^|(?<=\s))#\s.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(abstract|as|async|await|break|case|catch|class|const|continue|def|default|defer|delete|do|elif|else|enum|except|export|extends|extern|false|final|finally|fn|for|from|func|function|go|if|impl|implements|import|in|instanceof|interface|is|lambda|let|loop|match|mod|module|mut|new|nil|None|not|null|of|or|and|package|pass|private|protected|pub|public|raise|return|select|self|static|struct|super|switch|this|throw|trait|True|False|true|try|type|typeof|undefined|use|var|void|while|with|yield)\b|\b(\d[\w.]*)/g;
const TONES = [, "text-muted-foreground italic", "text-warning-text", "text-timeline-accent", "text-warning-text"];
/** Colors for one line on its own. It does not know a comment or string that began on an earlier line. */
function paint(line: string, file: string): ReactNode {
  if (line.length > 500 || /\.(md|mdx|txt|lock|csv)$/i.test(file)) return line;
  const parts: ReactNode[] = [];
  let from = 0;
  for (const found of line.matchAll(TOKENS)) {
    const kind = found.slice(1).findIndex((group) => group !== undefined) + 1;
    parts.push(line.slice(from, found.index), <span key={found.index} className={TONES[kind]}>{found[0]}</span>);
    from = found.index + found[0].length;
  }
  return [...parts, line.slice(from)];
}

function HunkView({ hunk, context, showFile }: { hunk: Hunk; context: ReviewContext; showFile: boolean }) {
  const rpc = useRpc<typeof rpcContract>();
  const { id, doc, run, box, setBox } = context;
  let next = hunk.newStart;
  const asking = `hunk:${hunk.id}`;
  const canComment = doc.state !== "reviewing";
  const placed = doc.findings.filter((f) => f.file === hunk.file && f.line && f.status !== "dismissed" && f.status !== "fixed");
  return (
    <div data-hunk={hunk.id}>
      <div className="flex items-center gap-2 bg-foreground/4 px-3 py-1 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 break-all font-mono">{showFile ? hunk.file : `Line ${hunk.newStart}`}</span>
        <Button size="sm" variant="ghost" className={cn("h-6 px-2 text-xs", TOUCH)} onClick={() => setBox(asking)}>Ask</Button>
      </div>
      {(box === asking || about(doc, "hunkId", hunk.id).length > 0) && (
        <div className="space-y-2 border-y border-border p-3">
          <Answers answers={about(doc, "hunkId", hunk.id)} />
          {box === asking && <WriteBox label="Ask about this part" send={(question) => run(rpc.call("ask_reviewer", { id, question, finding: null, hunk: hunk.id }))} onDone={() => setBox(null)} />}
        </div>
      )}
      <div className="font-mono text-xs leading-5">
        {hunk.lines.map((line, i) => {
          const kind = line[0];
          const number = kind === "-" ? null : next++;
          const key = `comment:${hunk.id}:${number}`;
          const here = number === null ? [] : placed.filter((f) => f.line === number);
          return (
            <Fragment key={i}>
              <div className={cn("group/line flex", kind === "+" && "bg-success/12", kind === "-" && "bg-destructive/12")}>
                {number === null || !canComment ? (
                  <span className="w-11 shrink-0 select-none pr-2 text-right text-muted-foreground/60">{number}</span>
                ) : (
                  <button
                    type="button"
                    aria-label={`Comment on line ${number}`}
                    className="w-11 shrink-0 cursor-pointer select-none pr-2 text-right text-muted-foreground/60 hover:bg-primary hover:text-primary-foreground focus-visible:bg-primary focus-visible:text-primary-foreground focus-visible:outline-none"
                    onClick={() => setBox(key)}
                  >
                    {number}
                  </button>
                )}
                <span aria-hidden="true" className={cn("w-4 shrink-0 select-none text-center", kind === "+" ? "text-success-foreground" : "text-destructive-text")}>{kind === " " ? "" : kind}</span>
                <span className="min-w-0 flex-1 whitespace-pre-wrap pr-3 [overflow-wrap:anywhere]">
                  {kind !== " " && <span className="sr-only">{kind === "+" ? "Added: " : "Removed: "}</span>}
                  {paint(line.slice(1), hunk.file)}
                </span>
              </div>
              {box === key && number !== null && (
                <div className="border-y border-border bg-card p-3">
                  <WriteBox label={`Comment on line ${number}`} send={(text) => run(rpc.call("comment_line", { id, hunk: hunk.id, line: number, text }))} onDone={() => setBox(null)} />
                </div>
              )}
              {here.map((f) => (
                <div key={f.id} className="border-y border-border bg-card p-3">
                  <FindingCard finding={f} context={context} inline />
                </div>
              ))}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

const LEFT_OUT = { binary: "not text", lockfile: "lock file", large: "too large", unreviewed: "could not be read" } as const;
/** Many changed lines open slowly, so only the first part starts open. */
const MANY_LINES = 1500;

/** The diff in the order the reviewer suggests reading it, or file by file. */
export function Guide({ context, byFile, target }: { context: ReviewContext; byFile: boolean; /** The finding to show, and how often it was asked for. */ target: { finding: Finding; count: number } | null }) {
  const { doc } = context;
  const files: Group[] = doc.files.filter((f) => f.hunks.length).map((f) => ({ title: f.from ? `${f.from} -> ${f.path}` : f.path, explanation: "", hunks: f.hunks }));
  const plain = byFile || !doc.groups.length;
  const groups = plain ? files : doc.groups;
  const hunks = new Map(doc.hunks.map((h) => [h.id, h]));
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const many = doc.hunks.reduce((sum, h) => sum + h.lines.length, 0) > MANY_LINES;
  const isOpen = (i: number) => toggled[`${plain}:${i}`] ?? (!many || i === 0);
  const root = useRef<HTMLDivElement>(null);

  const at = target && doc.hunks.find((h) => h.file === target.finding.file && (!target.finding.line || (target.finding.line >= h.newStart && target.finding.line < h.newStart + h.lines.filter((l) => l[0] !== "-").length)));
  useEffect(() => {
    if (!at) return;
    const i = groups.findIndex((g) => g.hunks.includes(at.id));
    setToggled((now) => ({ ...now, [`${plain}:${i}`]: true }));
    // After the group has opened.
    const frame = requestAnimationFrame(() =>
      requestAnimationFrame(() => (root.current?.querySelector(`[data-finding="${target.finding.id}"]`) ?? root.current?.querySelector(`[data-hunk="${at.id}"]`))?.scrollIntoView?.({ block: "center" })),
    );
    return () => cancelAnimationFrame(frame);
  }, [target?.count]);

  const skipped = doc.files.filter((f) => f.skipped);
  const modes = doc.files.filter((f) => f.modeChange);
  return (
    <div ref={root} className="space-y-2">
      {groups.map((group, i) => (
        <details
          key={`${plain}:${i}`}
          open={isOpen(i)}
          onToggle={(event) => {
            const { open } = event.currentTarget;
            if (open !== isOpen(i)) setToggled((now) => ({ ...now, [`${plain}:${i}`]: open }));
          }}
          className={cn(CARD, "group/part overflow-hidden")}
        >
          <summary className={cn(FOLD, "items-start")}>
            <Icon name="ChevronRight" className="mt-0.5 size-4 shrink-0 text-muted-foreground group-open/part:rotate-90" />
            <span className="min-w-0 flex-1">
              <span className={cn("block break-words", plain ? "break-all font-mono text-xs leading-5" : "font-medium")}>{plain ? group.title : words(group.title)}</span>
              {group.explanation && <span className="block break-words text-muted-foreground">{words(group.explanation)}</span>}
            </span>
          </summary>
          {isOpen(i) && (
            <div className="border-t border-border">
              {group.hunks.map((each) => hunks.get(each)).filter((h) => !!h).map((h) => <HunkView key={h.id} hunk={h} context={context} showFile={!plain} />)}
            </div>
          )}
        </details>
      ))}
      {modes.length > 0 && (
        <p className="break-words px-2 text-xs text-muted-foreground">Changed permissions: {modes.map((f) => `${f.path} (${f.modeChange!.from} to ${f.modeChange!.to})`).join(", ")}</p>
      )}
      {skipped.length > 0 && (
        <p className="break-words px-2 text-xs text-muted-foreground">Not reviewed: {skipped.map((f) => `${f.path} (${LEFT_OUT[f.skipped!]})`).join(", ")}</p>
      )}
    </div>
  );
}

/** Writes a review on GitHub or GitLab. Nothing goes there before a button here is pressed. */
export function SendReview({ context: { id, doc, run }, disabled }: { context: ReviewContext; disabled: boolean }) {
  const rpc = useRpc<typeof rpcContract>();
  const [body, setBody] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const pr = doc.pr!;
  const can = postable(doc);
  const chosen = can.filter((f) => picked.includes(f.id));
  const onLines = inlineOk(doc);
  const send = async (event: ReviewEvent) => {
    if (!(await run(rpc.call("submit_review", { id, event, body, findings: chosen.map((f) => f.id) })))) return;
    setBody("");
    setPicked([]);
  };
  const empty = !body.trim() && !chosen.length;
  return (
    <details className={cn(CARD, "group/send")}>
      <summary className={FOLD}>
        <Icon name="ChevronRight" className="size-4 shrink-0 text-muted-foreground group-open/send:rotate-90" />
        <span className="font-medium">Send a review to {pr.gitlab ? "GitLab" : "GitHub"}</span>
      </summary>
      <div className="space-y-3 border-t border-border p-3">
        <Textarea aria-label="Your review" placeholder="Your review" rows={3} maxLength={20_000} value={body} onChange={(e) => setBody(e.target.value)} />
        {can.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              Include findings. {onLines ? "Each goes on its line." : `What was reviewed is not exactly what is pushed, so they go in the text and not on their lines.`}
            </p>
            {can.map((f) => (
              <div key={f.id}>
                <label className="flex cursor-pointer gap-2.5 max-md:pointer-coarse:min-h-11">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 shrink-0 accent-primary max-md:pointer-coarse:size-5"
                    checked={picked.includes(f.id)}
                    onChange={(e) => setPicked(e.target.checked ? [...picked, f.id] : picked.filter((each) => each !== f.id))}
                  />
                  <span className="min-w-0 break-words">{f.title}</span>
                </label>
                {picked.includes(f.id) && <pre className="ml-6.5 mt-1 whitespace-pre-wrap break-words rounded-lg bg-foreground/5 px-3 py-2 font-sans text-xs text-muted-foreground">{postPreview(doc, f)}</pre>}
              </div>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className={PILL} disabled={disabled || empty} onClick={() => void send("COMMENT")}>Comment</Button>
          {(!pr.mine || pr.gitlab) && (
            <>
              <Button size="sm" variant="outline" className={PILL} disabled={disabled} onClick={() => void send("APPROVE")}>Approve</Button>
              <Button size="sm" variant="outline" className={PILL} disabled={disabled || empty} onClick={() => void send("REQUEST_CHANGES")}>Request changes</Button>
            </>
          )}
        </div>
        {pr.mine && !pr.gitlab && <p className="text-xs text-muted-foreground">GitHub takes only comments on your own {prNoun(pr)}.</p>}
      </div>
    </details>
  );
}

/** Which repositories have new requests reviewed by themselves, then the reviews, then what was left alone. */
function AutoReviews({ openLink, children }: { openLink: (url: string) => void; children: ReactNode }) {
  const rpc = useRpc<typeof rpcContract>();
  const [auto, setAuto] = useState<Auto | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const load = useCallback(() => void rpc.call("auto_reviews", null).then((next) => (setAuto(next), setFailed(null)), (cause) => setFailed(messageOf(cause))), [rpc]);
  useEffect(load, [load]);
  useRealtime("changed", load);
  const { error, run } = useAction(load);
  const problem = error ?? failed;
  if (!auto)
    return (
      <>
        {problem && <Problem>{problem}</Problem>}
        {children}
      </>
    );
  const on = auto.repos.filter((r) => r.on);
  return (
    <>
      <details className={CARD}>
        <summary className={FOLD}>
          <Icon name="Zap" className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate font-medium">Automatic reviews</span>
          <span className={cn("shrink-0 text-xs", on.some((r) => r.error) ? "text-destructive-text" : "text-muted-foreground")}>
            {on.some((r) => r.error) ? "Needs a look" : on.length ? `On for ${on.length} ${on.length === 1 ? "repository" : "repositories"}` : "Off"}
          </span>
        </summary>
        <div className="space-y-3 px-3 pb-3">
          <p className="text-xs text-muted-foreground">New requests are reviewed when they are opened, leave draft or ask for your review, and again after new commits. Nothing is sent before you send it.</p>
          {auto.repos.length === 0 ? (
            <p>Add a project with a GitHub or GitLab remote in bb first.</p>
          ) : (
            <Rows>
              {auto.repos.map((r) => (
                <SettingsWithControl key={r.repo} label={r.repo} description={r.error ?? undefined}>
                  <Switch label={`Review new requests in ${r.repo}`} checked={r.on} onChange={(next) => void run(rpc.call("set_auto_review", { repo: r.repo, on: next }))} />
                </SettingsWithControl>
              ))}
              <SettingsWithControl label="Most reviews in one day" description="They use your agent's plan. Reviews you start yourself do not count.">
                <Input
                  key={auto.perDay}
                  type="number"
                  aria-label="Most reviews in one day"
                  min={1}
                  max={200}
                  className={cn("w-20", TOUCH)}
                  defaultValue={auto.perDay}
                  onBlur={(e) => {
                    const next = Math.round(Number(e.target.value));
                    if (next >= 1 && next <= 200 && next !== auto.perDay) void run(rpc.call("set_auto_limit", { perDay: next }));
                    else e.target.value = String(auto.perDay);
                  }}
                />
              </SettingsWithControl>
            </Rows>
          )}
          {problem && <Problem>{problem}</Problem>}
        </div>
      </details>
      {children}
      {auto.skipped.length > 0 && (
        <details className={CARD}>
          <summary className={FOLD}>
            <span className="min-w-0 flex-1 truncate font-medium">Not reviewed</span>
            <span className="shrink-0 text-xs text-muted-foreground">{auto.skipped.length < 50 ? auto.skipped.length : "Newest 50"}</span>
          </summary>
          <ul className="px-3 pb-2">
            {auto.skipped.map((r) => (
              <li key={r.url} className="flex items-center gap-2 border-t border-border-seam py-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{r.title}</span>
                  <span className="block text-xs text-muted-foreground">{[`${r.repo}${r.ref}`, r.author, r.why].filter(Boolean).join(" \u00b7 ")}</span>
                </span>
                <Button size="sm" variant="outline" className={PILL} aria-label={`Review ${r.title} now`} onClick={() => openLink(r.url)}>Review now</Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

const STARTERS: Named[] = [
  { name: "Security", paths: "", on: true, rules: "Look for: input that reaches a query, a command, a file path or a page without being checked; missing sign-in or permission checks; secrets in code or logs; weak or home-made encryption. Say who could use it, and how." },
  { name: "Database", paths: "*.sql, migrations/, **/migrations/**", on: true, rules: "Look for: changes that lose data or cannot be undone; locks on big tables; a column that code still in use needs; missing indexes for new queries; a migration that fails when it runs twice." },
];
/** Reviewers with a name and rules of their own. Each reads its files beside the main one. */
function NamedReviewers() {
  const rpc = useRpc<typeof rpcContract>();
  const [saved, setSaved] = useState<Named[] | null>(null);
  /** Which one is being written. One past the end is a new one. */
  const [editing, setEditing] = useState<{ at: number; value: Named } | null>(null);
  const load = useCallback(() => void rpc.call("named_reviewers", null).then(({ reviewers }) => setSaved(reviewers), () => {}), [rpc]);
  useEffect(load, [load]);
  const { pending, error, run } = useAction(load);
  if (!saved) return null;
  const save = (reviewers: Named[]) => void run(rpc.call("save_named_reviewers", { reviewers })).then((done) => done && setEditing(null));
  const on = saved.filter((r) => r.on).length;
  const change = (part: Partial<Named>) => setEditing((now) => now && { ...now, value: { ...now.value, ...part } });
  return (
    <details className={CARD}>
      <summary className={FOLD}>
        <Icon name="Eye" className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-medium">Named reviewers</span>
        <span className="shrink-0 text-xs text-muted-foreground">{on ? `${on} on` : "None"}</span>
      </summary>
      <div className="space-y-3 px-3 pb-3">
        <p className="text-xs text-muted-foreground">Each looks only for what its own rules say, in the files you choose, beside the main reviewer. Each is one more run of your agent for every review that changes those files.</p>
        {saved.length > 0 && (
          <Rows>
            {saved.map((r, i) => (
              <div key={r.name} className="flex items-center gap-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{r.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{r.paths || "All files"}</span>
                </span>
                <Button size="sm" variant="ghost" className={PILL} aria-label={`Edit ${r.name}`} onClick={() => setEditing({ at: i, value: r })}>Edit</Button>
                <Switch label={`Use ${r.name}`} checked={r.on} onChange={(next) => save(saved.map((each, at) => (at === i ? { ...each, on: next } : each)))} />
              </div>
            ))}
          </Rows>
        )}
        {editing ? (
          <form
            className="space-y-2 rounded-lg bg-foreground/5 p-2"
            onSubmit={(event) => {
              event.preventDefault();
              save(editing.at < saved.length ? saved.map((each, at) => (at === editing.at ? editing.value : each)) : [...saved, editing.value]);
            }}
          >
            <Input aria-label="Name of the reviewer" placeholder="Name" required maxLength={40} className={TOUCH} value={editing.value.name} onChange={(e) => change({ name: e.target.value })} />
            <Textarea aria-label="Rules of the reviewer" placeholder="What it looks for" required rows={5} maxLength={4000} value={editing.value.rules} onChange={(e) => change({ rules: e.target.value })} />
            <Input aria-label="Files it reads" placeholder="All files, or for example *.sql, src/api/" maxLength={500} className={cn("font-mono", TOUCH)} value={editing.value.paths} onChange={(e) => change({ paths: e.target.value })} />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" className={PILL} disabled={pending}>Save</Button>
              <Button type="button" size="sm" variant="ghost" className={PILL} onClick={() => setEditing(null)}>Cancel</Button>
              {editing.at < saved.length && <Button type="button" size="sm" variant="ghost" className={cn(PILL, "text-destructive-text")} disabled={pending} onClick={() => save(saved.filter((_, at) => at !== editing.at))}>Remove</Button>}
            </div>
          </form>
        ) : (
          saved.length < 4 && (
            <div className="flex flex-wrap gap-2">
              {[...STARTERS.filter((s) => !saved.some((r) => r.name === s.name)), null].map((s) => (
                <Button key={s?.name ?? ""} size="sm" variant="outline" className={PILL} onClick={() => setEditing({ at: saved.length, value: s ?? { name: "", rules: "", paths: "", on: true } })}>{s ? `Add ${s.name}` : "Write your own"}</Button>
              ))}
            </div>
          )
        )}
        {error && <Problem>{error}</Problem>}
      </div>
    </details>
  );
}

/** Reviews of requests that belong to no task, opened by their link or by themselves. */
export function ReviewsPage({ open }: { open: (subPath: string) => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const [reviews, setReviews] = useState<LinkedReview[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const load = useCallback(() => void shared("linked_reviews", () => rpc.call("linked_reviews", null)).then((found) => setReviews(found.reviews), (cause) => setFailed(messageOf(cause))), [rpc]);
  useEffect(load, [load]);
  useRealtime("changed", load);
  const [record, setRecord] = useState({ approve: 0, changes: 0 });
  // A nicety: without it the line is just not there.
  const loadRecord = useCallback(() => void rpc.call("track_record", null).then(setRecord, () => {}), [rpc]);
  useEffect(loadRecord, [loadRecord]);
  useRealtime("changed", loadRecord);
  const { pending, error, run } = useAction(load);
  const problem = error ?? failed;
  const openLink = (link: string) => void run(rpc.call("open_link", { url: link }).then(({ id }) => open(`review/${id}`)));
  return (
    <div className="mx-auto min-h-0 w-full max-w-3xl flex-1 space-y-4 overflow-y-auto p-3">
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          openLink(url);
        }}
      >
        <Input
          type="url"
          aria-label="Link to a pull or merge request"
          placeholder="Paste a GitHub or GitLab link"
          className={cn("h-11 min-w-0 flex-1 rounded-full bg-card px-4", TOUCH)}
          value={url}
          required
          maxLength={500}
          onChange={(e) => setUrl(e.target.value)}
        />
        <Button type="submit" className="h-11 rounded-full px-5" disabled={pending || !url.trim()}>{pending ? "Opening" : "Review"}</Button>
      </form>
      {problem && <Problem>{problem}</Problem>}
      <AutoReviews openLink={openLink}>
        <NamedReviewers />
        {!reviews ? (
          !problem && <ListLoadingPlaceholder label="Loading reviews" />
        ) : reviews.length === 0 ? (
          <div className="mx-auto flex max-w-72 flex-col items-center gap-1 py-12 text-center text-sm">
            <ChannelIcon channel={{ icon: "GitPullRequest", color: "var(--channel)" }} className="mb-3 size-14" />
            <p className="font-medium">No reviews yet</p>
            <p className="text-muted-foreground">Paste the link of a pull or merge request, or switch on automatic reviews for a repository. An agent reads it and guides you through it. A task's own changes are reviewed on its page.</p>
          </div>
        ) : (
          <ul className="space-y-1">
            {reviews.map((r) => (
              <li key={r.id} className={APPEAR}>
                <RightClick menu={<RemoveReview busy={r.state === "reviewing"} onRemove={() => void run(rpc.call("remove_review", { id: r.id }))} />}>
                  <Row onClick={() => open(`review/${r.id}`)}>
                    {r.state === "reviewing" ? <Spinner label="Reviewing" /> : <Icon name="GitPullRequest" className="size-4 shrink-0 text-muted-foreground" />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{r.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">{[`${r.repo}${r.ref}`, r.author, ago(r.updatedAt)].filter(Boolean).join(" \u00b7 ")}</span>
                    </span>
                    {r.fresh && <span className="shrink-0 rounded-full bg-attention px-1.5 text-xs font-semibold text-attention-foreground">New</span>}
                    {r.risk && <RiskLabel level={r.risk} />}
                    <span className={cn("shrink-0 text-xs", r.state === "error" ? "text-destructive-text" : r.open ? "text-warning-text" : "text-muted-foreground")}>
                      {r.state === "error" ? "Failed" : r.state === "reviewing" ? "Reviewing" : r.open ? plural(r.open, "finding") : "Clear"}
                    </span>
                  </Row>
                </RightClick>
              </li>
            ))}
          </ul>
        )}
      </AutoReviews>
      {record.approve + record.changes > 0 && (
        <p className="px-2 text-xs text-muted-foreground">
          Hearth would have approved {plural(record.approve + record.changes, "change")}. You asked for changes in {record.changes} of them.
        </p>
      )}
    </div>
  );
}

export const RemoveReview = ({ busy, onRemove }: { busy: boolean; onRemove: () => void }) => (
  <DropdownMenuItem variant="destructive" disabled={busy} onSelect={onRemove}>Remove this review</DropdownMenuItem>
);

/** The command that proves a channel's code works, run beside each review. */
export function CheckSettings({ channel }: { channel: ChannelView }) {
  const rpc = useRpc<typeof rpcContract>();
  const [saved, setSaved] = useState<string | null>(null);
  const [command, setCommand] = useState("");
  const [prove, setProve] = useState(false);
  const { pending, error, note, run } = useAction(() => {});
  useEffect(() => {
    void run(rpc.call("review_settings", { id: channel.id }).then(({ check, prove }) => (setSaved(check), setCommand(check), setProve(prove), null)));
  }, [rpc, channel.id]);
  return (
    <SettingsSection title="Code reviews">
      <Rows>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run(rpc.call("set_check", { id: channel.id, command: command.trim() }).then(() => setSaved(command.trim())), "Saved.");
          }}
        >
          <SettingsWithControl label="Check command" description="Runs in the task's own copy of the project each time its changes are reviewed. When it fails, the agent gets what it printed." controlPlacement="below">
            <div className="flex gap-2">
              <Input aria-label="Check command" placeholder="npm test" className={cn("min-w-0 flex-1 font-mono", TOUCH)} value={command} maxLength={500} onChange={(e) => setCommand(e.target.value)} />
              <Button type="submit" variant="outline" className={TOUCH} disabled={pending || saved === null || command.trim() === saved}>Save</Button>
            </div>
          </SettingsWithControl>
          {error && <Problem>{error}</Problem>}
          {note && <p role="status" className="text-xs text-muted-foreground">{note}</p>}
        </form>
        <SettingsWithControl
          label="Prove that tasks are done"
          description={`The reviewer writes checks for each new coding task, and its work is reviewed and checked when the agent hands it in. ${channel.permissionMode === "full" ? "The checks run by themselves, because this channel has full access." : "You agree to the checks before they run."}`}
        >
          <Switch
            label="Prove that tasks are done"
            checked={prove}
            onChange={(on) => void run(rpc.call("set_prove", { id: channel.id, on }).then(() => setProve(on)))}
          />
        </SettingsWithControl>
      </Rows>
    </SettingsSection>
  );
}

export const PageHeader = ({ title, note, onBack, children }: { title: string; note: string; onBack: () => void; children?: ReactNode }) => (
  <header className="flex min-h-14 shrink-0 items-center gap-2 px-2 @3xl:px-4">
    <IconButton icon="ChevronLeft" label="Back" onClick={onBack} />
    <div className="min-w-0 flex-1">
      <h2 className="truncate text-sm font-medium">{title}</h2>
      <p className="truncate text-xs text-muted-foreground">{note}</p>
    </div>
    {children}
  </header>
);
