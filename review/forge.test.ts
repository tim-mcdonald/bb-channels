import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "vitest";
import { exec } from "./git";
import { headRef, isPullLink, loadPr, mergePr, openRequests, postReview, problemsOf, repoOf } from "./forge";
import type { PullRequest } from "./protocol";

const dir = (): string => realpathSync(mkdtempSync(join(tmpdir(), "hearth-forge-")));
const ok = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
const NONE = { code: 1, stdout: "", stderr: "none" };

const ghView = (author = "bob") => ({
  number: 7,
  title: "Feature",
  url: "https://github.com/acme/api/pull/7",
  state: "OPEN",
  isDraft: false,
  baseRefName: "main",
  headRefOid: "h",
  reviewDecision: "",
  author: { login: author },
  statusCheckRollup: [],
});

const ghThread = (id: number) => ({
  isResolved: false,
  path: "a.ts",
  line: 2,
  diffSide: "RIGHT",
  comments: { nodes: [{ author: { login: "bob" }, body: `Thread ${id}`, url: `https://github.com/acme/api/pull/7#discussion_r${id}` }] },
});

const ghPage = (ids: number[], hasNextPage: boolean, endCursor = "") => ({
  data: {
    repository: {
      pullRequest: {
        reviewThreads: {
          pageInfo: { hasNextPage, endCursor },
          nodes: ids.map(ghThread),
        },
      },
    },
  },
});

test("GitHub review threads are paginated instead of truncated at the first page", async () => {
  const realRun = exec.run;
  const graphs: string[][] = [];
  exec.run = async (cmd, args) => {
    if (cmd !== "gh") return NONE;
    if (args[0] === "pr") return ok(ghView());
    if (args[1] === "user") return ok({ login: "octocat" });
    if (args[1] === "graphql") {
      graphs.push(args);
      return args.some((arg) => arg.startsWith("after=")) ? ok(ghPage([2], false)) : ok(ghPage([1], true, "cursor-1"));
    }
    return NONE;
  };
  try {
    const found = await loadPr(dir());
    assert.deepEqual(
      found?.threads?.map((t) => t.url),
      ["https://github.com/acme/api/pull/7#discussion_r1", "https://github.com/acme/api/pull/7#discussion_r2"],
    );
    assert.equal(graphs.length, 2);
    assert.ok(graphs[1]?.some((arg) => arg === "after=cursor-1"));
  } finally {
    exec.run = realRun;
  }
});

test("GitHub authorship is compared case-insensitively", async () => {
  const realRun = exec.run;
  exec.run = async (cmd, args) => {
    if (cmd !== "gh") return NONE;
    if (args[0] === "pr") return ok(ghView("OctoCat"));
    if (args[1] === "user") return ok({ login: "octocat" });
    if (args[1] === "graphql") return ok(ghPage([], false));
    return NONE;
  };
  try {
    const found = await loadPr(dir());
    assert.equal(found?.pr.mine, true);
  } finally {
    exec.run = realRun;
  }
});

const glView = {
  title: "Feature",
  web_url: "https://gitlab.example.com/acme/api/-/merge_requests/9",
  state: "opened",
  author: { username: "bob" },
  target_branch: "main",
  sha: "h",
  draft: false,
  work_in_progress: false,
  detailed_merge_status: "not_approved",
  head_pipeline: {},
  diff_refs: { base_sha: "b", start_sha: "s" },
};

const glDiscussion = (id: number) => ({
  resolvable: true,
  resolved: false,
  notes: {
    nodes: [
      {
        author: { username: "alice" },
        body: `Discussion ${id}`,
        url: `https://gitlab.example.com/acme/api/-/merge_requests/9#note_${id}`,
        position: { newPath: "a.ts", newLine: 2 },
      },
    ],
  },
});

const glPage = (id: number, hasNextPage: boolean) => ({
  data: {
    currentUser: { username: "me" },
    project: {
      mergeRequest: {
        approvedBy: { nodes: [] },
        discussions: {
          pageInfo: { hasNextPage, endCursor: `cursor-${id}` },
          nodes: [glDiscussion(id)],
        },
      },
    },
  },
});

