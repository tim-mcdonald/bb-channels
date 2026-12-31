import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { createCode } from "./code";
import { checksSchema, namedSchema, type Checks, type LinkedReview, type ReviewView } from "./contract";
import { message } from "./lib/message";
import { parseDiff } from "./review/diff";
import { headRef, isPullLink, loadPr, postReview, repoOf } from "./review/forge";
import { baseFile, collectDiff, commonGitDir, exec, firstLine, headOf } from "./review/git";
import * as guide from "./review/guide";
import { draftPrompt, prove, readDraft, toChecks } from "./review/proof";
import { plural, type Finding, type Proof, type ReviewEvent, type Review, type VerificationRun } from "./review/protocol";
import { askReviewer, REVIEWERS, type Reviewer } from "./review/reviewer";
import { failedCheck, judge, RESTARTED } from "./review/risk";
import type { Store, TaskLink } from "./store";
import type { createTasks, LiveThreads } from "./tasks";

const REVIEWER = "reviewer";
const NAMED = "named-reviewers";
const reviewerSchema = z.object({ providerId: z.string(), model: z.string(), effort: z.string() });
const checkKey = (channelId: string) => `check:${channelId}`;
const proveKey = (channelId: string) => `prove:${channelId}`;
/** Shipping stops after this many rounds of fixes, and leaves the rest to the user. */
const MAX_ROUNDS = 3;
/** bb reports a chat idle for a moment between two queued messages. */
export const timing = { settleMs: 3000 };
const FINISH =
  "Commit the fixes on this branch. If it has an open pull or merge request, push to it. Never merge. Then call finish_task with what changed.";
const reopened = (doc: Review) => doc.findings.map((f) => (f.status === "fixing" ? { ...f, status: "open" as const } : f));
const UNAPPROVED = "Look at the checks first. They run once you agree to them.";
/** Why a proof is not complete, or null. */
function unproven({ note, results }: Proof): string | null {
  const open = results.filter((r) => r.status !== "passed").length;
  return note ?? (open ? `${plural(open, "check")} could not be proven. Change the checks, or prove them yourself and take them out.` : null);
}

/** `folder` holds the change. Without a `link` it was opened by its address and belongs to no task. */
type Subject = { id: string; folder: string; base: string | undefined; link: TaskLink | null; url: string | undefined };

