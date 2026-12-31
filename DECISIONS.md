# Decisions

Choices and findings that differ from PLAN.md.

## Phase 0 (bb 0.52.1, plugin SDK 0.6.343)

- Use stable bb 0.52.1. The plan was written from a newer, unreleased commit.
- Codex is out of version 1. Providers are Claude, Pi and agy.
- Existing threads kept their original instructions, even after a bb restart. A channel purpose change needs a new thread with a handoff, like a provider change.
- Pi only supports `full` permission mode, so "ask for approval" cannot be the default for it.
- agy asks for approval on plugin tool calls in `accept-edits`.
- `threads.update` cannot change permission mode. It is set at spawn or per message.

## Phase 1

- The plugin lives at the repo root, so it can be installed straight from Git later.
- The scaffold's to-do example and vendored UI components were removed. Add components back with shadcn when a screen needs them.
- Remote access for the iPhone test is bb connect.
- The iPhone checklist is deferred, not passed. Phase 2 started without it at Tim's request.

## Phase 2

- Changing purpose, agent, permission mode, project or machine needs a new chat with a summary. Name, color, model and reasoning level change in place.
- Settings are saved only once the replacement chat exists, so a failed handover leaves the channel as it was.
- If the old chat cannot write a summary within 3 minutes, the new chat starts without one and says so. The old chat stays under Past chats.
- `configure` reads the plugin's local SQLite directly instead of an in-memory copy. It is synchronous and makes no network or thread calls.
- `tasks_project_id`, `summary` and `task_links` are left for the phases that use them, as new migrations.
- Everything's instructions do not mention tasks yet. Chats keep their original instructions, so existing chats need "Start a new chat" once Phase 3 lands.
- Moved up from Phase 4: every chat is briefed on what the workspace is and gets `list_channels`. Everything also gets `create_channel` and `update_channel`, which the plan did not have.
- Channel tools identify the caller by its thread id, not by metadata. A new or switched agent never gets more access than Everything has.

## Phase 3

- bb already tells a parent chat when a child thread finishes. Results return to the channel that way, with no second notification from us.
- The request key is a hash of the chat, channel, title and instructions. It is released when the task finishes or closes, so the same request can be made again later.
- Task state is worked out from bb's Tasks status plus the live thread. `task_links` has no `state` column.
- A bb restart interrupts running threads and waits for a retry, so such a task shows as Failed with Try again. Repair adopts a thread that had already started, but never starts new work by itself.
- When a channel gets a new chat, its open tasks report to the new one.
- Chats that started before a change to instructions or tools update themselves, see "Chats update themselves".
- agy asks for approval on every `create_task` in `accept-edits`.
- Routing was right on Sonnet 5.6 and Muse Glimmer in a three-request check. Haiku 5.5 kept doing the work itself, so it is a poor choice for Everything.

## Phase 4