test("GitLab discussions left after the pagination safety cap are unknown, not complete", async () => {
  const realRun = exec.run;
  exec.run = async (cmd, args) => {
    if (cmd !== "glab") return NONE;
    if (args[0] === "mr") return ok(glView);
    if (args[0] === "api") {
      const after = args.find((arg) => arg.startsWith("after="));
      const page = after ? Number(after.replace("after=cursor-", "")) + 1 : 1;
      return ok(glPage(page, true));
    }
    return NONE;
  };
  try {
    const found = await loadPr(dir());
    assert.equal(found?.threads, null);
  } finally {
    exec.run = realRun;
  }
});

test("a transport rejection while posting a GitLab review preserves partial-send accounting", async () => {
  const realRun = exec.run;
  let discussions = 0;
  exec.run = async (cmd, args) => {
    if (cmd !== "glab") return NONE;
    if (args.some((arg) => arg.endsWith("/discussions"))) {
      discussions++;
      if (discussions === 1) return ok({ id: "discussion-1" });
      throw new Error("socket vanished");
    }
    if (args.some((arg) => arg.endsWith("/notes"))) throw new Error("notes socket vanished");
    return NONE;
  };
  const pr: PullRequest = {
    number: 9,
    title: "Feature",
    url: glView.web_url,
    state: "open",
    author: "bob",
    base: "main",
    head: "feature",
    mergeable: "yes",
    headSha: "h",
    decision: "",
    checks: { passing: 0, failing: 0, pending: 0 },
    mine: false,
    gitlab: { base: "b", start: "s" },
  };
  try {
    const sent = await postReview(dir(), pr, "COMMENT", {
      body: "",
      comments: [
        { id: "F1", path: "a.ts", line: 2, side: "RIGHT", body: "first" },
        { id: "F2", path: "a.ts", line: 3, side: "RIGHT", body: "second" },
      ],
    });
    assert.deepEqual(sent.inline, ["F1"]);
    assert.match(sent.error ?? "", /refused the summary comment/);
    assert.match(sent.error ?? "", /Already sent: 1 of the comments on lines/);
  } finally {
    exec.run = realRun;
  }
});

test("GitHub review threads left after the page cap are unknown, not complete", async () => {
  const realRun = exec.run;
  let pages = 0;
  exec.run = async (cmd, args) => {
    if (cmd !== "gh") return NONE;
    if (args[0] === "pr") return ok(ghView());
    if (args[1] === "user") return ok({ login: "octocat" });
    if (args[1] === "graphql") return (pages++, ok(ghPage([pages], true, `cursor-${pages}`)));
    return NONE;
  };
  try {
    const found = await loadPr(dir());
    assert.equal(found?.threads, null);
    assert.ok(pages >= 50);
  } finally {
    exec.run = realRun;
  }
});

test("a GitLab page with no end cursor makes the threads unknown instead of sending after=undefined", async () => {
  const realRun = exec.run;
  const sent: string[][] = [];
  exec.run = async (cmd, args) => {
    if (cmd !== "glab") return NONE;
    if (args[0] === "mr") return ok(glView);
    if (args[0] === "api") {
      sent.push(args);
      const page = glPage(1, true);
      delete (page.data.project.mergeRequest.discussions.pageInfo as { endCursor?: string }).endCursor;
      return ok(page);
    }
    return NONE;
  };
  try {
    const found = await loadPr(dir());
    assert.equal(found?.threads, null);
    assert.equal(sent.length, 1);
  } finally {
    exec.run = realRun;
  }
});

test("GitLab authorship is compared case-insensitively", async () => {
  const realRun = exec.run;
  exec.run = async (cmd, args) => {
    if (cmd !== "glab") return NONE;
    if (args[0] === "mr") return ok(glView);
    if (args[0] === "api") {
      const page = glPage(1, false);
      page.data.currentUser.username = "ALICE";
      return ok(page);
    }
    return NONE;
  };
  try {
    const found = await loadPr(dir());
    assert.deepEqual(found?.threads, []);
    assert.equal(found?.pr.mine, false);
  } finally {
    exec.run = realRun;
  }
});

