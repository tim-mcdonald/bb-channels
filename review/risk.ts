// The lowest risk a review can have, by fixed rules. The model's judgment can only be raised by them.
import { LOCKFILE } from "./diff";
import { coverageGaps, fixTargets } from "./guide";
import type { Review, RiskLevel } from "./protocol";
import { credentialPath } from "./sensitive";

export const RESTARTED = "bb restarted meanwhile.";
export const failedCheck = (doc: Review) =>
  (doc.verification?.round === doc.round && ["failed", "error"].includes(doc.verification.status) && doc.verification.error !== RESTARTED) || !!doc.proof?.results.some((r) => r.status === "failed");

/** A change bigger than this is never low. */
const MAX_LINES = 400;
const MAX_FILES = 20;

type Path = { full: string; dirs: string[]; name: string; /** Each part of the path, cut into its words. */ words: string[] };
function cut(full: string): Path {
  const parts = full.split("/");
  const name = parts.at(-1)!.toLowerCase();
  const stems = [...parts.slice(0, -1), parts.at(-1)!.replace(/(?<=.)\.[^.]*$/, "")];
  // Whole words, so "author.ts" is not sign-in code. A part is also read in one piece, for "sign-in".
  const words = stems.flatMap((part) => [
    ...part.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/),
    part.toLowerCase().replace(/[^a-z0-9]/g, ""),
  ]);
  return { full, dirs: parts.slice(0, -1).map((d) => d.toLowerCase()), name, words };
}

const has = (list: string, value: string) => list.split(" ").includes(value);
const inside = (path: Path, list: string) => path.dirs.some((d) => has(list, d));

const KINDS: [string, (path: Path) => boolean][] = [
  ["Sign-in or access code", (p) => p.words.some((w) => has("auth authn authz authentication authorization oauth oauth2 sso saml jwt login logout signin signup session sessions password passwords permission permissions rbac acl", w))],
  ["A file that can hold secrets", (p) => credentialPath(p.full)],
  ["Data migration or schema", (p) => inside(p, "migrations migration migrate") || /\.(sql|prisma)$/.test(p.name) || /^schema\.[a-z]+$/.test(p.name)],
  ["Infrastructure", (p) => inside(p, "terraform helm charts k8s kubernetes kustomize manifests") || /\.(tf|tfvars|hcl|dockerfile)$|^dockerfile(\..+)?$|^(docker-)?compose([.-].+)?\.ya?ml$|^(chart|values|kustomization)([.-].+)?\.ya?ml$/.test(p.name)],
  ["Build or CI settings", (p) => inside(p, ".github .gitlab .circleci .husky") || /^(\.gitlab-ci\.yml|package\.json|makefile|jenkinsfile|pyproject\.toml|setup\.py|cargo\.toml|go\.mod|gemfile|pom\.xml|build\.gradle(\.kts)?|[tj]sconfig.*\.json|.+\.config\.[cm]?[jt]s)$/.test(p.name)],
  ["Agent settings", (p) => inside(p, ".claude .cursor .pi .codex") || has("claude.md claude.local.md agents.md .mcp.json .reviewloop.md", p.name)],
  ["Lock file", (p) => LOCKFILE.test(p.full)],
];

const LEVELS: RiskLevel[] = ["low", "medium", "high", "critical"];

export function judge(doc: Review): { level: RiskLevel; reasons: string[]; wouldApprove: boolean } {
  // A moved file counts under its old name too, and so does one left out of the diff.
  const paths = doc.files.flatMap((f) => (f.from ? [f.path, f.from] : [f.path])).map(cut);
  const reasons = KINDS.flatMap(([why, is]) => {
    const found = paths.find(is);
    return found ? [`${why}: ${found.full}`] : [];
  });
  const lines = doc.files.reduce((sum, f) => sum + f.adds + f.dels, 0);
  if (lines > MAX_LINES || doc.files.length > MAX_FILES) reasons.push(`Big change: ${lines} lines in ${doc.files.length} files`);
  if (failedCheck(doc) || doc.pr?.checks.failing) reasons.push("Checks are failing");
  if (doc.pr?.fork) reasons.push("Comes from a fork");
  if (doc.fix || fixTargets(doc).length) reasons.push("Bugs or warnings are still open");
  if (coverageGaps(doc.coverage).length) reasons.push("Not all of it was reviewed");
  if (!doc.risk) reasons.push("The reviewer gave no risk");
  const model = doc.risk?.level ?? "low";
  const level = reasons.length && LEVELS.indexOf(model) < 1 ? "medium" : model;
  // Its own judgment above low is a reason too, and the first one.
  if (model !== "low" && doc.risk?.explanation) reasons.unshift(doc.risk.explanation);
  // A check that has not passed yet, or never could, is not a pass.
  const unfinished =
    !!doc.pr?.checks.pending ||
    (doc.verification?.round === doc.round && doc.verification.status !== "passed") ||
    (!!doc.proof && (doc.proof.state !== "done" || !!doc.proof.note || doc.proof.results.some((r) => r.status !== "passed")));
  const wouldApprove =
    doc.state === "ready" && level === "low" && !unfinished && (!doc.pr || (doc.pr.state === "open" && doc.pr.mergeable !== "conflicts")) && (!doc.headNow || doc.headNow === doc.headSha);
  return { level, reasons, wouldApprove };
}
