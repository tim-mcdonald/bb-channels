// A GitHub pull request or GitLab merge request: found by its link or a folder's branch, then read,
// reviewed and merged with `gh` or `glab`. Both are a `PullRequest` to the rest.
import { exec, type RunResult } from "./git";
import type { Draft, Thread } from "./guide";
import { isObj } from "./protocol";
import type { PullRequest, ReviewEvent } from "./protocol";

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> => (isObj(v) ? v : {});
const parsed = (text: string): Record<string, unknown> => {
  try {
    return obj(JSON.parse(text));
  } catch {
    return {};
  }
};

/** A command's JSON output; null when it is missing, fails or prints something else. */
async function json(cmd: string, args: string[], cwd: string): Promise<Record<string, unknown> | null> {
  const r = await exec.run(cmd, args, { cwd, timeoutMs: 30_000 }).catch(() => null);
  return r?.code === 0 && r.stdout.trim().startsWith("{") ? parsed(r.stdout) : null;
}

/** Host, owner, repository and number of a GitHub pull request link; null for anything else. */
const prParts = (url: unknown): string[] | null =>
  typeof url === "string" ? (/^https:\/\/([\w.-]+)\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/.exec(url)?.slice(1) ?? null) : null;
/** Host, project path and number of a GitLab merge request link; null for anything else. */
const mrParts = (url: unknown): string[] | null =>
  typeof url === "string" ? (/^https:\/\/([\w.-]+)\/([\w.-]+(?:\/[\w.-]+)+)\/-\/merge_requests\/(\d+)$/.exec(url)?.slice(1) ?? null) : null;

type Found = { pr: PullRequest; threads: Thread[] | null };

function checks(rollup: unknown): PullRequest["checks"] {
  const sum = { passing: 0, failing: 0, pending: 0 };
  for (const c of list(rollup).map(obj)) {
    // A check run has a status and a conclusion; a commit status has only a state.
    const result = String(c.conclusion || c.state || "");
    if ((c.__typename === "CheckRun" && c.status !== "COMPLETED") || /^(PENDING|EXPECTED|)$/.test(result)) sum.pending++;
    else if (/^(SUCCESS|NEUTRAL|SKIPPED)$/.test(result)) sum.passing++;
    else sum.failing++;
  }
  return sum;
}

const THREADS = `query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
    reviewThreads(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { isResolved path line diffSide comments(first: 1) { nodes { author { login } body url } } } }
  } }
}`;
const MAX_THREAD_PAGES = 50;