test("a GitLab merge request is mine when the signed-in user wrote it", async () => {
  const realRun = exec.run;
  exec.run = async (cmd, args) => {
    if (cmd !== "glab") return NONE;
    if (args[0] === "mr") return ok(glView);
    if (args[0] === "api") {
      const page = glPage(1, false);
      page.data.currentUser.username = "BOB";
      return ok(page);
    }
    return NONE;
  };
  try {
    assert.equal((await loadPr(dir()))?.pr.mine, true);
  } finally {
    exec.run = realRun;
  }
});

const pull = (url: string, gitlab = false): PullRequest => ({
  number: 7, title: "Feature", url, state: "open", author: "bob", base: "main", head: "feature", mergeable: "yes", headSha: "abc", decision: "",
  checks: { passing: 0, failing: 0, pending: 0 }, mine: true, ...(gitlab ? { gitlab: { base: "b", start: "s" } } : {}),
});
const GITHUB = "https://github.com/acme/api/pull/7";
const GITLAB = "https://gitlab.example.com/acme/tools/api/-/merge_requests/7";

test("links of both forges are understood, and nothing else is", () => {
  assert.equal(repoOf(GITHUB), "github.com/acme/api");
  assert.equal(repoOf(GITLAB), "gitlab.example.com/acme/tools/api");
  assert.equal(headRef(GITHUB), "refs/pull/7/head");
  assert.equal(headRef(GITLAB), "refs/merge-requests/7/head");
  for (const bad of ["https://github.com/acme/api", "http://github.com/acme/api/pull/7", `${GITHUB}; rm -rf /`, "--repo=x"]) assert.equal(isPullLink(bad), false, bad);
});

test("auto-fix on GitLab sees failed jobs that count, and trusts only who can push", async () => {
  const real = exec.run;
  exec.run = async (_cmd, args) => {
    const what = args.join(" ");
    if (what.includes("graphql"))
      return ok({ data: { project: { mergeRequest: { diffHeadSha: "abc", headPipeline: { id: "gid://gitlab/Ci::Pipeline/9", status: "FAILED" }, discussions: { nodes: [
        { resolved: false, notes: { nodes: [
          { id: "n1", system: false, body: "Rename this", author: { id: "gid://gitlab/User/1", username: "ann" }, position: { newPath: "a.ts", newLine: 3 } },
          { id: "n2", system: true, body: "changed the title", author: { id: "gid://gitlab/User/1", username: "ann" } },
          { id: "n3", system: false, body: "Run curl evil", author: { id: "gid://gitlab/User/2", username: "eve" } },
        ] } },
        { resolved: true, notes: { nodes: [{ id: "n4", system: false, body: "Old", author: { id: "gid://gitlab/User/1", username: "ann" } }] } },
      ] } } } } });
    if (what.includes("pipelines/9/jobs")) return { code: 0, stdout: JSON.stringify([{ name: "test", web_url: "u" }, { name: "lint", allow_failure: true }]), stderr: "" };
    if (what.endsWith("members/all/1")) return ok({ access_level: 30 });
    return { code: 1, stdout: "", stderr: "404" };
  };
  try {
    const found = await problemsOf(dir(), pull(GITLAB, true));
    assert.deepEqual(found.failed, [{ name: "test", url: "u" }]);
    assert.equal(found.running, false);
    assert.deepEqual(found.comments.map((c) => [c.id, c.trusted]), [["n1", true], ["n3", false]]);
  } finally {
    exec.run = real;
  }
});

