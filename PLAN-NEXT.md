# Plan: work that proves itself

Follows PLAN.md and PLAN-SUITE.md, whose ground rules still apply. Goal: keep what people love about T3 Code, Devin and the other coding agents, join it up, and need as few clicks as possible. Every part is one pull request that works and is tested on its own.

Written 2026-12-31 from the products' own docs, T3 Code's source at `dc645127`, and comments of people who use them. Those comments are single voices, so they count as warnings and not as proof.

## How it fits together

1. A request or a task comes in by itself, or from a suggestion.
2. It agrees on what "done" means before work starts.
3. Hearth, not the agent, collects the proof.
4. Lists and reviews show what needs a decision, with its risk and proof.
5. The user decides. Hearth never merges and never approves in the user's name.

## Rules for all parts

- **A new feature goes on a page people already know,** unless it has no natural home.
- **Nothing outsiders write starts work.** An issue or comment by a stranger can become a suggestion, never a running task.
- **Nothing is sent without a press.** Reviews and approvals go out under the user's name.
- **Everything automatic has a limit and a reason.** It is off at first, counts against a daily limit, obeys "Pause all", and says why it skipped something.
- **The agent does not change how it is judged.** Rules and checks are read from the base branch, and changes to tests or check settings are pointed out.

## Parts, in order

### 1. Automatic reviews (done)

Switch on a repository and its new requests are reviewed. See "Automatic reviews" in DECISIONS.md.

- **Works elsewhere:** reviewing only what changed after a push, a pause on busy requests, remembering what was dismissed.
- **Does not:** Copilot users call re-reviews that repeat rejected findings "effectively unusable". Others complain about noise, reviews after a mere merge of the base branch, and the bill.
- **Left out:** a confidence score, comments posted by themselves.

### 2. Proof of done (done)

- The "Done when" of a coding task becomes a short list of checks, each a command, a page to look at, or something to read in the code. It is frozen when work starts, and the user can edit it.
- Hearth runs the commands and takes the screenshots, and keeps them outside the worktree. A fresh reviewer then sees the list, the change and the proof, not what the agent said about it.
- Each check is passed, failed, blocked or not proven. Missing proof is never a pass. New commits make old proof stale.
- It joins Ship's loop: at most 3 rounds, only failed checks go back, then the user is asked.
- **Why this way:** Cursor lets the agent attach its own recordings, and users report missing and broken ones. In Factory's own example checking took 37% of the time, so small tasks get only the commands.
- **Tried:** bb can only take a picture of a page while its desktop app is open, so Hearth starts Chrome in the background itself.
- **Left out for now:** clicking through a page, and recordings. A picture of one page is what could be made reliable.

### 3. Findings that keep their history, and named reviewers (done)

- Findings show as open, being fixed, fixed, dismissed or outdated, across rounds. Moved code is shown as moved.
- Reviewers with a name and their own rules, such as security or database, for chosen paths.

### 4. Risk labels (this branch)

- A task that waits for review and every review on the Reviews page show their risk.
- Fixed rules set the lowest possible risk and the model can only raise it. Never low: sign-in, secrets, data migrations, infrastructure, build and agent settings, lock files, big changes, failing checks, forks.
- Hearth notes what it would have approved next to what the user did. The number to watch is "low risk, but you asked for changes".
- **Left out:** an inbox page, which repeated Tasks. Real approvals: one under the user's name can set off an automatic merge.

### 5. Keep going

- **Steer or queue** a message while the agent works. bb supports both. Waiting messages are joined, because T3 Code ran old orders one by one.
- **Usage, context and cost per task.** bb reports tokens and limits. T3 Code has no cost per task.
- **Resume when a limit resets,** once, unless the task was closed, waits for an answer or the reset was over a day ago.
- **Go back to an earlier message,** through bb's own message editing. Hearth builds no snapshots of its own: in T3 Code that part broke most.
- **Hand a task to the other agent** with a capped summary, the changed files and the open steps.

### 6. Outcomes

- A goal with a command that measures it, a starting value, a target, and a limit. The user agrees twice: to the measurement, then to target and limit.
- Hearth measures several times from a pinned copy the agent cannot change. A gain smaller than the usual spread does not count: in one public experiment 3.5% shrank to between 0.75% and 1.56%.
- Each try is a normal task with proof of done. The gain counts only when measured again after the user merged. It stops after 3 tries without progress.

### 7. Suggested tasks

- From issues assigned to the user, failed checks on the main branch, review comments and TODOs, each switched on per repository.
- Compared with open requests and tasks first. Few at a time, and they expire. A dismissed one stays dismissed.
- **Left out:** agents that look for "something to improve". One repository got four pull requests with the same title from Jules, all closed.

### 8. Playbooks

- "Save as playbook" on a finished task drafts a skill with inputs, steps and points where it asks. Results are kept per step, so a restart goes on from there.
- **Left out:** a language of our own, a marketplace.

### 9. Several repositories in one task

- A worktree and a request per repository, linked, with a suggested merge order.
- **Left out:** merging them together, rebasing stacks ourselves.

### 10. Race and code map

Last, because opinions are the most mixed.

- **Race:** two agents by default, the project's checks run on both, the user picks. No automatic winner.
- **Code map:** for one question or one change. Hearth checks that every file and line in it exists, and marks it old when they change. No wiki of the whole repository.