- The screens use bb's own components, added from its registry at the 0.52.1 tag (`components.json`). They are ours to edit.
- Touch targets are 44 px on phones, a little larger than bb's 36 to 40 px.
- Summaries are off until a model is chosen in Everything's Settings. Every 10 minutes the plugin looks for channels with new activity whose last summary is at least an hour old.
- A summary is written by a hidden bb chat on the chosen model with the most careful permission mode that agent has. Hidden chats do not notify. They are archived afterwards, not deleted.
- A failed summary keeps the old one and is not retried until there is new activity.
- `channel_status` is only for Everything. Without summaries it still has the channel's last reply and its tasks.
- We send no notifications of our own. bb already alerts for questions, approvals and errors in any chat, and a finished task makes its parent chat reply, which alerts too. Ours would be duplicates.
- Weak models can finish work without calling `finish_task`. The task message now repeats the instruction, and a task that stops without handing in counts as waiting for the user.
- A new chat's "ready" line is marked read, so creating a channel does not look like news.
- Tim approved `experimental_Icon` (bb's icons) and `experimental_useBadge` (the count on Channels in bb's navigation). A bb update could break either.
- `test/routing.mjs` runs the requests in `test/routing.json` against a throwaway bb. The first draft of 20 got 20 right on Muse Glimmer (Pi). Tim has not reviewed the requests yet.
- For now everything runs on this Mac, so Phase 5 (Mac Mini) waits. Only Claude and Pi are offered as agents, set in `agents.ts`.
- The layout follows Claude Duet: a tree of channels on the left, the chat in the middle, tasks on the right. Colors, icons, controls and the chat itself stay bb's.
- Tim approved `experimental_sidebar`: on the Channels page our tree replaces bb's sidebar. On a phone it opens as bb's drawer. A bb update could break it.
- Opening Channels lands in Everything. Tasks have their own pages, `tasks` and `tasks/<channel id>`, because a phone has no room for the right-hand panel.
- Channels have an icon, picked in Settings or by an agent. `BRIEFING` was not raised for this, so existing chats are not asked to restart.
- bb's chat sits inside our page, so our plain classes can override its conditional ones. This once shrank its phone buttons and hid message times. `bb-classes.txt` lists bb's conditional classes so the build includes them and bb's win. After a bb upgrade run `node scripts/bb-classes.mjs` and rebuild.
- Messages are bubbles, as in Duet, and the user's take the channel's color. (Since Phase 6 only the user's are; replies are plain text.) bb has no option for this, so `chat-view.tsx` styles bb's own markup (`data-message-column`, `data-wide-block`). If a bb update renames those, the chat falls back to bb's plain look.
- The channel's name opens its menu: Settings, order and archive. On phones a Chat/Tasks bar sits under the message box and hides while typing.
- A right click opens the same actions as the visible menus, and never the only way to one, because phones have no right click. It uses bb's own dropdown at the pointer, so there is no new dependency. The delete question is a page address (`<channel>/delete`), so it works from both places.
- Deleting a channel cancels its open tasks and removes its schedules first, so nothing keeps running for it. Its chats are archived in bb, not deleted. bb may then remove their worktrees, with uncommitted changes, and the question says so. Agents can archive a channel but not delete one.
- "Add a task" sends the request to the channel's chat, and its agent starts the task. In All tasks it goes to Everything, which picks the channel.
- A new channel made in the form starts with Everything's agent, model and reasoning, but with that agent's most careful permission mode. One that Everything makes itself on its own agent also gets its permission mode, and never more than that.
- Not copied from Duet: dragging channels, search, voice, scheduled tasks and the Make tab.
- A group is only a name on its channels, so it disappears with its last channel. Duet keeps empty groups. Groups are separate from a channel's settings, so moving a channel never restarts its chat.
- Everything can group channels when asked. Its instructions changed, so `BRIEFING` is 3, but channel chats were moved to 3 as well because nothing changed for them.

## Phase 6

- Experimental bb features may be used without asking each time, if each has a fallback and a line in this file.
- Hearth is our own theme, light and dark, in `themes/hearth.css`. It covers all of bb, so it is only switched on when Tim picks it: Settings, or `bb theme set plugin:channels:hearth`. `bb theme reset` goes back. Channels works with any bb theme.
- Hearth mixes its grays in oklab. bb mixes them in oklch, which turned the warm grays purple.
- Text must reach WCAG AA (4.5 to 1). `theme.test.ts` checks Hearth's colors. bb fades finished steps and the message box hint below that, so `chat-view.tsx` removes the fade. If bb renames those parts, its faint text returns and nothing else breaks.
- Shortcuts are commands in bb's palette, all on Cmd+Option (Ctrl+Alt elsewhere), which bb leaves free: E Everything, Down and Up for the next and previous channel, 1 to 9 for a channel, N new channel, T chat or tasks, A add a task.
- Dragging channels uses the browser's own drag and drop and is off on touch screens. The channel's menu does the same moves for phones and the keyboard.
- Tim asked for the look of Raycast Agents, or fancier. Hearth is now near black glass with a crisp light twin, under the same id. Nothing was copied from Raycast's page, only the ideas: thin see-through borders, glass buttons and tabs, plain replies and one strong light.
- The light at the top of the page is the channel's own color. It breathes and its dust falls while an agent works, and stays still under reduced motion. Its brightness is capped, so text over it stays readable even for a white channel.
- The see-through chat and the glowing message box style bb's `data-page-scroll-viewport`, `data-scroll-footer` and `data-promptbox`. If a bb update renames them, the chat gets its plain background back.
- Blue means new, amber means waiting for the user. Red is only for errors.

## Phase 7

- bb Automations keeps the time. Each schedule is a small script automation that tells Channels which run is due, so schedules also show on bb's own Automations page. Deleting one there removes it here.
- Channels writes down bb's run id before it starts anything, so a run can never start twice. The price: a run that falls in the middle of a crash is lost, not repeated.
- A schedule starts nothing while its last task is working or asking something. A failed or stopped one does not hold it back.
- Schedules that agents make are off until Tim switches them on. The ones made in the form are on when saved, and the button says so. Pi has no approval mode, so on Pi (and on any channel with full access) a scheduled task runs without asking.
- Quiet hours: a task or brief that falls due waits until they end, then only the latest of each runs. Check-ins are skipped. bb's Push Notifications plugin has no quiet hours, so Channels mutes its own chats at the start and puts their levels back at the end. If Channels is switched off during quiet hours, they stay muted until it is on again. Without that plugin alerts are not muted, but nothing starts.
- The plan was a model choice for briefs and check-ins. They are now one short turn in Everything's own chat, on Everything's model, because a second chat would split the conversation. Channels gathers the facts in code. When there is nothing to say, no model is called.
- At most 10 automatic starts a day across all channels, changeable in Everything's settings. "Run now" does not count against quiet hours or the limit.
- Check-ins run hourly and mention a task once it has waited 4 hours, once per change.
- No one-off schedules ("tomorrow at 9"): bb's cron repeats, so agents say it is not possible.
- Agents need to know about the new tools, so `BRIEFING` is 4 and each chat offers "Start new chat".

## Phase 8

- The Library lists files that tasks made. Files stay where the agent wrote them; Channels keeps only the path, a title and the first 50,000 characters for search. If a file is deleted, its card stays until it is removed.
- Collected when a task's chat goes quiet: documents, pages, images and tables that bb saw the agent write, and whatever it hands in with `finish_task`. In a channel tied to a project only handed-in files count, because there the source code is the work.
- A file named by an agent must be in that task's own folder (its workspace or bb's folder for the chat). Otherwise an agent could put any file on this Mac in front of itself through search.
- A change request goes to the chat that made the file and reopens its task. A scheduled refresh goes to the same chat but leaves the task closed. A new task would not know the file and might have to ask for access.
- Search needs every word to match. Channels, tasks and files are searched by Channels, chats by bb. bb returns its 50 best chats, so with many chats outside Channels some can be missed.
- `experimental_FilePreview` is bb's own file preview. Passing no renderer makes it draw every type itself. If a bb update removes it, the file shows in a plain sandboxed frame.
- Small page previews run without scripts. The full preview does run them, in bb's sandbox.
- `BRIEFING` is 5.

