import { expect, test } from "vitest";
import type { Finding, FileDiff, PullRequest, Review } from "./protocol";
import { judge } from "./risk";

const file = (path: string, patch: Partial<FileDiff> = {}): FileDiff => ({ path, status: "modified", adds: 1, dels: 1, hunks: [], ...patch });
const pr: PullRequest = {
  number: 1, title: "T", url: "https://github.com/a/b/pull/1", state: "open", author: "ann", base: "main", head: "x", mergeable: "yes",
  headSha: "s1", decision: "", checks: { passing: 1, failing: 0, pending: 0 }, mine: false,
};
const bug: Finding = { id: "F1", severity: "bug", title: "B", detail: "D", file: "src/a.ts", status: "open" };
const clean = (patch: Partial<Review> = {}): Review => ({
  branch: "x", base: "main", baseSha: "s0", headSha: "s1", state: "ready", startedAt: 1, round: 1, dirty: false, summary: "", files: [file("src/a.ts")],
  hunks: [], groups: [], findings: [], nextFinding: 1, risk: { level: "low", explanation: "" }, pr, ...patch,
});

test("a small clean change stays low and would be approved", () => {
  expect(judge(clean())).toEqual({ level: "low", reasons: [], wouldApprove: true });
  const names = ["src/author.ts", "src/authors/list.ts", "src/design.ts", "docs/migrating.md", "src/dockerView.ts"];
  expect(judge(clean({ files: names.map((n) => file(n)) })).reasons).toEqual([]);
});

test.each([
  ["Sign-in", { files: [file("src/auth/token.ts")] }],
  ["Sign-in", { files: [file("src/authService.ts")] }],
  ["Sign-in", { files: [file("app/sign-in.tsx")] }],
  ["secrets", { files: [file(".env", { skipped: "unreviewed" })] }],
  ["secrets", { files: [file("src/a.ts", { status: "renamed", from: "deploy/server.pem" })] }],
  ["Data migration", { files: [file("db/migrations/002_add.ts")] }],
  ["Data migration", { files: [file("db/schema.rb")] }],
  ["Infrastructure", { files: [file("terraform/main.tf")] }],
  ["Infrastructure", { files: [file("Dockerfile")] }],
  ["Infrastructure", { files: [file("docker-compose.yml")] }],
  ["Build or CI", { files: [file(".github/workflows/test.yml")] }],
  ["Build or CI", { files: [file("package.json")] }],
  ["Build or CI", { files: [file("web/vite.config.ts")] }],
  ["Agent settings", { files: [file("CLAUDE.md")] }],
  ["Agent settings", { files: [file(".claude/settings.json")] }],
  ["Lock file", { files: [file("package-lock.json", { skipped: "lockfile" })] }],
  ["Big change", { files: [file("src/a.ts", { adds: 401, dels: 0 })] }],
  ["Big change", { files: Array.from({ length: 21 }, (_, n) => file(`src/a${n}.ts`)) }],
  ["Checks are failing", { pr: { ...pr, checks: { passing: 0, failing: 1, pending: 0 } } }],
  ["Checks are failing", { verification: { round: 1, command: "t", status: "failed" as const, startedAt: 1 } }],
  ["Checks are failing", { proof: { state: "done" as const, startedAt: 1, results: [{ id: "C1", kind: "code" as const, text: "t", run: "", url: "", status: "failed" as const, reason: "" }] } }],
  ["fork", { pr: { ...pr, fork: true } }],
  ["still open", { findings: [bug] }],
  ["Not all of it", { coverage: { files: 1, hunks: 1, promptHunks: 0, deferredHunks: 1, excludedFiles: 0, largeFiles: 0, unreviewedFiles: 0, modeChanges: 0, changedLines: 2 } }],
  ["gave no risk", { risk: undefined }],
])("never low: %s", (why, patch) => {
  const found = judge(clean(patch));
  expect(found).toMatchObject({ level: "medium", wouldApprove: false });
  expect(found.reasons).toEqual([expect.stringContaining(why)]);
});

test("the model's higher level stays", () => {
  for (const level of ["high", "critical"] as const) {
    expect(judge(clean({ risk: { level, explanation: "" } })).level).toBe(level);
    expect(judge(clean({ risk: { level, explanation: "" }, findings: [bug] })).level).toBe(level);
  }
});

test("the model's own reason comes first when it is above low", () => {
  const risk = { level: "high" as const, explanation: "Changes how money is rounded." };
  expect(judge(clean({ risk }))).toMatchObject({ level: "high", reasons: [risk.explanation] });
  expect(judge(clean({ risk, findings: [bug] })).reasons).toEqual([risk.explanation, "Bugs or warnings are still open"]);
  expect(judge(clean({ risk: { level: "low", explanation: "Small." } })).reasons).toEqual([]);
});

test("unfinished checks are not a pass, and leave the level alone", () => {
  const run = { round: 1, command: "t", startedAt: 1 };
  const proof = { state: "done" as const, startedAt: 1, results: [] };
  const result = { id: "C1", kind: "code" as const, text: "t", run: "", url: "", reason: "" };
  const no: Partial<Review>[] = [
    { pr: { ...pr, checks: { passing: 0, failing: 0, pending: 1 } } },
    { verification: { ...run, status: "running" } },
    { proof: { ...proof, state: "running" } },
    { proof: { ...proof, note: "Not agreed." } },
    { proof: { ...proof, results: [{ ...result, status: "blocked" }] } },
    { proof: { ...proof, results: [{ ...result, status: "unproven" }] } },
  ];
  for (const patch of no) expect(judge(clean(patch))).toMatchObject({ level: "low", wouldApprove: false });
  expect(judge(clean({ verification: { ...run, status: "passed" }, proof: { ...proof, results: [{ ...result, status: "passed" }] } })).wouldApprove).toBe(true);
});

test("only a ready, open, current review without conflicts would be approved", () => {
  const no: Partial<Review>[] = [
    { state: "reviewing" }, { pr: { ...pr, state: "draft" } }, { pr: { ...pr, state: "merged" } }, { pr: { ...pr, state: "closed" } },
    { pr: { ...pr, mergeable: "conflicts" } }, { headNow: "s2" }, { risk: { level: "medium", explanation: "" } },
  ];
  expect(no.map((patch) => judge(clean(patch)).wouldApprove)).toEqual(no.map(() => false));
  expect(judge(clean({ pr: undefined, headNow: "s1" })).wouldApprove).toBe(true);
});