async function github(cwd: string, linked?: string): Promise<Found | null> {
  const fields = "number,title,url,state,isDraft,baseRefName,headRefOid,reviewDecision,statusCheckRollup,author,headRefName,mergeable,mergeStateStatus,isCrossRepository";
  const view = await json("gh", ["pr", "view", ...(linked ? [linked] : []), "--json", fields], cwd);
  const at = prParts(view?.url);
  if (!view || !at) return null;
  const [host, owner, repo, number] = at as [string, string, string, string];
  const state = String(view.state).toLowerCase();
  const pr: PullRequest = {
    number: Number(number),
    title: String(view.title ?? ""),
    url: String(view.url),
    state: state === "merged" || state === "closed" ? state : view.isDraft ? "draft" : "open",
    author: String(obj(view.author).login ?? ""),
    base: String(view.baseRefName ?? ""),
    head: String(view.headRefName ?? ""),
    mergeable:
      view.mergeable === "CONFLICTING" ? "conflicts" : view.mergeStateStatus === "BLOCKED" ? "blocked" : view.mergeable === "MERGEABLE" ? "yes" : "unknown",
    headSha: String(view.headRefOid ?? ""),
    decision: (["approved", "changes_requested", "review_required"] as const).find((d) => d === String(view.reviewDecision).toLowerCase()) ?? "",
    checks: checks(view.statusCheckRollup),
    mine: false,
    fork: view.isCrossRepository === true,
  };
  const threadPage = (after?: string) =>
    json(
      "gh",
      [
        "api",
        "graphql",
        "--hostname",
        host,
        "-f",
        `query=${THREADS}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `repo=${repo}`,
        "-F",
        `number=${number}`,
        ...(after ? ["-f", `after=${after}`] : []),
      ],
      cwd,
    );
  // Every push and review can add threads. A page that cannot be read, or one still left after
  // the safety cap, makes the threads unknown rather than letting a missing one look resolved.
  const threadNodes: unknown[] = [];
  let complete = false;
  let after = "";
  for (let page = 0; page < MAX_THREAD_PAGES && !complete; page++) {
    const data = obj((await threadPage(after || undefined))?.data);
    const threads = obj(obj(obj(data.repository).pullRequest).reviewThreads);
    const nodes = threads.nodes;
    if (!Array.isArray(nodes)) break;
    threadNodes.push(...nodes);
    const info = obj(threads.pageInfo);
    if (info.hasNextPage !== true) complete = true;
    else if (typeof info.endCursor === "string" && info.endCursor) after = info.endCursor;
    else break;
  }
  // The viewer is read on its own: a failed thread query must not make the person's own pull request look like someone else's.
  const viewer = String((await json("gh", ["api", "user", "--hostname", host], cwd))?.login ?? "");
  pr.mine = viewer !== "" && viewer.toLowerCase() === pr.author.toLowerCase();
  // Without the viewer the person's own threads cannot be told apart: the threads are unknown.
  const nodes = viewer && complete ? threadNodes : undefined;
  const threads: Thread[] = [];
  for (const t of list(nodes).map(obj)) {
    const first = obj(list(obj(t.comments).nodes)[0]);
    const author = String(obj(first.author).login ?? "");
    // The person's own threads are what they posted, from here or from GitHub: not findings for them.
    if (t.isResolved || !first.url || author.toLowerCase() === viewer.toLowerCase()) continue;
    // A thread on a removed line names a line of the old file: the finding is then about the file.
    const line = typeof t.line === "number" && t.diffSide !== "LEFT" ? t.line : undefined;
    threads.push({ url: String(first.url), author, body: String(first.body ?? ""), path: String(t.path ?? ""), line });
  }
  return { pr, threads: Array.isArray(nodes) ? threads : null };
}

const DISCUSSIONS = `query($path: ID!, $iid: String!, $after: String) {
  currentUser { username }
  project(fullPath: $path) { mergeRequest(iid: $iid) {
    approvedBy { nodes { username } }
    discussions(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { resolvable resolved notes(first: 1) { nodes { author { username } body url position { newPath newLine } } } } }
  } }
}`;
const REQUEST_CHANGES = `mutation($path: ID!, $iid: String!) { mergeRequestRequestChanges(input: { projectPath: $path, iid: $iid }) { errors } }`;

const graphql = (host: string, query: string, path: string, iid: string): string[] => [
  "api",
  "graphql",
  "--hostname",
  host,
  "-f",
  `query=${query}`,
  "-f",
  `path=${path}`,
  "-f",
  `iid=${iid}`,
];

async function gitlab(cwd: string, linked?: string): Promise<Found | null> {
  const named = mrParts(linked);
  // By number and project when there is a link, else the merge request of the branch.
  const view = await json("glab", ["mr", "view", ...(named ? [named[2] as string, "-R", `https://${named[0]}/${named[1]}`] : []), "--output", "json"], cwd);
  const at = mrParts(view?.web_url);
  if (!view || !at) return null;
  const [host, path, iid] = at as [string, string, string];
  const data = obj((await json("glab", graphql(host, DISCUSSIONS, path, iid), cwd))?.data);
  const viewer = String(obj(data.currentUser).username ?? "");
  const mr = obj(obj(data.project).mergeRequest);
  // Every push and label change is a discussion too, so a busy merge request has pages of them.
  // A page that cannot be read leaves the threads unknown, not empty.
  let nodes: unknown[] | null = Array.isArray(obj(mr.discussions).nodes) ? list(obj(mr.discussions).nodes) : null;
  let page = obj(obj(mr.discussions).pageInfo);
  for (let n = 1; nodes && page.hasNextPage && n < 10; n++) {
    // No cursor to continue from: the rest cannot be read, so the threads are unknown.
    if (typeof page.endCursor !== "string" || !page.endCursor) {
      nodes = null;
      break;
    }
    const more = obj(
      obj(obj(obj((await json("glab", [...graphql(host, DISCUSSIONS, path, iid), "-f", `after=${page.endCursor}`], cwd))?.data).project).mergeRequest)
        .discussions,
    );
    nodes = Array.isArray(more.nodes) ? [...nodes, ...more.nodes] : null;
    page = obj(more.pageInfo);
  }
  // The cap is a safety bound, not completeness: anything left after it is unknown.
  if (nodes && page.hasNextPage) nodes = null;
  const refs = obj(view.diff_refs);
  const state = String(view.state);
  const merge = String(view.detailed_merge_status ?? "");
  const pipeline = String(obj(view.head_pipeline).status ?? "");
  const pr: PullRequest = {
    number: Number(iid),
    title: String(view.title ?? ""),
    url: String(view.web_url),
    state: state === "merged" ? "merged" : state !== "opened" ? "closed" : view.draft || view.work_in_progress ? "draft" : "open",
    author: String(obj(view.author).username ?? ""),
    base: String(view.target_branch ?? ""),
    head: String(view.source_branch ?? ""),
    mergeable:
      view.has_conflicts === true || merge === "conflict"
        ? "conflicts"
        : merge === "mergeable"
          ? "yes"
          : /^(checking|unchecked|preparing|)$/.test(merge)
            ? "unknown"
            : "blocked",
    headSha: String(view.sha ?? ""),
    decision:
      merge === "requested_changes"
        ? "changes_requested"
        : list(obj(mr.approvedBy).nodes).length > 0
          ? "approved"
          : merge === "not_approved"
            ? "review_required"
            : "",
    // The pipeline of the head commit stands for the checks.
    checks: {
      passing: Number(/^(success|skipped)$/.test(pipeline)),
      failing: Number(/^(failed|canceled)$/.test(pipeline)),
      pending: Number(pipeline !== "" && !/^(success|skipped|failed|canceled)$/.test(pipeline)),
    },
    // Authorship only: GitLab decides by project settings whether an author may approve, so approval is not blocked on it.
    mine: viewer !== "" && viewer.toLowerCase() === String(obj(view.author).username ?? "").toLowerCase(),
    fork: view.source_project_id !== view.target_project_id,
    gitlab: { base: String(refs.base_sha ?? ""), start: String(refs.start_sha ?? "") },
  };
  const threads: Thread[] = [];
  for (const t of list(nodes).map(obj)) {
    const first = obj(list(obj(t.notes).nodes)[0]);
    const author = String(obj(first.author).username ?? "");
    if (!t.resolvable || t.resolved || !first.url || author.toLowerCase() === viewer.toLowerCase()) continue;
    // A thread on no line of the diff, or on a removed one, is about the file or the whole change.
    const position = obj(first.position);
    threads.push({
      url: String(first.url),
      author,
      body: String(first.body ?? ""),
      path: String(position.newPath ?? ""),
      line: typeof position.newLine === "number" ? position.newLine : undefined,
    });
  }
  return { pr, threads: nodes ? threads : null };
}

/** Whether this is a link to a pull or merge request. */
export const isPullLink = (url: string): boolean => !!(prParts(url) ?? mrParts(url));

/** Host and project path of a pull or merge request, as in "github.com/acme/api". */
export const repoOf = (url: string): string | null => {
  const github = prParts(url);
  const gitlab = mrParts(url);
  return github ? github.slice(0, 3).join("/") : gitlab ? gitlab.slice(0, 2).join("/") : null;
};

/** The ref a forge keeps a request's commits under, also when they come from a fork. */
export const headRef = (url: string): string => {
  const github = prParts(url);
  return github ? `refs/pull/${github[3]}/head` : `refs/merge-requests/${mrParts(url)?.[2]}/head`;
};

/**
 * The pull or merge request behind a link, or of the folder's branch, and its unresolved threads from
 * other people. Null when there is none or the forge's CLI is missing or signed out. `threads` is null
 * when they could not be read, which is not the same as none.
 */
export async function loadPr(cwd: string, link?: string): Promise<Found | null> {
  if (link) return prParts(link) ? github(cwd, link) : gitlab(cwd, link);
  // Each CLI is asked about the branch: the one whose forge this is not fails at once.
  return (await github(cwd)) ?? (await gitlab(cwd));
}

export type OpenRequest = {
  url: string;
  title: string;
  /** As in "#7" or "!7". */
  ref: string;
  author: string;
  branch: string;
  head: string;
  draft: boolean;
  bot: boolean;
  fork: boolean;
  /** The signed-in user is asked to review it. */
  asked: boolean;
};
const MAX_OPEN = 100;
const OPEN = `query($owner:String!,$repo:String!){viewer{login} repository(owner:$owner,name:$repo){pullRequests(states:OPEN,first:${MAX_OPEN},orderBy:{field:CREATED_AT,direction:DESC}){nodes{
  number url title isDraft headRefName headRefOid isCrossRepository author{__typename login} reviewRequests(first:50){nodes{requestedReviewer{...on User{login}}}}}}}}`;

async function githubOpen(cwd: string, host: string, path: string): Promise<OpenRequest[] | null> {
  const [owner = "", repo = ""] = path.split("/");
  const { data } = (await json("gh", ["api", "graphql", "--hostname", host, "-f", `query=${OPEN}`, "-f", `owner=${owner}`, "-f", `repo=${repo}`], cwd)) ?? {};
  const pulls = obj(obj(obj(data).repository).pullRequests).nodes;
  if (!Array.isArray(pulls)) return null;
  const me = obj(obj(data).viewer).login;
  return pulls.map(obj).map((p) => ({
    url: String(p.url),
    title: String(p.title ?? ""),
    ref: `#${p.number}`,
    author: String(obj(p.author).login ?? ""),
    branch: String(p.headRefName ?? ""),
    head: String(p.headRefOid ?? ""),
    draft: p.isDraft === true,
    bot: obj(p.author).__typename === "Bot",
    fork: p.isCrossRepository === true,
    asked: list(obj(p.reviewRequests).nodes).some((r) => !!me && obj(obj(r).requestedReviewer).login === me),
  }));
}

async function gitlabOpen(cwd: string, host: string, path: string): Promise<OpenRequest[] | null> {
  const [me, r] = await Promise.all([
    json("glab", ["api", "--hostname", host, "user"], cwd),
    exec.run("glab", ["api", "--hostname", host, `projects/${encodeURIComponent(path)}/merge_requests?state=opened&order_by=created_at&per_page=${MAX_OPEN}`], { cwd, timeoutMs: 30_000 }).catch(() => null),
  ]);
  if (r?.code !== 0 || !r.stdout.trim().startsWith("[")) return null;
  return list(JSON.parse(r.stdout)).map(obj).map((m) => ({
    url: String(m.web_url),
    title: String(m.title ?? ""),
    ref: `!${m.iid}`,
    author: String(obj(m.author).username ?? ""),
    branch: String(m.source_branch ?? ""),
    head: String(m.sha ?? ""),
    draft: m.draft === true,
    bot: obj(m.author).bot === true,
    fork: m.source_project_id !== m.target_project_id,
    asked: list(m.reviewers).some((u) => !!me?.username && obj(u).username === me.username),
  }));
}

/** The newest open requests of a repository such as "github.com/acme/api". `complete` is false when there may be more. */
export async function openRequests(cwd: string, repo: string): Promise<{ requests: OpenRequest[]; complete: boolean }> {
  const at = repo.indexOf("/");
  const [host, path] = [repo.slice(0, at), repo.slice(at + 1)];
  const found = host === "github.com" ? await githubOpen(cwd, host, path) : ((await gitlabOpen(cwd, host, path)) ?? (host === "gitlab.com" ? null : await githubOpen(cwd, host, path)));
  if (!found) throw new Error("It could not be read. Check that gh (GitHub) or glab (GitLab) is signed in and may see it.");
  // One without a commit yet has nothing to review.
  return { requests: found.filter((r) => r.head && isPullLink(r.url)), complete: found.length < MAX_OPEN };
}

/** What auto-fix looks at. `trusted`: the author may already change the repository. */
export type Problems = {
  head: string;
  /** Some check has not finished. */
  running: boolean;
  failed: { name: string; url: string }[];
  comments: { id: string; author: string; trusted: boolean; body: string; path?: string; line?: number }[];
};

const COMMENT = "id author{login} authorAssociation body";
const GITHUB_PROBLEMS = `query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){headRefOid
  commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{...on CheckRun{name conclusion detailsUrl} ...on StatusContext{context state targetUrl}}}}}}}
  comments(last:30){nodes{${COMMENT}}} reviews(last:30){nodes{${COMMENT}}}
  reviewThreads(last:50){nodes{isResolved comments(last:5){nodes{${COMMENT} path line}}}}}}}`;
const GITLAB_PROBLEMS = `query($path: ID!, $iid: String!) { project(fullPath: $path) { mergeRequest(iid: $iid) {
  diffHeadSha headPipeline { id status }
  discussions(last: 50) { nodes { resolved notes(last: 5) { nodes { id system body author { id username } position { newPath newLine } } } } }
} } }`;

async function githubProblems(cwd: string, url: string): Promise<Problems> {
  const [host, owner, repo, number] = prParts(url) as [string, string, string, string];
  const answer = await json(
    "gh",
    ["api", "graphql", "--hostname", host, "-f", `query=${GITHUB_PROBLEMS}`, "-f", `owner=${owner}`, "-f", `repo=${repo}`, "-F", `number=${number}`],
    cwd,
  );
  const pull = obj(obj(obj(answer?.data).repository).pullRequest);
  if (!pull.headRefOid) throw new Error("GitHub could not be read.");
  const nodes = (v: unknown) => list(obj(v).nodes).map(obj);
  const contexts = nodes(obj(obj(nodes(pull.commits)[0]?.commit).statusCheckRollup).contexts);
  const result = (c: Record<string, unknown>) => String(c.conclusion ?? c.state ?? "");
  const notes = [
    ...nodes(pull.comments),
    ...nodes(pull.reviews),
    ...nodes(pull.reviewThreads)
      .filter((t) => !t.isResolved)
      .flatMap((t) => nodes(t.comments)),
  ];
  return {
    head: String(pull.headRefOid),
    running: contexts.some((c) => /^(PENDING|EXPECTED|)$/.test(result(c))),
    failed: contexts
      .filter((c) => /^(FAILURE|ERROR|TIMED_OUT|STARTUP_FAILURE)$/.test(result(c)))
      .map((c) => ({ name: String(c.name ?? c.context), url: String(c.detailsUrl ?? c.targetUrl ?? "") })),
    comments: notes.map((c) => ({
      id: String(c.id),
      author: String(obj(c.author).login ?? "someone"),
      trusted: /^(OWNER|MEMBER|COLLABORATOR)$/.test(String(c.authorAssociation)),
      body: String(c.body ?? ""),
      ...(typeof c.path === "string" ? { path: c.path } : {}),
      ...(typeof c.line === "number" ? { line: c.line } : {}),
    })),
  };
}

async function gitlabProblems(cwd: string, url: string): Promise<Problems> {
  const [host, path, iid] = mrParts(url) as [string, string, string];
  const answer = await json("glab", graphql(host, GITLAB_PROBLEMS, path, iid), cwd);
  const mr = obj(obj(obj(answer?.data).project).mergeRequest);
  if (!mr.diffHeadSha) throw new Error("GitLab could not be read.");
  const pipeline = obj(mr.headPipeline);
  const status = String(pipeline.status ?? "").toLowerCase();
  const project = `projects/${encodeURIComponent(path)}`;
  const number = (id: unknown) => String(id).split("/").at(-1);
  const api = async (what: string): Promise<unknown> => {
    const r = await exec.run("glab", ["api", "--hostname", host, `${project}/${what}`], { cwd, timeoutMs: 30_000 }).catch(() => null);
    if (r?.code !== 0) return null;
    try {
      return JSON.parse(r.stdout);
    } catch {
      return null;
    }
  };
  let failed: Problems["failed"] = [];
  if (status === "failed") {
    const jobs = await api(`pipelines/${number(pipeline.id)}/jobs?scope[]=failed&per_page=100`);
    if (!Array.isArray(jobs)) throw new Error("GitLab did not say which jobs failed.");
    failed = jobs
      .map(obj)
      .filter((job) => !job.allow_failure)
      .map((job) => ({ name: String(job.name), url: String(job.web_url ?? "") }));
  }
  const notes = list(obj(mr.discussions).nodes)
    .map(obj)
    .filter((d) => !d.resolved)
    .flatMap((d) => list(obj(d.notes).nodes).map(obj))
    .filter((n) => !n.system);
  // Developer and up can push. Someone who is not a member is a 404.
  const authors = [...new Set(notes.map((n) => String(number(obj(n.author).id))))];
  const levels = new Map(await Promise.all(authors.map(async (id) => [id, Number(obj(await api(`members/all/${id}`)).access_level ?? 0)] as const)));
  return {
    head: String(mr.diffHeadSha),
    running: status !== "" && !/^(success|skipped|failed|canceled)$/.test(status),
    failed,
    comments: notes.map((n) => {
      const position = obj(n.position);
      return {
        id: String(n.id),
        author: String(obj(n.author).username ?? "someone"),
        trusted: (levels.get(String(number(obj(n.author).id))) ?? 0) >= 30,
        body: String(n.body ?? ""),
        ...(typeof position.newPath === "string" ? { path: position.newPath } : {}),
        ...(typeof position.newLine === "number" ? { line: position.newLine } : {}),
      };
    }),
  };
}

/** Failed checks and comments, for auto-fix. It throws when they cannot be read, so silence never means "all fine". */
export const problemsOf = (cwd: string, pr: PullRequest): Promise<Problems> => (pr.gitlab ? gitlabProblems(cwd, pr.url) : githubProblems(cwd, pr.url));

/** Merges exactly the commit that was looked at. */
export async function mergePr(cwd: string, pr: PullRequest, method: "merge" | "squash" | "rebase"): Promise<void> {
  const r = pr.gitlab
    ? await (() => {
        const [host, path, iid] = mrParts(pr.url) as [string, string, string];
        return exec.run(
          "glab",
          [
            "api",
            "--hostname",
            host,
            "--method",
            "PUT",
            `projects/${encodeURIComponent(path)}/merge_requests/${iid}/merge`,
            "-f",
            `sha=${pr.headSha}`,
            "-F",
            `squash=${method === "squash"}`,
          ],
          { cwd, timeoutMs: 60_000 },
        );
      })()
    : await exec.run("gh", ["pr", "merge", pr.url, `--${method}`, "--match-head-commit", pr.headSha], { cwd, timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error(`${pr.gitlab ? "GitLab" : "GitHub"} refused to merge: ${why(r)}`);
}

/**
 * True only when the forge CLIs positively say this branch has no pull or merge request. Any other
 * failure (offline, signed out, rate limit, unknown message) is "unknown", so callers fail closed.
 */
export async function branchHasNoPr(cwd: string): Promise<boolean> {
  const said = async (cmd: string, args: string[], re: RegExp): Promise<boolean> => {
    const r = await exec.run(cmd, args, { cwd, timeoutMs: 30_000 }).catch(() => null);
    return !!r && r.code !== 0 && re.test(r.stderr);
  };
  // gh on a non-GitHub remote says it has no known host; glab then has to say the branch has no merge request.
  if (await said("gh", ["pr", "view", "--json", "number"], /no pull requests? found/i)) return true;
  return (
    (await said("gh", ["pr", "view", "--json", "number"], /point to a known GitHub host/i)) &&
    (await said("glab", ["mr", "view", "--output", "json"], /no (open )?merge requests? (found|available)/i))
  );
}

/** What was sent: the ids of the comments that went on their lines, and what failed after some went. */
export type Sent = { url: string; inline: string[]; error?: string };

/** A comment that could not go on its line, as text under the person's words. */
const listed = (c: Draft["comments"][number]): string => `\`${c.path}:${c.line}\`\n\n${c.body}`;
const text = (words: string, rest: readonly Draft["comments"][number][]): string => [words, ...rest.map(listed)].filter(Boolean).join("\n\n");
const why = (r: RunResult): string => {
  const answer = parsed(r.stdout);
  const said = [answer.message, answer.error, ...list(answer.errors)].map((e) => (typeof e === "string" ? e : String(obj(e).message ?? ""))).filter(Boolean);
  return [r.stderr.trim().split("\n")[0], ...said].filter(Boolean).join(" ") || `exit ${r.code}`;
};

async function postGithub(cwd: string, pr: PullRequest, event: ReviewEvent, draft: Draft): Promise<Sent> {
  const [host, owner, repo, number] = prParts(pr.url) as [string, string, string, string];
  const post = (body: string, comments: Draft["comments"]): Promise<RunResult> =>
    exec.run("gh", ["api", "--hostname", host, "--method", "POST", `repos/${owner}/${repo}/pulls/${number}/reviews`, "--input", "-"], {
      cwd,
      // commit_id: comments land on the commit that was reviewed, or GitHub refuses them.
      input: JSON.stringify({
        commit_id: pr.headSha,
        event,
        ...(body ? { body } : {}),
        comments: comments.map((c) => ({ path: c.path, line: c.line, side: c.side, body: c.body })),
      }),
      timeoutMs: 60_000,
    });
  let inline = draft.comments;
  let r = await post(draft.body, inline);
  // GitHub refuses a line its own diff does not show (another base branch): send the same findings as text.
  if (r.code !== 0 && inline.length > 0 && r.stderr.includes("HTTP 422")) {
    inline = [];
    r = await post(text(draft.body, draft.comments), []);
  }
  if (r.code !== 0) throw new Error(`GitHub refused the review: ${why(r)}`);
  return { url: String(parsed(r.stdout).html_url ?? pr.url), inline: inline.map((c) => c.id) };
}

/**
 * GitLab has no single review to send: the approval or the request for changes goes first (when
 * it is refused, nothing was sent), then each comment as its own thread, then the person's words.
 */
async function postGitlab(cwd: string, pr: PullRequest, event: ReviewEvent, draft: Draft): Promise<Sent> {
  const [host, path, iid] = mrParts(pr.url) as [string, string, string];
  const mr = `projects/${encodeURIComponent(path)}/merge_requests/${iid}`;
  const failed = (e: unknown): RunResult => ({ code: -1, stdout: "", stderr: e instanceof Error ? e.message : String(e) });
  const post = async (what: string, body: unknown): Promise<RunResult> =>
    exec
      .run("glab", ["api", "--hostname", host, "--method", "POST", `${mr}/${what}`, "--input", "-", "-H", "Content-Type: application/json"], {
        cwd,
        input: JSON.stringify(body),
        timeoutMs: 60_000,
      })
      .catch(failed);
  if (event === "APPROVE") {
    // sha: GitLab refuses the approval when the merge request moved past what was reviewed.
    const r = await post("approve", { sha: pr.headSha });
    if (r.code !== 0) throw new Error(`GitLab refused the approval: ${why(r)}`);
  }
  if (event === "REQUEST_CHANGES") {
    const r = await exec.run("glab", graphql(host, REQUEST_CHANGES, path, iid), { cwd, timeoutMs: 60_000 }).catch(failed);
    const answer = parsed(r.stdout);
    const errors = [...list(answer.errors), ...list(obj(obj(answer.data).mergeRequestRequestChanges).errors)];
    if (r.code !== 0 || errors.length > 0 || !obj(answer.data).mergeRequestRequestChanges)
      throw new Error(`GitLab refused the request for changes: ${why({ ...r, stdout: JSON.stringify({ errors }) })}`);
  }
  const inline: string[] = [];
  const rest: Draft["comments"] = [];
  for (const c of draft.comments) {
    // An unchanged line is named by both its numbers, an added one by the new number alone.
    const position = {
      position_type: "text",
      base_sha: pr.gitlab?.base,
      start_sha: pr.gitlab?.start,
      head_sha: pr.headSha,
      old_path: c.oldPath ?? c.path,
      new_path: c.path,
      new_line: c.line,
      ...(c.oldLine ? { old_line: c.oldLine } : {}),
    };
    const r = await post("discussions", { body: c.body, position });
    // A line the merge request's own diff does not show: that comment goes with the words below.
    if (r.code === 0) inline.push(c.id);
    else rest.push(c);
  }
  const words = text(draft.body, rest);
  if (words) {
    const r = await post("notes", { body: words });
    // What went before stays: say so, since a second approval or the same threads would be refused or doubled.
    const went = [
      event === "APPROVE" && "the approval",
      event === "REQUEST_CHANGES" && "the request for changes",
      inline.length > 0 && `${inline.length} of the comments on lines`,
    ].filter(Boolean);
    if (r.code !== 0)
      return { url: pr.url, inline, error: `GitLab refused the summary comment: ${why(r)}.${went.length > 0 ? ` Already sent: ${went.join(", ")}.` : ""}` };
  }
  return { url: pr.url, inline };
}

/** Sends a review as the signed-in user of the forge. */
export const postReview = (cwd: string, pr: PullRequest, event: ReviewEvent, draft: Draft): Promise<Sent> =>
  pr.gitlab ? postGitlab(cwd, pr, event, draft) : postGithub(cwd, pr, event, draft);