## Phase 9

- In a git project each task gets its own worktree and branch, so tasks do not touch each other's files or main. Other tasks keep sharing their channel's folder. bb needs the machine named for this.
- When agents push: after the user presses "Ship" or "Open", asks for it in the chat, sends picked findings while a request is open, or has Auto-fix on. Auto-fix then pushes by itself, without asking each time.
- Merging is only done by the user's own button, through `gh` or `glab`. Agents are told never to merge.
- Auto-fix is off for every task at first. It looks every 2 minutes, answers each failure or comment once, and stops after 3 tries or a merge. It waits during quiet hours and "Pause all". Only comments from owners, members and collaborators of the repository count, because a stranger's comment could steer an agent that pushes code.
- Reviews were chats of a second agent in the same folder at first. See "Code reviews" for what replaced them.
- Pull requests used bb's pull request plugin at first, which knows only GitHub. Now see "Code reviews".

## Phase 10

- A task can start up to 6 helpers, and helpers cannot start their own. They work at the same time in the task's own folder, so each is told which files are its own and only the task commits. bb tells the task when they finish.
- A helper's result goes to its task, so it closes itself and never waits for review. Only a question from a helper counts as waiting for the user. Canceling a task cancels its helpers.
- Notes are kept by Channels, because bb's memory plugin has no per-channel scope. Everything's notes reach every channel. At most 50 notes per channel, 500 characters each.
- Connectors use bb's MCP gateway, which is an experiment and off by default. While it is off, settings say how to turn it on. The connections are shared in bb; a channel only keeps on or off and applies it to its chat, open tasks, helpers and reviews. One added from a channel is off everywhere else. Removing one, and servers that need client details, are done in bb.
- The live browser preview is bb's own card in the chat, so Channels adds nothing. It needs bb's Browser Automation plugin. In tests bb's headless browser sometimes stopped during a run, also without Channels; the card then stays on "Connecting".
- Importing a Claude Code chat gives a new channel the last 40,000 characters of what was said, without tool calls and their output. It is not the same session, and the original file is only read. Chats that bb or other programs ran are left out. The files are `~/.claude/projects/*/*.jsonl`, a format Anthropic does not promise to keep.
- `@get-bb/plugin-sdk` moved to `dependencies`, because `code.ts` uses it at run time.
- `BRIEFING` is 6.

