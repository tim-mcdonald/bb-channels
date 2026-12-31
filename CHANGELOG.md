# Changelog

What changed for people who use Hearth. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org).

## [Unreleased]

### Added

- A task whose chat hit a usage limit, and that bb will try again, says **Continues at** with the time instead of Failed, and is not counted as waiting for you. A channel's chat does the same. Hearth does not message it again or give up on its Ship, fixes or schedules meanwhile. Canceling the task also removes the planned retry.
- Hand a task to the other agent: a task's **...** menu has **Hand over to Pi** or **Hand over to Claude**. The other agent starts in the same folder with the task, its steps, the last summary, the changed files and the end of the old chat. The old chat stays, as a link on the task. Nothing is handed over by itself.
- Risk labels: a coding task that waits for your review shows **Low**, **Medium**, **High** or **Critical risk**, in the task list and on its page, and so do the reviews on the **Reviews** page. Fixed rules set the lowest it can be: sign-in, secrets, data migrations, infrastructure, build and agent settings, lock files, big changes, failing checks, forks and open findings are never low. The reviewer can only raise it, and the review says why.
- Hearth notes which changes it would have approved, and the **Reviews** page shows how often you asked for changes in those. It never approves or merges by itself.
- A review that failed and that you have not seen is counted on **Reviews** too. bb's sidebar number now includes new and failed reviews.
- Proof of done: a coding task's Changes has a new part, **Done when**. The reviewer turns what you asked for into a few checks: a command, a picture of a page in the running app, or something to read in the code. Hearth carries them out and shows for each whether it is proven, with the output, the picture or the line. What could not be checked never counts as proven. You can change the checks, and the agent that does the work cannot.
- A channel's Settings has a new switch, **Prove that tasks are done**, off at first. Each new coding task then gets checks, and its work is reviewed and checked when the agent hands it in. You agree to the checks before they run, unless the channel has full access.
- **Ship** sends failed checks back to the agent, and stops when a check could not be proven.
- Named reviewers: under **Reviews**, add a reviewer such as Security or Database with its own rules and its own files. It reads beside the main reviewer, and its findings carry its name.
- A finding keeps its **History**: when it was found, sent to the agent, still open, fixed, dismissed or opened again. It follows its line when code moves, also to another file, and is marked outdated when the code it was about is gone.
- Automatic reviews: switch on a GitHub or GitLab repository under **Reviews**, and its new requests are reviewed when they are opened, leave draft or ask for your review, and again after new commits. Requests that were already open are left alone, and so are drafts, bots and forks, each with the reason and a **Review now** button. A daily limit, 20 at first, keeps the cost in check. Nothing is sent before you send it.
- A review you have not seen yet is marked **New**, and the sidebar counts them.

## [0.3.0] - 2026-12-31

### Added

- A task opens beside the chat you were in, or beside the task list, instead of taking the whole page. Its summary is on top, and arrows go to the previous and next task.
- A task shows its plan: the steps that are done, the one it is on and what comes next. The list shows what a working task is doing, and resting the pointer on a task shows its plan.
- The sidebar lists channels that work in a project under **Projects**, and open coding tasks under **Sessions**.
- The task list can be searched, and shows the newest file each task made.
- A channel's Settings has a new switch, **Close finished tasks automatically**, off by default. Finished simple tasks then go to Done. Coding tasks, and tasks where the agent says something is left for the user, still wait for review.
- Everything and a channel's chat can pass a change or more instructions to an existing task by its key, such as AB-12. The change goes to the task's own chat, and a finished or in-review task is reopened for it.

### Changed

- The sidebar is flat: Everything, Tasks, Reviews, Library and Search on top, then channels, groups, projects and sessions. New channel is the plus beside Channels.
- The task list has **Waiting for you** and **Working** sections, which can be closed, and adding a task moved to the top. The Today tab is gone, because it showed the same tasks as All.

### Fixed

- The question that confirms deleting a channel no longer stays on screen after the channel is gone.

## [0.2.0] - 2026-12-30

### Added

- Right-click a channel, group, task, library file or schedule for its actions. On a phone the same actions are in the menus you can tap.
- Channels can be deleted, from a right click or the menu under the channel's name. Archiving is still there for keeping everything.
- Code reviews explain a change: a summary, its risk, the diff in the order to read it, and findings on their lines. You can comment on a line, ask about any part, dismiss a finding, and pick what the agent fixes. A fix is reviewed again by itself.
- **Reviews** in the sidebar: paste the link of any GitHub pull request or GitLab merge request to have it reviewed. You can send your own review from there, with the findings you tick.
- **Ship** on a coding task has the changes reviewed and fixed, opens the pull or merge request, and watches it. Merging stays yours.
- GitLab merge requests work everywhere GitHub pull requests do. This needs the `glab` tool.
- A check command per channel, such as `npm test`, runs beside each review of a task.
- A reviewer of your choice for all channels, in Everything's settings.

### Changed

- A review is no longer a chat of its own. The reviewer now runs beside bb and can only read. Earlier review chats can still be opened, but their findings are not carried over.

## [0.1.1] - 2026-12-30

### Added

- Hearth is now under the MIT license.

### Changed

- A new note no longer makes a full copy of every Claude chat. The chat is told in place and answers with one short line. After this update, each Claude chat is copied one last time when you first open it.
- Two channels can no longer have the same name, because agents find channels by name. Channels that already share one keep working, but rename one of them.
- The page, the sidebar and the badge load the task list together instead of three times.

### Fixed

- A task that waited to start while its channel's chat was updated reported to the hidden old chat.
- More work asked for in a finished task's own chat could not be handed in. The task now comes back for review.
- Asking a finished task for a change after "Start new chat" sent the result to the past chat.
- A chat could stay muted after quiet hours, or alert during them, when bb did not accept the change the first time.
- "Start new chat" lost the channel's alert level.
- Auto-fix skipped every comment after the first 20.
- Everything could miss a channel's finished tasks when many others had finished since.
- Two windows could start two reviews of the same task.

## [0.1.0] - 2026-12-30

The first release.

### Added

- Channels, each with its own chat, agent, model, permissions and project, in groups if you like.
- Everything, one chat that knows all channels. Work asked for there becomes a task in the channel that fits, which follows it and gets the result.
- Tasks that run in their own chats, can split among helpers, and come back for review.
- Schedules, a morning brief, check-ins, quiet hours and a daily limit.
- A library of what agents made, and one search across everything.
- Coding tasks in their own worktree, with changes, a second agent's review and the pull request beside the chat.
- Notes per channel, connectors per channel, and continuing a Claude Code chat in a new channel.
- Chats that update themselves after a Hearth update and keep their messages.
- The Hearth theme, light and dark.
