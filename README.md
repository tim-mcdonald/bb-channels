# Hearth

A personal agentic development environment (ADE), built as a plugin on top of [bb](https://github.com/get-bb/bb). Work is sorted into topic channels. Each channel has its own chat, agent and purpose. Bigger requests become tasks that run in their own chats and come back for your review.

The way of working is inspired by Duet and Raycast Agents. No code was copied from either.

## What it does

- **Everything:** one chat that knows all channels. Talk anything through there. Work that comes out of it becomes a task in the channel that fits. That channel follows it, gets the result, and is where you go on talking about it.
- **Channels:** each has its own agent, model, permissions, project, color and icon. Channels can be grouped.
- **Tasks:** see what is working, what needs you and what is done. A channel can close finished simple tasks automatically, while coding tasks wait for review. A big task can split among up to 6 helpers.
- **Schedules:** repeating tasks, a morning brief, check-ins, quiet hours and a daily limit.
- **Library and search:** the documents, pages, images and tables that agents make, and one search across everything.
- **Coding tasks:** in a git project, each task works in its own worktree. Its changes, their review and its pull or merge request show beside the chat. **Ship** has the work reviewed and fixed, opens the request and watches it. You merge.
- **Proof of done:** the reviewer turns what you asked for into a few checks, and Hearth carries them out: a command, a picture of a page in the running app, or a line of code. Each shows as proven or not, with what showed it.
- **Code reviews:** a read-only agent explains a change in the order to read it and marks problems on their lines. Each change gets a risk label. Add named reviewers, such as Security, with rules of their own for the files you choose. Paste the link of any GitHub or GitLab request to have it reviewed, and send your own review from there. Or switch on **Automatic reviews** for a repository, and new requests are read before you open them.
- **Memory:** notes per channel. Notes in Everything reach every channel.
- **Connectors:** choose which MCP servers each channel may use.
- **Claude Code chats:** continue a recent one in a new channel.
- **Its own theme:** an optional look for all of bb, light and dark.

## What you need

- bb 0.52 or newer. Built and tested with 0.52.1 on macOS only.
- Claude Code or Pi, installed and signed in. Other agents are not offered.
- bb's Tasks plugin. A fresh bb does not have it.
- For GitHub: the [`gh`](https://cli.github.com) tool, signed in with `gh auth login`.
- For GitLab: the [`glab`](https://gitlab.com/gitlab-org/cli) tool, signed in with `glab auth login`.

## Install

```sh
bb plugin install tasks
bb plugin install 'git:https://github.com/tim-mcdonald/hearth@0.x'
```

Then:

1. Open **Hearth** in bb's navigation.
2. Open Everything's settings, choose an agent and a model, and start its chat.
3. Press **New channel**, or ask Everything to make one.

The plugin's id is still `channels`, from when it had that name. bb keeps its data under that id, so commands use it.

`0.x` follows the [releases](https://github.com/tim-mcdonald/hearth/releases). For the newest code before it is released, use `@main`.

To update:

```sh
bb plugin update channels
```

[CHANGELOG.md](CHANGELOG.md) says what is new. Chats pick up new abilities by themselves the next time you open them, and keep their messages. A chat that is working is updated later.

To remove it, run `bb plugin remove channels`. Your channels, schedules and notes stay in bb's data folder, so they are back if you install Hearth again. That is also how to switch between a release, `@main` and a local folder: remove Hearth, then install it from the other place.

## Optional features

These parts of bb are not on, or not installed, by default. Hearth works without them.

| For | Turn on |
|---|---|
| Connectors | **MCP gateway** in bb's Settings, under Experiments. Or `bb settings experiment mcpGateway true` |
| Agents that use a browser, with a live preview in the chat | `bb plugin install browser-automation`. It needs Chrome |
| The Hearth theme | `bb theme set plugin:channels:hearth`. Undo with `bb theme reset` |

These bb plugins are on by default. If you switched one off, you lose what it does:

| bb plugin | Used for |
|---|---|
| Automations | Schedules, the brief and check-ins |
| Git worktree environment | A separate copy of the project for each coding task |
| Git | The list of changes |
| Terminals | The terminal beside a coding task |
| Push Notifications | Alerts, and muting them in quiet hours |

### Experimental bb APIs

Hearth also uses parts of bb's plugin API that are marked experimental. There is nothing to turn on, but a bb update could break them: the sidebar, the badge in the navigation, icons, file previews, diffs and opening terminals. The chat's look also depends on bb's own page markup. [DECISIONS.md](DECISIONS.md) has the details.

## Good to know

- **Off at first:** the morning brief, check-ins, channel summaries, Auto-fix and closing finished tasks automatically. Schedules made by an agent stay off until you switch them on.
- **Scheduled work can run without asking.** This is so in channels with full access, and always with Pi, which has no approval mode.
- **When agents push code:** after you press Ship or Only open it, ask for it in the chat, or send review findings while a request is open. With Auto-fix on, they push fixes without asking each time. Agents are told never to merge, but nothing technically blocks them.
- **Usage limits:** bb can try a Claude chat again after a limit resets, and waits up to 6 hours by default. Hearth then shows **Continues at** and leaves it alone. To go on sooner, use **Hand over to Pi** on the task's page. Pi runs with full access, and you are told before you agree.
- **Reviews use your agent's account.** A big change is read in up to 4 parts, and each fix is read again. Choose the reviewer in Everything's settings.
- **Reviewing a link:** its repository must be a project in bb. Its code is read and never run.
- **Automatic reviews** look for new requests every minute while bb runs, with your `gh` or `glab` sign-in. They use your agent's plan, up to the daily limit you set under Reviews. Being asked as part of a team does not count as being asked.
- **Checks of "Done when" run commands on this computer,** in the task's own copy of the project, and outside of what the agent itself may do. So you agree to them first, unless the channel already has full access. A page is opened without your sign-ins, only from this computer, and needs Google Chrome or another Chromium browser.
- **Named reviewers** are one more run of your agent each, in every review that changes their files, automatic ones too. There can be 4. The daily limit counts reviews, not reviewers.
- **Risk and the record:** the lowest risk comes from fixed rules about file names, size, checks and findings, so it can miss what a name does not show. Hearth only counts what you pressed: sending a review as Approve or Request changes, asking for findings to be fixed, or marking a reviewed task done. It never approves or merges by itself.
- **Your own review rules:** put them in `.reviewloop.md` in the repository, on the branch changes merge into.
- **Claude Code chats:** continuing one sends the end of what was said there to the agent that Everything uses, without tool output. The original is only read.
- **Connectors are shared.** Adding or removing one affects all of bb. One you add from a channel starts switched off in the others.

### Known limits

- bb's headless browser often stopped partway through a run in testing, also without Hearth.
- Merging, Auto-fix, sending a review and signing in to a connector have automated tests at most. They have not been tried against the real services yet.
- Schedules repeat. There are no one-time ones.

## Shortcuts

All use Cmd+Option (Ctrl+Alt outside macOS). Change them in bb's Settings, under Keyboard.

| Key | Action |
|---|---|
| E | Everything |
| Up, Down | Previous or next channel |
| 1 to 9 | Go to that channel |
| N | New channel |
| T | Switch between chat and tasks |
| A | Add a task |
| L | Library |
| F | Search |

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains the setup, the checks and how releases work. [DECISIONS.md](DECISIONS.md) records why things work the way they do, and [PLAN.md](PLAN.md) lists what could come next under Future work.

## License

[MIT](LICENSE). Parts come from bb, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