## Name

- The app is called Hearth, like its theme, because it is now more than channels. The plugin id, package name (`bb-plugin-channels`), page address and theme id keep `channels`: bb stores all data under the id, so a new one would start empty. Older notes here say Channels.

## Conversations in Everything

- The user can talk a topic through in Everything, as in Duet. Work that comes out of it becomes a task in the channel that fits, with what was settled in its instructions, and is followed there (see "Tasks live in their channel"). If no channel fits, Everything asks.
- Everything has no web or file tools, so it talks from what the model knows and offers a task to check anything that may be out of date.
- `BRIEFING` is 7. `test/routing.json` has a conversation that turns into a task.

## Links to chats

- Inside Hearth, a click on a link to a chat opens that channel or task here, not bb's thread view. This includes links in bb's own chat, such as the parent under the message box. A chat with no page of its own (a review, a past chat, any other bb thread) opens on a plain page in Hearth.
- Only real links can be caught. Things in bb's chat that navigate in code, such as forking a message, still open in bb. So do "Open in bb" and Cmd+click, on purpose.

## Chats update themselves

- Opening a chat brings it up to date by itself, so nobody has to press "Start new chat". That button stays in settings, for a fresh start and for changes to the agent, purpose, permissions, project or machine.
- Hearth keeps a fingerprint of what each chat was told: its instructions, tools and notes. Only a chat whose fingerprint changed is updated. This also brings new notes to chats that already run. Raise `BRIEFING` only when a tool's own description or inputs change.
- A chat's own note does not count as a change, because the chat wrote it.
- When only notes changed, a Claude chat is not copied. It gets the notes as a hidden message and answers with one short line, which is marked as read. It does not wait for running tasks, because the chat stays where it is. bb has no way to tell a chat something without an answer: its message hook can only allow, hold or refuse a message.
- Pi reads its instructions again when its session restarts, so Hearth stops the idle session. Claude keeps its first instructions for as long as a chat lives, so Hearth forks the chat with the new ones as hidden context. The copy has every message and Claude remembers them. Clearing the chat was tried first, and lost both.
- The old copy is hidden, not archived: archiving in bb takes the chat's tasks along. Old copies stay in bb and are not listed as past chats.
- A chat waits while it or one of its tasks works, while it has a question open, and while there is unsent text on this device. It tries again after the next turn or the next time it is opened.
- A finished task from before an update joins the new copy only when it works again. bb then tells the chat about it, which costs one short reply. bb has no quiet way to do this.
- A finished task keeps its old chat after "Start new chat", and moves to the current one when it works again.
- If an update fails, the chat stays as it was and a banner offers "Try again".

## Tasks live in their channel