export function createReviews(bb: BbPluginApi, store: Store, tasks: ReturnType<typeof createTasks>, code: ReturnType<typeof createCode>, liveThreads: LiveThreads) {
  let disposed = false;
  /** Work can end after a reload, when there is nobody left to tell. */
  const changed = () => void (disposed || bb.realtime.publish("changed", null));
  /** Reviews being started or read. */
  const busy = new Set<string>();
  const progress = new Map<string, string>();
  const submitting = new Set<string>();

  /** Checks being written, by task. */
  const drafting = new Map<string, Promise<void>>();
  /** Tasks that called finish_task and whose chat has not gone quiet since. */
  const handedIn = new Set<string>();
  const shotsOf = (id: string) => join(dirname(store.file), "proof", id);

  const docOf = (id: string) => store.reviews.get(id)?.doc ?? null;
  /** Changes the review as it is saved now, since much can happen during a slow call. */
  function update(id: string, change: (doc: Review) => Review): Review | null {
    const doc = disposed ? null : docOf(id);
    if (!doc) return null;
    const next = guide.track(doc, change(doc));
    if (next !== doc) {
      store.reviews.save(id, next);
      changed();
    }
    return next;
  }

  async function subjectOf(id: string): Promise<Subject> {
    const saved = store.reviews.get(id);
    let subject: Subject;
    if (saved?.url) subject = { id, folder: saved.folder!, base: undefined, link: null, url: saved.url };
    else {
      const link = code.need(id);
      const place = await code.placeOf(link);
      subject = { id, folder: place.path, base: place.base, link, url: undefined };
    }
    if (!existsSync(subject.folder)) throw new Error("The folder with these changes is not on this machine.");
    return subject;
  }

  const setting = async () => reviewerSchema.nullable().catch(null).parse((await bb.storage.kv.get(REVIEWER)) ?? null);
  /** The one chosen in Everything's settings, else the channel's own agent. */
  async function reviewerFor({ link }: Pick<Subject, "link">): Promise<Reviewer> {
    const chosen = await setting();
    if (chosen) return chosen;
    const { providerId, model, reasoningLevel } = store.get(link?.channelId ?? "everything")!;
    if (!providerId || !model || !REVIEWERS.includes(providerId)) throw new Error("Choose Claude or Pi as the reviewer in Everything's settings first.");
    return { providerId, model, effort: reasoningLevel ?? "" };
  }

  const git = async (cwd: string, ...args: string[]) => {
    // The user's own hooks have no business in a copy made only for reading.
    const r = await exec.run("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, timeoutMs: 5 * 60_000 });
    if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${firstLine(r.stderr) || `exit ${r.code}`}`);
    return r.stdout;
  };

  /** Host and path of each remote, as in "github.com/acme/api". */
  async function remotesOf(folder: string) {
    const r = await exec.run("git", ["config", "--get-regexp", "^remote\\..*\\.url$"], { cwd: folder }).catch(() => null);
    return (r?.stdout ?? "").split("\n").flatMap((line) => {
      const [, name, url = ""] = /^remote\.(.+)\.url (.+)$/.exec(line) ?? [];
      const at = /^(?:https?:\/\/|ssh:\/\/)?(?:[^@/]+@)?([\w.-]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/.exec(url);
      return name && at ? [{ name, repo: `${at[1]}/${at[2]}`.toLowerCase() }] : [];
    });
  }

  /** Puts the newest commit of a request opened by its link into Hearth's own folder. */
  async function fetchLinked(url: string, repo: string, folder: string) {
    const remote = (await remotesOf(repo)).find((r) => r.repo === repoOf(url)?.toLowerCase())?.name;
    if (!remote) throw new Error(`The project no longer has ${repoOf(url)} as a remote.`);
    const found = await loadPr(repo, url);
    if (!found) throw new Error("It could not be read. Check that gh (GitHub) or glab (GitLab) is signed in and may see it.");
    await git(repo, "fetch", "--no-tags", remote, `+${headRef(url)}:refs/hearth/${folder.split("/").at(-1)}`, `+refs/heads/${found.pr.base}:refs/remotes/${remote}/${found.pr.base}`);
    const commit = (await git(repo, "rev-parse", `refs/hearth/${folder.split("/").at(-1)}`)).trim();
    if (existsSync(folder)) {
      await git(folder, "reset", "--hard", commit);
      await git(folder, "clean", "-fdq");
    } else {
      await mkdir(dirname(folder), { recursive: true });
      await git(repo, "worktree", "prune");
      await git(repo, "worktree", "add", "--detach", folder, commit);
    }
    return { found, base: `${remote}/${found.pr.base}` };
  }

  /** Every repository that is a project in bb on this machine, as in "github.com/acme/api", and its folder. */
  async function repos() {
    const paths = (await bb.sdk.projects.list()).flatMap((p) => p.sources.flatMap((s) => ("path" in s && s.path && existsSync(s.path) ? [s.path] : [])));
    const found = new Map<string, string>();
    for (const path of paths) for (const { repo } of await remotesOf(path)) found.set(repo, path);
    return found;
  }

  /** Opens a review of any pull or merge request whose repository is a project in bb. */
  const opening = new Map<string, Promise<string>>();
  async function openLink(raw: string): Promise<string> {
    const url = raw.trim().replace(/[?#].*$/, "").replace(/\/(files|commits|checks|diffs|pipelines)?\/?$/, "");
    if (!isPullLink(url)) throw new Error("Paste the address of a GitHub pull request or a GitLab merge request.");
    const now = opening.get(url) ?? open(url).finally(() => opening.delete(url));
    opening.set(url, now);
    return now;
  }
  async function open(url: string): Promise<string> {
    const saved = store.reviews.byUrl(url);
    if (saved) return saved.id;
    await reviewerFor({ link: null });
    const repo = (await repos()).get(repoOf(url)!.toLowerCase());
    if (!repo) throw new Error(`Add ${repoOf(url)} as a project in bb first, so its code is on this machine.`);
    const id = randomUUID();
    const folder = join(dirname(store.file), "reviews", id);
    await fetchLinked(url, repo, folder);
    store.reviews.add(id, url, repo, folder);
    try {
      await run(id);
    } catch (error) {
      await removeLinked(id);
      throw error;
    }
    return id;
  }

  async function removeLinked(id: string) {
    const saved = store.reviews.get(id);
    if (!saved?.url) throw new Error("Only a review opened by its link can be removed.");
    if (busy.has(id)) throw new Error("This review is still running.");
    // The folder is Hearth's own copy. The repository and its branches stay as they are.
    if (existsSync(saved.folder!)) await git(saved.repo!, "worktree", "remove", "--force", saved.folder!);
    await git(saved.repo!, "update-ref", "-d", `refs/hearth/${id}`).catch(() => {});
    store.reviews.remove(id);
    changed();
  }

  const checksOf = (link: Pick<TaskLink, "checks">): Checks | null => checksSchema.nullable().catch(null).parse(JSON.parse(link.checks ?? "null"));
  const saveChecks = (id: string, checks: Checks) => {
    store.links.set(id, { checks: JSON.stringify(checks) });
    changed();
  };
  const proving = async (channelId: string) => (await bb.storage.kv.get(proveKey(channelId))) === true;
  const undrafted = (saved: Checks | null) => !saved || (!saved.approved && !saved.error && !saved.checks.length);

  /** Has the reviewer write a task's checks from what was asked for. It sees the project, not the task's work. */
  function draft(id: string): Promise<void> {
    const now = drafting.get(id);
    if (now) return now;
    const write = async () => {
      for (;;) {
        const link = code.need(id);
        const channel = store.get(link.channelId)!;
        const saved = checksOf(link);
        const asks = saved?.asks ?? [];
        const next: Checks = { approved: false, error: null, asks, checks: saved?.checks ?? [] };
        try {
          const { sources } = await bb.sdk.projects.get({ projectId: channel.projectId });
          const folder = sources.flatMap((s) => ("path" in s && s.path && existsSync(s.path) ? [s.path] : []))[0] ?? (await subjectOf(id)).folder;
          next.checks = readDraft(await askReviewer(folder, draftPrompt({ ...link, asks, agreed: saved?.checks ?? [] }, await checkOf(link.channelId)), await reviewerFor({ link })));
          // Its agent may already run anything it likes, so these commands add no new risk.
          next.approved = channel.permissionMode === "full";
        } catch (error) {
          next.error = message(error);
        }
        const latest = store.links.get(id);
        if (!latest) return;
        // The user asked for something else meanwhile.
        if (JSON.stringify(checksOf(latest)?.asks ?? []) !== JSON.stringify(asks)) continue;
        return saveChecks(id, next);
      }
    };
    const work = write().finally(() => {
      drafting.delete(id);
      changed();
    });
    drafting.set(id, work);
    changed();
    return work;
  }

  /** Carries out a task's checks for the review that is saved now. */
  async function proveWork(id: string, folder: string, startedAt: number) {
    const set = (change: (proof: Proof) => Proof | undefined) => update(id, (doc) => (doc.proof?.startedAt === startedAt ? { ...doc, proof: change(doc.proof) } : doc));
    const end = (note?: string) => set((proof) => ({ ...proof, state: "done", finishedAt: Date.now(), ...(note ? { note } : {}) }));
    try {
      const link = code.need(id);
      if (drafting.has(id) || undrafted(checksOf(link)) || checksOf(link)?.error) await draft(id);
      const saved = checksOf(code.need(id))!;
      if (saved.error) return end(`No checks could be suggested. ${saved.error}`);
      if (!saved.approved) return end(UNAPPROVED);
      if (!saved.checks.length) return set(() => undefined);
      const reviewer = await reviewerFor({ link });
      const order = saved.checks.map((c) => c.id);
      await prove({ folder, shots: shotsOf(id), checks: saved.checks, doc: docOf(id)! }, (cwd, prompt) => askReviewer(cwd, prompt, reviewer), (found) => {
        // The reloaded plugin runs them again.
        if (disposed) throw new Error(RESTARTED);
        set((proof) => ({ ...proof, results: [...proof.results, ...found].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)) }));
      });
      end();
    } catch (error) {
      end(message(error));
    }
  }

  /** Runs the checks again without another review, unless the code changed since the last one. */
  async function runChecks(id: string) {
    const link = code.need(id);
    if (await working(link)) throw new Error("The agent is still working. Check its work when it is ready.");
    const { folder } = await subjectOf(id);
    const old = docOf(id);
    if (!old || old.state !== "ready" || old.dirty || old.headSha !== (await headOf(folder))) {
      if (await run(id, 0, !!old)) return;
    }
    if (busy.has(id) || docOf(id)?.fix || docOf(id)?.proof?.state === "running") throw new Error("Wait for the review to finish first.");
    busy.add(id);
    const startedAt = Date.now();
    update(id, (doc) => ({ ...doc, proof: { state: "running", startedAt, results: [] } }));
    void proveWork(id, folder, startedAt).finally(() => {
      busy.delete(id);
      changed();
    });
  }

  /**
   * Starts a review and returns once the diff is there. False when there was nothing new to read.
   * `fixRound` is above 0 when it checks an agent's fix. `again` reads only what changed since the last review.
   */
  async function run(id: string, fixRound = 0, again = false): Promise<boolean> {
    if (busy.has(id)) throw new Error("A review is already running.");
    if (docOf(id)?.proof?.state === "running") throw new Error("Wait for the checks to finish first.");
    if (!fixRound && docOf(id)?.fix) throw new Error("The agent is fixing findings. They are checked again when it is done.");
    busy.add(id);
    let work: Awaited<ReturnType<typeof begin>>;
    try {
      work = await begin(await subjectOf(id), fixRound, again);
    } catch (error) {
      busy.delete(id);
      // Give the findings back, or they stay "fixing".
      update(id, (doc) => (doc.fix || doc.state === "reviewing" ? { ...doc, state: "error", error: message(error), fix: undefined, findings: reopened(doc) } : doc));
      throw error;
    }
    if (!work) {
      busy.delete(id);
      if (store.links.get(id)?.ship) stopShipping(id, "Stopped: the agent changed nothing. Its chat says why.");
      changed();
      return false;
    }
    changed();
    void work
      .read()
      .finally(() => {
        busy.delete(id);
        progress.delete(id);
        changed();
      })
      // Proof comes before the next round of fixes.
      .then(() => work.check)
      .then(() => advance(id, fixRound))
      .catch((error) => bb.log.warn(`Review ${id}: ${message(error)}`));
    return true;
  }

  /** Null when nothing changed since the last review, so there is nothing new to read. */
  async function begin(subject: Subject, fixRound: number, again: boolean) {
    const { id, link, url } = subject;
    if (link && !fixRound && (await working(link))) throw new Error("The agent is still working. Review it when it is ready.");
    const reviewer = await reviewerFor(subject);
    const saved = store.reviews.get(id);
    const fetched = url && !fixRound ? await fetchLinked(url, saved!.repo!, subject.folder) : null;
    const found = fetched?.found ?? (await loadPr(subject.folder, url));
    const diff = await collectDiff(subject.folder, "", fetched?.base ?? (found ? `origin/${found.pr.base}` : subject.base));
    if (url && found) diff.branch = found.pr.head;
    const parsed = parseDiff(diff.patch);
    const files = [...parsed.files, ...diff.excluded];
    const { hunks } = parsed;
    // Someone else's code is never run. A task's code was written here.
    const command = link ? await checkOf(link.channelId) : "";
    const agreed = link && checksOf(link);
    const proves = !!link && (drafting.has(id) || !!agreed?.checks.length || !!agreed?.error || (undrafted(agreed) && (await proving(link.channelId))));

    // Read after the slow calls. Nothing below waits until it is saved.
    const previous = docOf(id);
    if (!files.length && !previous) throw new Error(`There are no changes against ${diff.base}.`);
    if (fixRound && previous?.headSha === diff.headSha && JSON.stringify(previous.hunks) === JSON.stringify(hunks)) {
      const left = (f: Finding) => (f.status === "fixing" ? { ...f, note: "The agent left this as it is. Its chat says why." } : f);
      update(id, (doc) => ({ ...doc, fix: undefined, findings: reopened({ ...doc, findings: doc.findings.map(left) }) }));
      return null;
    }
    // Findings carry over on the same branch, so the reviewer says which ones are fixed.
    const carried = previous?.branch === diff.branch ? previous : null;
    const lastHunks = (fixRound > 0 || again) && carried?.state === "ready" ? carried.hunks : undefined;
    // The base branch was merged in, or the commits were only rewritten.
    if (again && lastHunks && JSON.stringify([carried!.files, lastHunks]) === JSON.stringify([files, hunks])) {
      const { base, baseSha, headSha, dirty } = diff;
      update(id, (doc) => ({ ...doc, base, baseSha, headSha, dirty, headNow: headSha, ...(found ? { pr: found.pr } : {}) }));
      return null;
    }
    const now = Date.now();
    const round = (carried?.round ?? 0) + 1;
    const pr = found?.pr ?? carried?.pr;
    const fresh: Review = {
      branch: diff.branch,
      base: diff.base,
      baseSha: diff.baseSha,
      headSha: diff.headSha,
      dirty: diff.dirty,
      headNow: diff.headSha,
      ...(pr ? { pr } : {}),
      state: files.length ? "reviewing" : "ready",
      startedAt: now,
      ...(files.length ? {} : { finishedAt: now }),
      round,
      summary: files.length ? "" : `Nothing differs from ${diff.base} any more, so the earlier findings no longer apply.`,
      files,
      hunks,
      groups: [],
      findings: files.length && carried ? guide.relocate(carried.findings, carried.hunks, { files, hunks }) : [],
      coverage: guide.coverageOf({ files, hunks }, lastHunks, guide.MAX_REVIEW_CALLS),
      ...(command && files.length ? { verification: { round, command, status: "running" as const, startedAt: now } } : {}),
      ...(proves && files.length ? { proof: { state: "running" as const, startedAt: now, results: [] } } : {}),
      nextFinding: carried?.nextFinding ?? 1,
      // Hunks are numbered anew each time, so a question about one becomes one about the change.
      ...(carried?.answers ? { answers: carried.answers.map(({ hunkId: _, ...answer }) => answer) } : {}),
    };
    // Threads that could not be read must not look resolved.
    const started = found?.threads ? guide.mergeThreads(fresh, found.threads) : fresh;
    store.reviews.save(id, guide.track(carried, started));
    // One after the other, because both may build the same project.
    const check = (started.verification ? verify(id, subject.folder, started.verification) : Promise.resolve()).then(() => (started.proof ? proveWork(id, subject.folder, now) : undefined));
    const read = async () => {
      if (!files.length) return;
      try {
        // From the base branch, so a change cannot rewrite the rules it is reviewed by.
        const [instructions, memory] = await Promise.all([
          baseFile(subject.folder, diff.base, ".reviewloop.md"),
          commonGitDir(subject.folder).then((repo) => store.reviews.dismissed(repo)),
        ]);
        const parts = guide.reviewParts(started, lastHunks, guide.MAX_REVIEW_CALLS);
        const ask = (prompt: string) => askReviewer(subject.folder, prompt, reviewer);
        const promptFor = (part: number) => guide.reviewPrompt(started, instructions, lastHunks, memory, guide.MAX_REVIEW_CALLS, part);
        const extra = readNamed(started, lastHunks, memory, ask);
        // Told below, unless the main reviewer fails first.
        extra.catch(() => {});
        const finish = parts.length > 1 ? await readParts(id, started, parts, promptFor, ask) : await ask(promptFor(0)).then((reply) => (doc: Review) => guide.applyReply(doc, reply));
        const add = await extra;
        update(id, (doc) => ({ ...add(finish(doc)), state: "ready", finishedAt: Date.now() }));
      } catch (error) {
        update(id, (doc) => ({ ...doc, state: "error", error: message(error), finishedAt: Date.now(), findings: reopened(doc) }));
      }
    };
    return { read, check };
  }

  const named = async () => z.array(namedSchema).catch([]).parse((await bb.storage.kv.get(NAMED)) ?? []);
  /** The named reviewers read their files beside the main one. One that fails is named and does not fail the review. */
  async function readNamed(started: Review, lastHunks: Review["hunks"] | undefined, memory: readonly guide.DismissedPattern[], ask: (prompt: string) => Promise<string>) {
    const read = await Promise.all(
      (await named()).flatMap((each) => {
        const prompt = each.on ? guide.namedPrompt(started, each, lastHunks, memory) : null;
        return prompt ? [ask(prompt).then((reply) => ({ name: each.name, reply }), (error) => ({ name: each.name, error: message(error) }))] : [];
      }),
    );
    return (doc: Review) =>
      read.reduce((now, each) => {
        const failed = (error: string) => ({ ...now, readers: [...(now.readers ?? []), { name: each.name, error }] });
        if ("error" in each) return failed(each.error);
        try {
          return guide.addNamed(now, each.name, each.reply);
        } catch (error) {
          return failed(message(error));
        }
      }, doc);
  }

  /** A change too big for one prompt is read in parts, two at a time. What a failed part had is counted as not reviewed. */
  async function readParts(id: string, started: Review, parts: string[][], promptFor: (part: number) => string, ask: (prompt: string) => Promise<string>) {
    const replies: (string | undefined)[] = parts.map(() => undefined);
    const problems: string[] = [];
    let next = 0;
    const lane = async () => {
      for (let part = next++; part < parts.length; part = next++) {
        progress.set(id, `Reading part ${part + 1} of ${parts.length}`);
        changed();
        replies[part] = await ask(promptFor(part)).catch((error) => void problems.push(message(error)));
      }
    };
    await Promise.all([lane(), lane()]);
    if (problems.length === parts.length) throw new Error(problems[0]);
    const overall =
      parts.length - problems.length < 2
        ? undefined
        : await Promise.resolve()
            .then(() => ask(guide.overviewPrompt(guide.mergeReplies(started, parts, replies))))
            .catch(() => undefined);
    return (doc: Review) => guide.mergeReplies(doc, parts, replies, overall);
  }

  /** Runs the channel's check command and keeps what it said. */
  async function verify(id: string, cwd: string, run: VerificationRun) {
    const done = await exec.run("/bin/sh", ["-c", run.command], { cwd, timeoutMs: 10 * 60_000 }).then(
      (r): Partial<VerificationRun> => ({ status: r.code === 0 ? "passed" : "failed", exitCode: r.code, output: [r.stdout.trim(), r.stderr.trim()].filter(Boolean).join("\n").slice(-6000) }),
      (error): Partial<VerificationRun> => ({ status: "error", error: message(error) }),
    );
    const finishedAt = Date.now();
    update(id, (doc) =>
      doc.verification?.startedAt === run.startedAt && doc.round === run.round ? { ...doc, verification: { ...run, ...done, finishedAt, durationMs: finishedAt - run.startedAt } } : doc,
    );
  }

  async function working({ threadId }: TaskLink) {
    const thread = threadId ? (await liveThreads([threadId])).get(threadId) : undefined;
    // A planned retry after a limit is work still to come.
    return !!thread && (thread.hasPendingInteraction || !!thread.retryAt || !["idle", "error"].includes(thread.status));
  }

  /** Sends findings to the task's agent. They are checked again when it is done. */
  async function fix(id: string, ids?: string[], round = 1) {
    code.need(id);
    const doc = docOf(id);
    if (!doc || doc.state !== "ready" || busy.has(id)) throw new Error("Review the changes first.");
    if (doc.fix) throw new Error("The agent is already fixing findings.");
    if (doc.proof?.state === "running") throw new Error("Wait for the checks to finish first.");
    const targets = guide.fixTargets(doc, ids);
    if (!targets.length && !(ids === undefined && failedCheck(doc))) throw new Error("There is nothing to fix.");
    const chosen = targets.map((f) => f.id);
    const mark = (on: boolean) =>
      update(id, (now) => ({
        ...now,
        fix: on ? { ids: chosen, round, startedAt: Date.now() } : undefined,
        findings: now.findings.map((f) => (chosen.includes(f.id) ? { ...f, status: on ? "fixing" : "open" } : f)),
      }));
    mark(true);
    await tasks.say(id, guide.fixPrompt(doc, targets, FINISH), true).catch((error) => {
      mark(false);
      throw error;
    });
  }

  /** A task's chat went quiet: check its fix, or go on shipping it. */
  function quiet(threadId: string) {
    const link = store.links.byThread(threadId);
    if (!link || (!link.ship && !docOf(link.id)?.fix && !handedIn.has(link.id))) return;
    setTimeout(() => void settle(link.id).catch((error) => bb.log.warn(`${link.taskKey}: ${message(error)}`)), timing.settleMs);
  }
  async function settle(id: string) {
    const link = store.links.get(id);
    if (disposed || !link || busy.has(id) || (await working(link))) return;
    const handed = handedIn.delete(id);
    const fixing = docOf(id)?.fix;
    if (fixing)
      await run(id, fixing.round).catch((error) => {
        if (store.links.get(id)?.ship) stopShipping(id, `Stopped: ${message(error)}`);
        throw error;
      });
    else if (link.ship) await advance(id, 0);
    else if (handed && (await proving(link.channelId))) await run(id, 0, !!docOf(id));
  }

  const stopShipping = (id: string, note: string) => {
    store.links.set(id, { ship: 0, fixNote: note });
    changed();
  };
  const advancing = new Set<string>();
  /** The next step of shipping: review, fix, open the request, then watch it. It never merges. */
  async function advance(id: string, fixRound: number) {
    const link = store.links.get(id);
    if (disposed || !link?.ship || link.ship === 3 || advancing.has(id) || busy.has(id)) return;
    advancing.add(id);
    // The user can stop it, or close the task, during any of the slow steps.
    const stopped = () => {
      const now = store.links.get(id);
      return !now || now.closed || now.ship !== link.ship;
    };
    try {
      if (link.closed) return stopShipping(id, "Stopped: the task was closed.");
      if (await working(link)) return;
      const place = await code.placeOf(link as TaskLink & { threadId: string });
      const head = await headOf(place.path);
      if (stopped()) return;
      const doc = docOf(id);
      if (link.ship === 1) {
        // It goes on by itself when the fix or the check is done.
        if (doc?.fix || doc?.verification?.status === "running" || doc?.proof?.state === "running") return;
        if (doc?.state === "error" && doc.startedAt >= shipped(id)) return stopShipping(id, `Stopped: the review failed. ${doc.error}`);
        if (!doc || doc.startedAt < shipped(id) || doc.headSha !== head || doc.verification?.error === RESTARTED || doc.proof?.note === RESTARTED) return void (await run(id));
        const open = guide.fixTargets(doc).length;
        if (open || failedCheck(doc)) {
          if (fixRound >= MAX_ROUNDS) return stopShipping(id, `Stopped after ${MAX_ROUNDS} rounds. ${open ? `${open} ${open === 1 ? "finding is" : "findings are"} still open.` : "The check still fails."}`);
          return await fix(id, undefined, fixRound + 1);
        }
        const missing = doc.proof && unproven(doc.proof);
        if (missing) return stopShipping(id, `Stopped: ${missing}`);
      }
      const pull = await code.pullOf(place, true);
      if (stopped()) return;
      const open = !!pull && ["open", "draft"].includes(pull.state);
      if (open && pull.headSha === head) {
        store.links.set(id, { ship: 3 });
        code.setAutofix(id, true);
      } else if (link.ship === 2) stopShipping(id, `Stopped: the agent did not ${open ? "push everything" : "open a request"}. Its chat says why.`);
      else {
        store.links.set(id, { ship: 2 });
        await code.openPull(id);
      }
      changed();
    } catch (error) {
      if (store.links.get(id)?.ship) stopShipping(id, `Stopped: ${message(error)}`);
    } finally {
      advancing.delete(id);
    }
  }
  /** When shipping began. A review from before that does not count. After a restart any saved one does. */
  const starts = new Map<string, number>();
  const shipped = (id: string) => starts.get(id) ?? 0;

  async function ship(id: string, on: boolean) {
    const link = code.need(id);
    if (!on) {
      code.setAutofix(id, false);
      return stopShipping(id, "Stopped by you.");
    }
    if (await working(link)) throw new Error("The agent is still working. Ship it when it is ready.");
    if (busy.has(id) || docOf(id)?.fix) throw new Error("Wait for the review to finish first.");
    starts.set(id, Date.now());
    store.links.set(id, { ship: 1, fixNote: null });
    changed();
    void advance(id, 0);
  }

  /** Reads the request again: its state, checks, new commits and other people's open threads. */
  async function refresh(id: string): Promise<Review | null> {
    if (!docOf(id)) return null;
    const { folder, url } = await subjectOf(id);
    const [found, headNow] = await Promise.all([loadPr(folder, url), headOf(folder).catch(() => undefined)]);
    return update(id, (doc) => {
      const seen = found ? { ...doc, pr: found.pr } : doc;
      const next = { ...(found?.threads ? guide.mergeThreads(seen, found.threads) : seen), ...(headNow ? { headNow } : {}) };
      return JSON.stringify(next) === JSON.stringify(doc) ? doc : next;
    });
  }

  async function setStatus(id: string, findingId: string, status: "open" | "dismissed") {
    const finding = docOf(id)?.findings.find((f) => f.id === findingId);
    if (!finding || finding.status === "fixing") throw new Error("That finding cannot be changed now.");
    if (!finding.source) {
      const repo = await commonGitDir((await subjectOf(id)).folder);
      const known = store.reviews.dismissed(repo);
      store.reviews.setDismissed(repo, status === "dismissed" ? guide.rememberDismissed(known, finding) : guide.forgetDismissed(known, finding));
    }
    update(id, (doc) => ({ ...doc, findings: doc.findings.map((f) => (f.id === findingId && f.status !== "fixing" ? { ...f, status } : f)) }));
  }

  function comment(id: string, hunkId: string, line: number, text: string) {
    const doc = docOf(id);
    if (!doc || doc.state === "reviewing") throw new Error("Wait for the review to finish before you comment.");
    const added = guide.addComment(doc, hunkId, line, text);
    if (!added) throw new Error("Write a comment on a line the diff shows.");
    update(id, () => added.review);
  }

  /** The reviewer answers a question. It can only read, as in a review. */
  async function ask(id: string, question: string, about: { findingId?: string; hunkId?: string }) {
    const doc = docOf(id);
    if (!doc) throw new Error("Review the changes first.");
    const subject = await subjectOf(id);
    const reviewer = await reviewerFor(subject);
    const entry = { id: randomUUID(), question, ...about };
    update(id, (now) => ({ ...now, answers: [...(now.answers ?? []), entry].slice(-30) }));
    const prompt = guide.askPrompt(doc, question, { finding: doc.findings.find((f) => f.id === about.findingId), hunk: doc.hunks.find((h) => h.id === about.hunkId) });
    // It can take minutes, so the answer arrives in the review and nobody waits for it here.
    void askReviewer(subject.folder, prompt, reviewer).then(
      (answer) => ({ answer: answer.slice(0, 20_000) }),
      (error) => ({ error: message(error) }),
    ).then((done) => update(id, (now) => ({ ...now, answers: now.answers?.map((a) => (a.id === entry.id ? { ...a, ...done } : a)) })));
  }

  /** The risk of a ready review; null for any other. */
  const risk = (id: string, doc = docOf(id)) => (doc?.state !== "ready" || busy.has(id) ? null : judge(doc).level);

  /**
   * Notes what the user did with a ready review, beside what Hearth would have done. It never acts on it.
   * Call it before the action, which changes the review, and call what it returns once that worked.
   */
  function pressed(id: string, did: "approved" | "changes", doc = docOf(id)) {
    return () => {
      try {
        if (doc?.state !== "ready") return;
        // The user's own comments are why they asked for changes, not something Hearth had seen.
        const { level, wouldApprove } = judge({ ...doc, findings: doc.findings.filter((f) => f.source !== "you") });
        store.verdicts.save({ reviewId: id, round: doc.round, level, wouldApprove, did });
      } catch (error) {
        bb.log.warn(`Could not note the verdict on ${id}: ${message(error)}`);
      }
    };
  }

  /** Sends the user's review to GitHub or GitLab, with the findings they ticked. */
  async function submit(id: string, event: ReviewEvent, body: string, ids: string[]): Promise<string> {
    if (submitting.has(id)) throw new Error("A review is already being sent.");
    submitting.add(id);
    try {
      // Whether findings can go on their lines depends on what is pushed right now.
      const doc = await refresh(id);
      if (!doc?.pr) throw new Error("There is no pull or merge request to review.");
      if (doc.state !== "ready") throw new Error("Finish a review of the changes first.");
      const { pr } = doc;
      if (pr.state !== "open" && pr.state !== "draft") throw new Error(`The ${guide.prNoun(pr)} is ${pr.state}.`);
      if (pr.mine && !pr.gitlab && event !== "COMMENT") throw new Error("GitHub takes only comments on your own pull request.");
      if (event !== "COMMENT" && doc.headSha !== pr.headSha) throw new Error("There are commits you have not reviewed. Review again first.");
      const chosen = guide.postable(doc).filter((f) => ids.includes(f.id));
      const draft = guide.reviewDraft(doc, body, chosen);
      if (event !== "APPROVE" && !draft.body && !draft.comments.length) throw new Error("Write something or tick a finding first.");
      // From before it was sent: an approval can set off a merge.
      const note = event === "COMMENT" ? null : pressed(id, event === "APPROVE" ? "approved" : "changes", doc);
      const sent = await postReview((await subjectOf(id)).folder, pr, event, draft);
      // GitLab takes it in parts. If a later one failed, only what went counts as sent.
      const went = new Set(sent.error ? sent.inline : chosen.map((f) => f.id));
      update(id, (now) => ({ ...now, findings: now.findings.map((f) => (went.has(f.id) ? { ...f, posted: true } : f)) }));
      if (sent.error) throw new Error(sent.error);
      note?.();
      await refresh(id).catch(() => {});
      return `Sent to ${pr.gitlab ? "GitLab" : "GitHub"}.`;
    } finally {
      submitting.delete(id);
    }
  }

  const checkOf = async (channelId: string) => z.string().catch("").parse(await bb.storage.kv.get(checkKey(channelId)));

  // A restart ends what was running beside bb. The chats that fix findings live on.
  bb.background.service("resume-reviews", {
    async start() {
      for (const { id, doc } of store.reviews.unfinished()) {
        update(id, (now) => ({
          ...now,
          ...(now.state === "reviewing" ? { state: "error" as const, error: `${RESTARTED} Review again.`, finishedAt: Date.now(), findings: reopened(now) } : {}),
          ...(now.verification?.status === "running" ? { verification: { ...now.verification, status: "error" as const, error: RESTARTED } } : {}),
          ...(now.proof?.state === "running" ? { proof: { ...now.proof, state: "done" as const, note: RESTARTED } } : {}),
          ...(now.answers ? { answers: now.answers.map((a) => (a.answer || a.error ? a : { ...a, error: RESTARTED })) } : {}),
        }));
        if (doc?.fix) await settle(id).catch((error) => bb.log.warn(`Could not check the fix of ${id}: ${message(error)}`));
      }
      for (const { id } of store.links.shipping()) await advance(id, 0);
    },
  });
  bb.onDispose(() => {
    disposed = true;
    exec.stopAll();
  });

  return {
    run: (id: string) => run(id),
    repos,
    reviewerFor,
    /** The open task whose branch a request comes from. Its review belongs there, where its agent can fix things. */
    async taskOf(repo: string, branch: string): Promise<string | null> {
      for (const link of store.links.coding()) {
        const place = await code.placeOf(link as TaskLink & { threadId: string }).catch(() => null);
        if (place?.branch === branch && (await remotesOf(place.path)).some((r) => r.repo === repo)) return link.id;
      }
      return null;
    },
    async occupied(id: string) {
      const link = store.links.get(id);
      return !link || link.ship > 0 || busy.has(id) || !!docOf(id)?.fix || docOf(id)?.proof?.state === "running" || (await working(link));
    },
    /** A review or fix of a task's changes that a new agent would get in the way of. */
    underWay: (id: string) => busy.has(id) || !!docOf(id)?.fix || docOf(id)?.proof?.state === "running" || [1, 2].includes(store.links.get(id)?.ship ?? 0),
    /** bb stopped while it was read. */
    interrupted: (url: string) => store.reviews.byUrl(url)?.doc?.error?.startsWith(RESTARTED) ?? false,
    /** A review nobody asked for by hand: of a task's changes, or of a request by its link. */
    async auto(url: string, task: string | null): Promise<{ id: string; started: boolean }> {
      const id = task ?? store.reviews.byUrl(url)?.id;
      return id ? { id, started: await run(id, 0, true) } : { id: await openLink(url), started: true };
    },
    /** A coding task started: its checks are written before its work is there to be seen. */
    async started(threadId: string) {
      const link = store.links.byThread(threadId);
      // Checks are written once. A task that was handed over keeps the agreed ones.
      if (link?.worktree && !link.parentId && !link.checks && (await proving(link.channelId))) await draft(link.id);
    },
    /** The user asked an existing task for a change, so its checks may no longer fit. */
    async asked(id: string, change: string) {
      const link = store.links.get(id);
      const saved = link && checksOf(link);
      if (!link?.worktree || (!saved && !drafting.has(id) && !(await proving(link.channelId)))) return;
      saveChecks(id, { approved: false, error: null, checks: saved?.checks ?? [], asks: [...(saved?.asks ?? []), change].slice(-20) });
      await draft(id);
    },
    handedIn(threadId: string) {
      const link = store.links.byThread(threadId);
      if (link?.worktree && !link.parentId) handedIn.add(link.id);
    },
    async suggestChecks(id: string) {
      const link = code.need(id);
      // Say it now rather than in the result.
      await reviewerFor({ link });
      if (!drafting.has(id)) saveChecks(id, { approved: false, error: null, asks: checksOf(link)?.asks ?? [], checks: [] });
      void draft(id).catch((error) => bb.log.warn(`Checks of ${id}: ${message(error)}`));
    },
    async saveChecks(id: string, wanted: unknown[]) {
      const link = code.need(id);
      if (drafting.has(id)) throw new Error("The checks are still being written.");
      if (busy.has(id) || docOf(id)?.proof?.state === "running") throw new Error("Wait for the checks to finish first.");
      const checks = toChecks(wanted);
      if (checks.length !== wanted.length) throw new Error("Each check needs a sentence. A command needs what to run, and a page the command that starts it and an address on this computer, such as http://localhost:5173.");
      saveChecks(id, { approved: true, error: null, asks: checksOf(link)?.asks ?? [], checks });
      // With nothing to check there yet, they run with the first review.
      if (checks.length && docOf(id) && !docOf(id)!.fix && !(await working(link))) await runChecks(id);
      else if (!checks.length) update(id, (doc) => ({ ...doc, proof: undefined }));
    },
    runChecks,
    async picture(id: string, check: string) {
      code.need(id);
      return `data:image/png;base64,${(await readFile(join(shotsOf(id), `${check}.png`))).toString("base64")}`;
    },
    /** Removes the pictures of tasks that are gone. */
    dropPictures: (ids: string[]) => Promise.all(ids.map((id) => rm(shotsOf(id), { recursive: true, force: true }))),
    openLink,
    removeLinked,
    fix,
    ship,
    quiet,
    refresh,
    setStatus,
    comment,
    ask,
    submit,
    risk,
    pressed,
    view(id: string, since: number): ReviewView {
      const saved = store.reviews.get(id);
      const doc = saved?.doc ?? null;
      return {
        updatedAt: saved?.updatedAt ?? 0,
        // It can be large, so it is sent only when it changed.
        doc: saved && saved.updatedAt === since ? null : doc,
        busy: busy.has(id),
        progress: progress.get(id) ?? null,
        url: saved?.url ?? null,
        checks: saved?.url ? null : checksOf(store.links.get(id) ?? { checks: null }),
        drafting: drafting.has(id),
      };
    },
    linked: (): LinkedReview[] =>
      store.reviews.linked().map(({ id, url, doc, updatedAt, seenAt }) => {
        const state = busy.has(id) ? "reviewing" : (doc?.state ?? "error");
        // A review that never got as far as a result still has to be seen once.
        const unseen = state !== "reviewing" && (doc ? (doc.finishedAt ?? 0) : updatedAt) > seenAt;
        return {
          id,
          url: url!,
          title: doc?.pr?.title ?? url!,
          repo: repoOf(url!) ?? "",
          ref: doc?.pr ? guide.prRef(doc.pr) : "",
          author: doc?.pr?.author ?? "",
          state,
          open: doc ? guide.fixTargets(doc).length : 0,
          fresh: state === "ready" && unseen,
          unseen,
          risk: risk(id, doc),
          updatedAt,
        };
      }),
    settings: async (channelId: string) => ({ reviewer: await setting(), check: await checkOf(channelId), prove: await proving(channelId) }),
    named,
    async saveNamed(reviewers: guide.Named[]) {
      const names = reviewers.map((r) => r.name.toLowerCase());
      if (new Set(names).size < names.length) throw new Error("Give each reviewer its own name.");
      await bb.storage.kv.set(NAMED, reviewers);
    },
    setProve: (channelId: string, on: boolean) => bb.storage.kv.set(proveKey(channelId), on),
    async setReviewer(choice: { providerId: string; model: string } | null) {
      if (!choice) return bb.storage.kv.delete(REVIEWER);
      if (!REVIEWERS.includes(choice.providerId)) throw new Error("Only Claude and Pi can review.");
      const model = (await bb.sdk.providers.models({ providerId: choice.providerId })).models.find((m) => m.model === choice.model);
      if (!model) throw new Error("That model is not available in bb.");
      await bb.storage.kv.set(REVIEWER, { ...choice, effort: model.defaultReasoningEffort });
    },
    setCheck: (channelId: string, command: string) => bb.storage.kv.set(checkKey(channelId), command),
  };
}
