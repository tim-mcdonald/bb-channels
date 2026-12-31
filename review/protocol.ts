// The shape of a review, read by the server and the screens. The prompts and rules around it come from orca-review.

export type Severity = "bug" | "warning" | "info";
export type FindingStatus = "open" | "fixing" | "fixed" | "dismissed";
/** What is running for a review: the first read, the re-check after a fix, or the fixing agent. */
export type Phase = "reviewing" | "rechecking" | "fixing" | "idle";

/** `lines` keep git's prefix: ' ' context, '+' added, '-' removed. */
export type Hunk = { id: string; file: string; oldStart: number; newStart: number; lines: string[] };

export type FileDiff = {
  path: string;
  status: "added" | "deleted" | "modified" | "renamed";
  from?: string;
  adds: number;
  dels: number;
  /** Hunk ids, empty when `skipped`. */
  hunks: string[];
  /** Why the file's hunks are not in the review. */
  skipped?: "binary" | "lockfile" | "large" | "unreviewed";
  /** Why a file was left unreviewed. */
  unreviewed?: string;
  /** A permission-mode change, including when it is the file's only change. */
  modeChange?: { from: string; to: string };
};

export type Group = { title: string; explanation: string; hunks: string[] };

export type RiskLevel = "low" | "medium" | "high" | "critical";
export type Risk = { level: RiskLevel; explanation: string };
/** Mechanical accounting of what the review input covered; it never trusts the model's self-report. */
export type ReviewCoverage = {
  /** Files in the diff, including skipped ones. */
  files: number;
  /** Reviewable hunks after binary/lockfile/large-file exclusion. */
  hunks: number;
  /** Hunks whose full text fit in the reviewer prompt. */
  promptHunks: number;
  /** Hunks omitted from the prompt by the diff budget; the reviewer was told to read their files itself. */
  deferredHunks: number;
  /** Hunks sent in a part of a split review whose reviewer call failed: not reviewed. */
  failedHunks?: number;
  /** Binary and lockfile diffs intentionally excluded as review input. */
  excludedFiles: number;
  /** Files skipped only because their diff is large: real review input the prompt did not cover. */
  largeFiles: number;
  /** Files git or the plugin could not collect at all: real review input the prompt did not cover. */
  unreviewedFiles: number;
  /** Files whose permission mode changed; mode metadata is shown to the reviewer even when there is no hunk. */
  modeChanges: number;
  /** Changed lines across the diff. */
  changedLines: number;
  /** Hunks the reviewer actually placed before missing ones were mechanically grouped; set after its reply. */
  modelGroupedHunks?: number;
};
/** A concrete check the reviewer believes would prove or disprove the change; it is advice, not evidence. */
export type VerificationStep = { title: string; command?: string; why: string };
/** The verification command's own result. Unlike the reviewer's opinion, this is objective evidence. */
export type VerificationRun = {
  round: number;
  command: string;
  status: "running" | "passed" | "failed" | "error";
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  exitCode?: number;
  output?: string;
  error?: string;
};

/** One thing that must be true for a task to be done, and how to see it. */
export type Check = { id: string; kind: "command" | "page" | "code"; text: string; run: string; url: string };
export type CheckResult = Check & {
  /** "blocked": it could not be carried out. "unproven": it was, and still nobody can tell. Neither is a pass. */
  status: "passed" | "failed" | "blocked" | "unproven";
  reason: string;
  output?: string;
  /** There is a picture of the page. */
  shot?: boolean;
  file?: string;
  line?: number;
};
export type Proof = {
  state: "running" | "done";
  startedAt: number;
  finishedAt?: number;
  /** Why the checks did not run. */
  note?: string;
  results: CheckResult[];
};

/** One thing that happened to a finding. */
export type FindingEvent = { round: number; at: number; what: "found" | "sent" | "open" | "fixed" | "dismissed" | "reopened" | "moved"; note?: string };

export type Finding = {
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  suggestion?: string;
  file: string;
  /** A line of the new file that is inside a hunk; absent for a whole-file finding. */
  line?: number;
  status: FindingStatus;
  /** What the reviewer said when it re-checked this finding. */
  note?: string;
  /** The named reviewer that raised it. */
  by?: string;
  /** Named reviewers that raised the same problem. */
  also?: string[];
  /** Its line is gone or reads differently since, and nobody has judged it again. */
  outdated?: boolean;
  /** Oldest first. */
  history?: FindingEvent[];
  /** Who raised it when not the reviewer: the person in the review tab, or a thread on the pull request. */
  source?: "you" | "pr";
  /** For a thread on the pull request: who wrote it, and its link. */
  author?: string;
  url?: string;
  /** Sent to the pull request in a review: never sent a second time. */
  posted?: boolean;
};

/** The workspace's GitHub pull request or GitLab merge request, as last read. */
export type PullRequest = {
  number: number;
  title: string;
  url: string;
  state: "open" | "draft" | "merged" | "closed";
  author: string;
  /** The branch it merges into. */
  base: string;
  /** The branch it comes from. */
  head: string;
  /** Whether the forge would merge it now. */
  mergeable: "yes" | "conflicts" | "blocked" | "unknown";
  headSha: string;
  decision: "approved" | "changes_requested" | "review_required" | "";
  checks: { passing: number; failing: number; pending: number };
  /** The signed-in GitHub user wrote it: GitHub takes only a comment review from them. */
  mine: boolean;
  /** It comes from another repository. */
  fork?: boolean;
  /** A GitLab merge request: its other two diff refs (the third is `headSha`), which a comment on a line names. */
  gitlab?: { base: string; start: string };
};
export type Answer = { id: string; question: string; findingId?: string; hunkId?: string; answer?: string; error?: string };
export type ReviewEvent = "COMMENT" | "APPROVE" | "REQUEST_CHANGES";

export type Review = {
  branch: string;
  base: string;
  baseSha: string;
  headSha: string;
  /** Uncommitted changes were part of the diff. */
  dirty: boolean;
  /** The workspace's HEAD when last looked at: not `headSha` once commits landed after the review. */
  headNow?: string;
  pr?: PullRequest;
  state: "reviewing" | "ready" | "error";
  error?: string;
  startedAt: number;
  finishedAt?: number;
  /** How many times this branch has been reviewed. */
  round: number;
  summary: string;
  files: FileDiff[];
  hunks: Hunk[];
  /** The diff in reading order; every hunk is in exactly one group. */
  groups: Group[];
  findings: Finding[];
  /** The reviewer's merge-risk judgment, when it gave one. */
  risk?: Risk;
  /** Mechanical coverage of the review input and output grouping. */
  coverage?: ReviewCoverage;
  /** The named reviewers that read it too: how many findings each added, or why it could not. */
  readers?: { name: string; found?: number; error?: string }[];
  /** What the reviewer thinks should be run or inspected before trusting the change. */
  verificationPlan?: VerificationStep[];
  /** The configured verification command's latest run for this review round. */
  verification?: VerificationRun;
  /** What showed that the task is done, or not. */
  proof?: Proof;
  /** The agent fixing findings now; cleared when it finishes and the re-check starts. */
  fix?: { ids: string[]; round: number; startedAt: number };
  /** Questions about the change and what the reviewer answered, oldest first. */
  answers?: Answer[];
  nextFinding: number;
};

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;