- A task started in Everything reports to its channel's chat, not to Everything. That chat is told about it when it starts, says so in a line, and is where the user goes on about it. Everything answers with a link to the channel.
- Telling the channel costs its agent one short turn per task. Without it the channel could not talk about the work before the result is in.
- Everything still answers questions about progress. For changes to running work it points to the channel, and starts no second task.
- If the channel has no chat, the result comes to Everything, so it is not lost. Tasks that already ran before this change also still report to Everything.
- Links in old messages lead to the chat's current copy after an update.
- A closed task takes a new result only if the user wrote in its chat after it was closed. Then it goes back to review.

## Changing a task from its channel

- A channel's chat can change only tasks of its own channel. Everything must name the channel, following the same rule as starting a task. The task is addressed by its key (such as AB-12), which `list_channels`, `channel_status` and bb's Tasks page show, and the lookup ignores case.
- Helpers are not changed directly. A helper's result goes to the task it helps, so `change_task` tells the caller to change that task instead.
- A change goes through the same `say` path as a Library file's change request: a running task queues it for after its current step, a task waiting on the user gets it queued behind that, and an in-review, done or canceled task is reopened to in progress. A task deleted from the tracker or with no chat fails with a clear message.
- The tool says what happened (queued, waiting or reopened) and where the result will arrive, so the channel's reply to the user is true. Everything's instructions now use `change_task` for changes instead of only sending the user to the channel.
- `BRIEFING` stays 9: the new tool in the tools list and the new instructions change each chat's fingerprint, so chats update themselves.

## Closing finished tasks automatically

- A channel's **Close finished tasks automatically** setting is off by default. Review stays the checkpoint for everyone until they choose otherwise for a channel. Turning it on sends finished simple tasks straight to Done; turning it off brings review back for tasks that finish afterwards, because the setting is read when a task finishes, not when it starts.
- Coding tasks always wait for review, because there are changes to read and maybe a pull request to look at. Hearth already knows a task has code from its own git worktree (`worktree` in `task_links`, shown as `code` in the task view). Helpers still always go to Done, since their result goes to the task they help and not to the user.
- The agent marks work left for the user with `left_for_user: true` on `finish_task`, such as steps the user has to run or a choice they have to make. Those tasks wait for review even in a channel that closes simple tasks automatically. `finish_task` tells the agent when the task closed itself instead of waiting for review.
- Automatic closing changes only the tracker status and Hearth's closed flag. The summary, decisions, files, tracker comment and the result arriving in the channel's chat are kept as they are for a review. A change or more work in a closed task's chat still reopens it: `change_task` sets it back to in progress, and a follow-up the user wrote in the task's own chat can be handed in again.
- `update_channel` can switch the setting when the user asks, and the channel's chat is told when automatic closing is on. `BRIEFING` is 10 because `finish_task`'s description and inputs and `update_channel`'s inputs changed; chats update themselves.

## Code reviews

- Ported from the user's own Orca plugin, [orca-review](https://github.com/tim-mcdonald/orca-review): the prompts, the diff reading, the coverage count, and the GitHub and GitLab calls. The screens and the runner are new. Its folder is `review/`, and nothing in it knows bb.
- The reviewer is Claude or Pi, started beside bb and not as a chat, because bb has no read-only chats. It cannot edit files or run commands. Files that look like they hold secrets are kept from it.
- The reviewer is the one set in Everything's settings, else the channel's own agent. A second model can see what the first one missed.
- The diff is split into at most 4 prompts. What was not read is counted by Hearth and shown as "Partial review", not left to the reviewer to admit.
- `.reviewloop.md` in the repository adds rules for the reviewer. It is read from the base branch, so a change cannot rewrite the rules it is judged by.
- Only the user's own tasks have a check command and an agent that fixes. For a request opened by its link, its code is never run.
- A pasted link needs its repository as a project in bb. Its code is checked out in Hearth's data folder, as a separate git worktree. Removing the review removes that copy.
- Findings, comments and code can hold text meant to mislead an agent. They are passed on between random tags, as data. Comments of others on a request are sent to an agent only when the user picks them, or by Auto-fix when their author may already change the repository.
- Ship is a loop in Hearth, not an instruction to an agent: review, fix, review again, at most 3 rounds, then open the request and turn on Auto-fix. It stops and says why when the agent changes nothing, a review fails or rounds run out. It never merges.
- Dismissed findings are remembered per repository on this machine, so later reviews leave them out.
- The guide draws the diff itself, because bb's diff takes no clicks on lines. Its colors are simple, line by line. The Files tab still uses bb's diff.
- Nothing is written on GitHub or GitLab before the user presses a button that says so.