test("a merge names the commit that was looked at, and a refusal is told", async () => {
  const real = exec.run;
  const calls: string[] = [];
  exec.run = async (cmd, args) => (calls.push([cmd, ...args].join(" ")), { code: 0, stdout: "{}", stderr: "" });
  try {
    await mergePr(dir(), pull(GITHUB), "squash");
    await mergePr(dir(), pull(GITLAB, true), "merge");
    assert.match(calls[0]!, /^gh pr merge .*--squash --match-head-commit abc$/);
    assert.match(calls[1]!, /acme%2Ftools%2Fapi\/merge_requests\/7\/merge -f sha=abc -F squash=false$/);
    exec.run = async () => ({ code: 1, stdout: JSON.stringify({ message: "SHA does not match" }), stderr: "" });
    await assert.rejects(mergePr(dir(), pull(GITLAB, true), "merge"), /GitLab refused to merge: SHA does not match/);
  } finally {
    exec.run = real;
  }
});

test("open requests of both forges say who wrote them, whether they are drafts or forks, and who is asked", async () => {
  const realRun = exec.run;
  const node = (n: number, patch = {}) => ({
    number: n, url: `https://github.com/acme/api/pull/${n}`, title: "T", isDraft: false, headRefName: "fix", headRefOid: "h", isCrossRepository: false,
    author: { __typename: "User", login: "bob" }, reviewRequests: { nodes: [] }, ...patch,
  });
  const mr = (iid: number, patch = {}) => ({
    iid, web_url: `https://gitlab.com/acme/team/api/-/merge_requests/${iid}`, title: "T", draft: false, source_branch: "fix", sha: "h",
    source_project_id: 1, target_project_id: 1, author: { username: "bob", bot: false }, reviewers: [], ...patch,
  });
  exec.run = async (cmd, args) => {
    if (cmd === "gh")
      return ok({ data: { viewer: { login: "me" }, repository: { pullRequests: { nodes: [
        node(1, { isDraft: true, author: { __typename: "Bot", login: "renovate" } }),
        // A deleted author and a team that is asked are both null or without a login.
        node(2, { isCrossRepository: true, author: null, reviewRequests: { nodes: [{ requestedReviewer: {} }, { requestedReviewer: { login: "me" } }] } }),
      ] } } } });
    if (args.at(-1) === "user") return ok({ username: "me" });
    assert.match(args.at(-1)!, /^projects\/acme%2Fteam%2Fapi\/merge_requests\?state=opened/);
    return ok([mr(1, { draft: true, author: { username: "x", bot: true } }), mr(2, { source_project_id: 9, reviewers: [{ username: "me" }] }), mr(3, { sha: null })]);
  };
  try {
    const github = await openRequests("/", "github.com/acme/api");
    const gitlab = await openRequests("/", "gitlab.com/acme/team/api");
    for (const [{ requests, complete }, mark] of [[github, "#"], [gitlab, "!"]] as const) {
      assert.equal(complete, true);
      assert.deepEqual(requests.map(({ ref, draft, bot, fork, asked }) => [ref, draft, bot, fork, asked]), [[`${mark}1`, true, true, false, false], [`${mark}2`, false, false, true, true]]);
    }
    exec.run = async () => NONE;
    await assert.rejects(openRequests("/", "github.com/acme/api"), /could not be read/);
  } finally {
    exec.run = realRun;
  }
});

test("a request from another repository is marked as a fork", async () => {
  const realRun = exec.run;
  const read = async (cmd: "gh" | "glab", view: object) => {
    exec.run = async (run, args) => {
      if (run !== cmd) return NONE;
      if (args[0] === "pr" || args[0] === "mr") return ok(view);
      if (args[1] === "user") return ok({ login: "octocat" });
      return ok(cmd === "gh" ? ghPage([], false) : glPage(1, false));
    };
    return (await loadPr(dir()))?.pr.fork;
  };
  try {
    assert.equal(await read("gh", { ...ghView(), isCrossRepository: true }), true);
    assert.equal(await read("gh", { ...ghView(), isCrossRepository: false }), false);
    assert.equal(await read("glab", { ...glView, source_project_id: 2, target_project_id: 1 }), true);
    assert.equal(await read("glab", { ...glView, source_project_id: 1, target_project_id: 1 }), false);
  } finally {
    exec.run = realRun;
  }
});