## Automatic reviews

- Hearth asks GitHub or GitLab every minute, because a program on a laptop cannot be called by them. One look at a repository costs 1 of GitHub's 5,000 points an hour.
- The first look only notes what is open. Switching a repository on must not start dozens of reviews.
- Reviewed: requests that are opened, leave draft, or ask for the user. Drafts, bots and forks are left alone unless the user is asked for or presses "Review now".
- New commits wait until nothing was pushed for 3 minutes. The reviewer then gets what changed since, as after a fix. If the change itself is the same, for example after merging the base branch, nothing is read and it does not count.
- One review runs at a time, a request pauses after 5, and a day has a limit. Reviews the user starts do not count. A failed one is not tried again before new commits.
- A request from an open task's branch is reviewed in that task, where its agent can fix things. While the task works or ships, it waits.
- "Pause all" stops them. Quiet hours do not: they are silent, and it is nice to find them in the morning.
- Reviews Hearth opened by itself, with their copy of the code, are removed 7 days after the request was merged or closed. One the user opened stays.
- Only the newest 100 open requests are watched. With more, one missing from the list is not taken for closed.

## Finding history and named reviewers

- **History is noted where a review is saved,** by comparing it with what was saved before, so nothing that changes a finding can forget to.
- **A line is followed by its text:** in its file, in the file's new name, or in the only other file that has it. If two files have it, it is outdated rather than guessed. A line as short as a bracket is never looked for.
- **Outdated is a mark and not a status.** The finding stays open and still goes to the agent, because code that changed is not code that was fixed. The reviewer's next verdict clears it.
- **Named reviewers only add findings.** The main reviewer judges old ones, so a finding has one judge and goes on being checked when its reviewer is removed.
- **They get only the changes in their files,** and in a new round they run only when something there is new.
- **Two reviewers on the same line** give one card with both explanations when they share enough words. What a named reviewer says again in a later round is dropped. In a real trial three different problems sat on one line, so the line alone is not enough.
- **One that fails is named** in the review, and the review goes on. Silence would read as "nothing found".
- **They are the user's own and the same everywhere.** Rules of one repository belong in its `.reviewloop.md`, which only the main reviewer gets.

## Risk and the record

- **No Inbox page.** One was built and dropped: it repeated Tasks, and the rest already shows on channels and Reviews. The risk went onto those pages instead.
- **Fixed rules only raise the risk** to medium, so a model cannot call a change to sign-in or a lock file low, and its higher judgment always stands.
- **Rules go by file names and the review's own facts.** Whole path parts and words are matched, so `author.ts` is not sign-in code. A risky change in an innocently named file is missed.
- **Lists show only the level.** The review shows the reviewer's words and the rules that apply.
- **The verdict is a note, not a gate.** It is saved per review and round, only on the user's own press, and judged as the review was before the press. Ship, Auto-fix and closing tasks by themselves are not noted. Asking for changes is not undone by a later approval of the same round.
- **The user's own line comments are left out** of that judgment, or asking for changes would always look expected.
- **Limits:** comments, and approvals made on GitHub or GitLab, are not seen. Without a round of review there is nothing to note. Changes asked for by writing in a task's chat are not noted, and commits made after a task's last review are only noticed once its review is opened.

## Proof of done

- **Who writes the checks:** the reviewer, from the task's own words, in the project's folder and not in the task's. It has not seen the work, so it cannot write checks that fit whatever was made. The agent never sees a way to change them.
- **Later changes count.** A change sent with `change_task` is kept beside the task, and the checks are written again with it. Checks agreed before stay word for word unless the change contradicts them. What the user types in the task's own chat is not seen.
- **Agreeing first:** a check is a command that runs outside of the agent's permissions. It runs by itself only when the channel's agent has full access, because then it could run the same thing anyway.
- **Commands decide by exit code.** For pages and code a fresh reviewer decides. A pass from reading code must name a line that exists. Whatever it leaves out is not proven.
- **Pages:** Hearth starts the app, waits for the page, takes the picture and its text with Chrome in the background, and stops the app with everything it started. Only `http` on this computer. If something already answers there it is blocked, because the picture would show another copy.
- **Pictures** are kept beside the database, not in the task's folder where the agent works. They go when the channel is deleted.
- **Tests and settings that decide what passes** are named when a change edits them. It is a note and not a failure, since many honest changes edit tests.
- **When it runs:** with each review, after the check command. With the channel's switch on, also when the agent calls `finish_task`, but not each time it goes quiet.

## Layout closer to Duet

- Tim wants Duet's layout and way of working, but the Raycast look stays: the light, glass, icon tiles and plain replies.
- A task has two addresses. `<channel>/task/<id>` shows it beside that channel's chat, and `task/<id>` beside the task list. A narrow page shows only the task. A coding task at `task/<id>` keeps its changes beside its chat, so the list is left out.
- "Projects" is not a new kind of thing. It is every channel with a bb project that is not in a group; a group the user made wins.
- "Sessions" are open coding tasks. Other bb threads are not listed.
- The Today tab was removed: every open task is either working or waiting for the user, so it never hid anything. "Later today" moved to All.
- A task's agent reports its plan with `update_plan`, always the whole list, so a missed call mends itself with the next one. Small tasks and helpers have none. Handing in ends the current step only: a step the agent never reached stays open rather than claiming it was done.
- Only task chats get the tool, so `BRIEFING` is not raised. Tasks that were already running may not have it.
- The preview when resting on a task is the browser's own tooltip, which needs no new dependency. Phones open the task instead.
- Not there yet: suggested tasks.

## Limits and hand-over

- bb already has steering, queued messages, editing a message, forking, context use, cost and a retry after a limit, so Hearth builds none of them. The retry is bb's provider-retry plugin: Claude Code only, and it waits up to 6 hours by default.
- A failed chat with a queued retry counts as working everywhere: task and channel state, Ship, reviews, fixes, Auto-fix and schedules. A change for it is queued behind the retry. Hearth asks for a chat's queue only when it failed and has something queued. If the queue cannot be read, the chat shows as failed, as before.
- There is no automatic hand-over. It spends another plan and may give the agent more access, so the user presses for it and confirms.
- The new agent gets the channel's permission mode. If it has none like it, as Pi has no approval mode, it gets its own most careful one, and the question says so first.
- Hearth writes the notes itself, without a model, because the old agent may be at its limit. They are capped at about 8,000 characters and keep the newest messages. The user's last request stands outside them, because the new agent is told to doubt the notes.
- The planned retry is deleted before the new chat starts, so two agents never work in one folder. If that fails, nothing starts. If the new chat fails to start, the task keeps the old one.
- Old chats lose the task's tools. They open on a plain page, like a channel's past chats.

## Live check

- `scripts/live-check.mjs` runs one task from Everything to its result in a channel, updates the channel's chat, and passes a change to the finished task, with Claude and Pi. It starts or reuses the throwaway bb at `http://127.0.0.1:41886` (`~/.bb-hearth-dev`), installs the Tasks plugin and Hearth from this repository, and refuses any other bb. Lost task results and archived task chats only showed up in a real bb, so run it before each bb upgrade.
- The chat update renames the channel and calls `refresh_chat`: the path that copies a Claude chat and hides the old one, and restarts Pi's session in place. Following up on the task then reopens it and checks that the new result arrives in the current chat. Each run uses the agent's default model, full access in the throwaway bb, and a different trip request so Everything does not treat it as already done.

## Releases

- A release is a version in `package.json` that has no tag yet. CI makes the tag and the GitHub release after the pull request is merged, so nobody tags by hand.
- Users install the range `0.x`, not `main`, so unfinished work on `main` does not reach them.
- bb installs from source and builds on the user's computer. CI therefore builds too, but does not publish the result.
- Removing Hearth was said to delete its data. A test with bb 0.52.1 showed that the channels, notes, schedules' settings and chats stay, and come back after an install from another place.
