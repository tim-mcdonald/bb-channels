import { Children, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import {
  definePluginApp,
  useBbNavigate,
  useRpc,
  useSidebarThreadDraft,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { ListLoadingPlaceholder } from "@/components/ui/list-loading-placeholder";
import { SettingsRowList, SettingsSection, SettingsWithControl } from "@/components/ui/settings-section";
import { Textarea } from "@/components/ui/textarea";
import { ChannelActions, ChannelsSidebar, groupsOf, inOrder, NEW, PANEL, useChannels } from "./app-sidebar";
import { cn } from "@/lib/utils";
import { ConnectorSettings, ImportPage, MemorySettings } from "./app-reach";
import { ProactiveSettings } from "./app-schedules";
import { Changes, ReviewPage } from "./app-code";
import { CheckSettings, ReviewsPage } from "./app-review";
import { ItemPage, LibraryPage, useLibrary } from "./app-library";
import { inboxOf, InboxPage, useLinked, waitingFor } from "./app-inbox";
import { TaskList, TaskPage, useTasks } from "./app-tasks";
import { ChatView } from "./chat-view";
import { page, registerCommands } from "./commands";
import type { ChannelView, rpcContract, Settings } from "./contract";
import { CHANNEL_ICONS } from "./icons";
import { Bar, Beam, ChannelIcon, Count, GLASS, IconButton, messageOf, NameForm, PickerRow, Problem, Row, Rows, SectionLabel, Switch, tint, TOUCH, type Choice } from "./ui";

const PERMISSIONS = {
  "accept-edits": "Accept edits, ask for the rest",
  auto: "Auto",
  full: "Full access, never ask",
};

// An updated chat is a copy, so bb puts "Forked from" and a link to the old copy above the message box.
// Hide it, and the card around it if nothing else is in there. If bb renames these, the line just shows again.
const UPDATED = "[&_[title^='Forked_from']]:hidden [&_section:has(>div:first-child>div:only-child_[title^='Forked_from']):not(:has(>div+div>*))]:hidden";

function Chat({ channel, openSettings }: { channel: ChannelView; openSettings: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { hasUnsubmittedDraft } = useSidebarThreadDraft(channel.threadId ?? "");
  const [waits, setWaits] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const resting = channel.status === "idle" || channel.status === "unread";
  // Unsent text stays with the old copy of a chat, so never update under it.
  const updating = channel.outdated && resting && !hasUnsubmittedDraft && !waits && failed === null;
  useEffect(() => {
    if (updating)
      rpc.call("refresh_chat", { id: channel.id }).then(
        ({ updated }) => setWaits(!updated),
        (cause) => setFailed(messageOf(cause)),
      );
  }, [updating, rpc, channel.id]);
  // Sending empties the message box before the message has arrived, so text also holds the update until the next turn.
  useEffect(() => {
    if (!resting) setWaits(false);
    else if (hasUnsubmittedDraft) setWaits(true);
  }, [resting, hasUnsubmittedDraft]);

  const start = async () => {
    setPending(true);
    setError(null);
    try {
      await rpc.call("start_chat", { id: channel.id });
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setPending(false);
    }
  };

  if (channel.threadId && channel.status !== "none")
    return (
      <>
        {channel.status === "switching" && (
          <Bar>
            <p role="status" className="text-muted-foreground">
              Summarizing this chat and starting a new one. This can take a few minutes.
            </p>
          </Bar>
        )}
        {channel.outdated && failed !== null && (
          <Bar>
            <Problem>{`This chat could not be updated, so it may not know Hearth's newer abilities or notes. ${failed}`}</Problem>
            <Button size="sm" variant="outline" className={TOUCH} onClick={() => setFailed(null)}>
              Try again
            </Button>
          </Bar>
        )}
        {channel.error && <Bar><Problem>{channel.error}</Problem></Bar>}
        {updating ? (
          <p role="status" className="m-auto p-4 text-sm text-muted-foreground">
            Updating this chat
          </p>
        ) : (
          <div className={`contents ${UPDATED}`}>
            <ChatView threadId={channel.threadId} />
          </div>
        )}
      </>
    );

  return (
    <div className="m-auto flex max-w-sm flex-col items-center gap-3 p-4 text-center">
      {(error ?? channel.error) && <Problem>{error ?? channel.error}</Problem>}
      {channel.providerId ? (
        <Button className={TOUCH} disabled={pending || channel.status === "switching"} onClick={() => void start()}>
          {pending || channel.status === "switching" ? "Starting" : "Start chat"}
        </Button>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">Choose which agent runs this chat.</p>
          <Button className={TOUCH} onClick={openSettings}>
            Choose an agent
          </Button>
        </>
      )}
    </div>
  );
}

type Provider = { id: string; name: string; permissionModes: Settings["permissionMode"][] };
type Model = Choice & { levels: Choice[]; defaultLevel: string; isDefault: boolean };

type AgentPick = { providerId: string; model: string } | null;
/** An agent for one of Hearth's own jobs. Saved at once, because it is about every channel and not this chat. */
function JobAgent({ title, description, job, off, providers, load, save: store }: {
  title: string;
  description: string;
  /** As in "Summary agent". */
  job: string;
  /** What having none is called. */
  off: string;
  providers: Provider[];
  load: () => Promise<{ choice: AgentPick; error: string | null }>;
  save: (choice: AgentPick) => Promise<unknown>;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [providerId, setProviderId] = useState<string | null>(null);
  const [model, setModel] = useState("");
  const [models, setModels] = useState<Model[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    load().then(
      (saved) => {
        setProviderId(saved.choice?.providerId ?? "off");
        setModel(saved.choice?.model ?? "");
        setError(saved.error);
      },
      (cause) => setError(messageOf(cause)),
    );
  }, [rpc]);
  useEffect(() => {
    setModels(null);
    if (!providerId || providerId === "off") return;
    let current = true;
    rpc.call("models", { providerId, machineId: null }).then(
      (next) => current && (setModels(next.models), next.error && setError(`Could not load models: ${next.error}`)),
      (cause) => current && setError(messageOf(cause)),
    );
    return () => void (current = false);
  }, [rpc, providerId]);

  const save = (choice: AgentPick) => {
    setError(null);
    store(choice).catch((cause) => setError(messageOf(cause)));
  };
  if (!providerId) return error && <Problem>{error}</Problem>;
  return (
    <SettingsSection title={title} description={description}>
      <Rows>
        <PickerRow
          label={`${job} agent`}
          value={providerId}
          options={[{ id: "off", name: off }, ...providers]}
          onChange={(next) => {
            setProviderId(next);
            setModel("");
            if (next === "off") save(null);
          }}
        />
        {providerId !== "off" && (
          <PickerRow
            label={`${job} model`}
            description={model ? undefined : "Choose a model to finish."}
            placeholder={models || error ? "Choose" : "Loading"}
            value={model}
            options={models ?? []}
            disabled={!models}
            onChange={(next) => {
              setModel(next);
              save({ providerId, model: next });
            }}
          />
        )}
        {error && <Problem>{error}</Problem>}
      </Rows>
    </SettingsSection>
  );
}

const COLORS = {
  Terracotta: "#d9693f", Pink: "#e0528b", Amber: "#e0a13a", Green: "#4d9e4f", Teal: "#10b981",
  Blue: "#3b82f6", Violet: "#6d5ae0", Slate: "#64748b",
};
const PICKED = "aria-pressed:ring-2 aria-pressed:ring-foreground";

function SettingsForm({ channel, defaults, group, onSaved, refetch }: {
  channel: ChannelView | null;
  /** A new channel starts with this one's agent. */
  defaults?: ChannelView;
  /** The group a new channel goes in. */
  group?: string | null;
  onSaved: (id: string) => void;
  refetch: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [form, setForm] = useState({
    name: channel?.name ?? "",
    purpose: channel?.purpose ?? "",
    color: channel?.color ?? COLORS.Blue,
    icon: channel?.icon ?? ("MessageSquare" as Settings["icon"]),
    providerId: (channel ?? defaults)?.providerId ?? "",
    model: (channel ?? defaults)?.model ?? "",
    reasoningLevel: (channel ?? defaults)?.reasoningLevel ?? "",
    permissionMode: channel?.permissionMode ?? "",
    projectId: channel?.projectId ?? "proj_personal",
    machineId: channel?.machineId ?? "",
    closeFinished: channel?.closeFinished ?? false,
  });
  const [options, setOptions] = useState<{ providers: Provider[]; projects: Choice[]; machines: Choice[] } | null>(null);
  const [models, setModels] = useState<Model[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const set = (patch: Partial<typeof form>) => {
    setConfirming(false);
    setForm((current) => ({ ...current, ...patch }));
  };

  const machineId = form.machineId || null;
  useEffect(() => {
    let current = true;
    rpc.call("options", { machineId }).then(
      (next) => {
        if (!current) return;
        setOptions(next);
        // Permissions are not taken from Everything. bb lists modes from most to least careful.
        setForm((f) => (f.permissionMode ? f : { ...f, permissionMode: next.providers.find((p) => p.id === f.providerId)?.permissionModes[0] ?? "" }));
      },
      (cause) => current && setError(messageOf(cause)),
    );
    return () => void (current = false);
  }, [rpc, machineId]);

  useEffect(() => {
    setModels(null);
    if (!form.providerId) return;
    let current = true;
    rpc.call("models", { providerId: form.providerId, machineId }).then(
      (next) => {
        if (!current) return;
        setModels(next.models);
        setError(next.error && `Could not load models: ${next.error}`);
        const preferred = next.models.find((m) => m.isDefault) ?? next.models[0];
        if (preferred)
          setForm((f) => (f.model ? f : { ...f, model: preferred.id, reasoningLevel: preferred.defaultLevel }));
      },
      (cause) => current && setError(messageOf(cause)),
    );
    return () => void (current = false);
  }, [rpc, form.providerId, machineId]);

  const run = async (work: () => Promise<unknown>) => {
    setPending(true);
    setError(null);
    try {
      await work();
      refetch();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setPending(false);
    }
  };
  const save = (newChat: boolean) =>
    run(async () => {
      const settings = { ...form, permissionMode: form.permissionMode as Settings["permissionMode"], machineId };
      const saved = await rpc.call("save", { id: channel?.id ?? null, settings, newChat, group: group ?? null });
      if (saved.result === "needs-new-chat") setConfirming(true);
      else if (saved.id) onSaved(saved.id);
    });

  if (!options)
    return error ? <div className="p-4"><Problem>{error}</Problem></div> : <ListLoadingPlaceholder label="Loading settings" />;

  const provider = options.providers.find((p) => p.id === form.providerId);
  const model = models?.find((m) => m.id === form.model);
  const isEverything = channel?.kind === "everything";
  const agent = (
      <SettingsSection title="Agent">
        <Rows>
          <PickerRow
            label="Agent"
            value={form.providerId}
            options={options.providers}
            onChange={(providerId) => {
              const modes = options.providers.find((p) => p.id === providerId)?.permissionModes ?? [];
              // bb lists modes from most to least careful.
              set({ providerId, model: "", reasoningLevel: "", permissionMode: modes[0] ?? "" });
            }}
          />
          <PickerRow
            label="Model"
            placeholder={form.providerId && !models && !error ? "Loading" : "Choose"}
            value={form.model}
            options={models ?? []}
            disabled={!models}
            onChange={(id) => set({ model: id, reasoningLevel: models?.find((m) => m.id === id)?.defaultLevel ?? "" })}
          />
          <PickerRow
            label="Reasoning"
            value={form.reasoningLevel}
            options={model?.levels ?? []}
            disabled={!model}
            onChange={(reasoningLevel) => set({ reasoningLevel })}
          />
          <PickerRow
            label="Permissions"
            description={
              provider?.permissionModes.join() === "full"
                ? `${provider.name} has no approval mode. It can run commands and change files without asking.`
                : undefined
            }
            value={form.permissionMode}
            options={(provider?.permissionModes ?? []).map((id) => ({ id, name: PERMISSIONS[id] }))}
            disabled={!provider}
            onChange={(permissionMode) => set({ permissionMode: permissionMode as Settings["permissionMode"] })}
          />
          <PickerRow label="Project" value={form.projectId} options={options.projects} onChange={(projectId) => set({ projectId })} />
          {options.machines.length > 1 && (
            <PickerRow
              label="Machine"
              value={form.machineId || "any"}
              options={[{ id: "any", name: "Default" }, ...options.machines]}
              onChange={(id) => set({ machineId: id === "any" ? "" : id })}
            />
          )}
        </Rows>
      </SettingsSection>
  );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" style={{ "--channel": form.color } as CSSProperties}>
      <Beam active={false} />
      <div className="mx-auto w-full max-w-3xl space-y-6 p-4 md:p-5">
        <form
          className="space-y-6"
          onSubmit={(event) => {
            event.preventDefault();
            void save(false);
          }}
        >
          <ChannelIcon channel={form} className="mx-auto flex size-18" />
          <SettingsSection title={isEverything ? "Appearance" : "Channel"}>
            <Rows>
              {!isEverything && (
                <SettingsWithControl label="Name">
                  <Input
                    aria-label="Name"
                    className={`@min-[36rem]/settings:w-64 ${TOUCH}`}
                    value={form.name}
                    maxLength={60}
                    required
                    onChange={(e) => set({ name: e.target.value })}
                  />
                </SettingsWithControl>
              )}
              {!isEverything && (
                <SettingsWithControl label="Purpose" description="What belongs here. The agent follows this." controlPlacement="below">
                  <Textarea
                    aria-label="Purpose"
                    rows={3}
                    value={form.purpose}
                    maxLength={2000}
                    required
                    onChange={(e) => set({ purpose: e.target.value })}
                  />
                </SettingsWithControl>
              )}
              {!isEverything && (
                <SettingsWithControl
                  label="Close finished tasks automatically"
                  description="Simple tasks go to Done when the agent finishes them. Coding tasks, and tasks with something left for the user, still wait for review."
                >
                  <Switch
                    label="Close finished tasks automatically"
                    checked={form.closeFinished}
                    onChange={(closeFinished) => set({ closeFinished })}
                  />
                </SettingsWithControl>
              )}
              {!isEverything && (
                <SettingsWithControl label="Icon" controlPlacement="below">
                  <div role="group" aria-label="Icon" className="flex flex-wrap gap-1">
                    {CHANNEL_ICONS.map((icon) => (
                      <Button
                        key={icon}
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={icon.replace(/\d+$/, "").replace(/(?<=[a-z])(?=[A-Z])/g, " ")}
                        aria-pressed={form.icon === icon}
                        className={cn("max-md:pointer-coarse:size-11", PICKED)}
                        onClick={() => set({ icon })}
                      >
                        <Icon name={icon} aria-hidden="true" style={{ color: tint(form.color) }} />
                      </Button>
                    ))}
                  </div>
                </SettingsWithControl>
              )}
              <SettingsWithControl label="Color" controlPlacement="below">
                <div role="group" aria-label="Color" className="flex flex-wrap items-center gap-2">
                  {Object.entries(COLORS).map(([name, color]) => (
                    <button
                      key={color}
                      type="button"
                      aria-label={name}
                      aria-pressed={form.color.toLowerCase() === color}
                      className={cn("size-7 cursor-pointer rounded-full ring-offset-2 ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:pointer-coarse:size-11", PICKED)}
                      style={{ backgroundColor: color }}
                      onClick={() => set({ color })}
                    />
                  ))}
                  <Input
                    type="color"
                    aria-label="Custom color"
                    className={`w-14 cursor-pointer px-1 ${TOUCH}`}
                    value={form.color}
                    onChange={(e) => set({ color: e.target.value })}
                  />
                </div>
              </SettingsWithControl>
            </Rows>
          </SettingsSection>
          {channel ? (
            agent
          ) : (
            <details open={!defaults?.providerId} className="group">
              <summary className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-state-hover max-md:pointer-coarse:min-h-11">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">Agent</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[provider?.name, model?.name ?? form.model, PERMISSIONS[form.permissionMode as Settings["permissionMode"]]].filter(Boolean).join(" \u00b7 ") || "Choose one"}
                  </span>
                </span>
                <Icon name="ChevronRight" className="size-4 text-muted-foreground group-open:rotate-90" />
              </summary>
              <div className="pt-3">{agent}</div>
            </details>
          )}

          {error && <Problem>{error}</Problem>}
          {confirming ? (
            <div role="alert" className="space-y-3 rounded-lg border border-border bg-card px-4 py-3.5 text-sm">
              <p>This change needs a new chat. The current chat is summarized for the new one and stays under Past chats.</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" className={TOUCH} disabled={pending} onClick={() => void save(true)}>
                  Start new chat
                </Button>
                <Button type="button" variant="outline" className={TOUCH} disabled={pending} onClick={() => setConfirming(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button type="submit" className={TOUCH} disabled={pending || !form.model || !form.permissionMode}>
                {pending ? "Saving" : channel ? "Save" : "Create channel"}
              </Button>
              {channel?.threadId && (
                <Button type="button" variant="outline" className={TOUCH} disabled={pending} onClick={() => setConfirming(true)}>
                  Start a new chat
                </Button>
              )}
            </div>
          )}
        </form>

        {channel && <MemorySettings channel={channel} />}
        {channel && <ConnectorSettings channel={channel} />}
        {isEverything && <ProactiveSettings />}
        {isEverything && (
          <JobAgent
            title="Channel summaries"
            description="A short summary of each active channel, at most once an hour. Everything uses them to answer what is going on. A small, cheap model is enough."
            job="Summary"
            off="Off"
            providers={options.providers}
            load={() => rpc.call("summary_settings", null).then((saved) => ({ choice: saved.model, error: saved.error && `The last summary failed: ${saved.error}` }))}
            save={(model) => rpc.call("set_summary_model", { model })}
          />
        )}
        {isEverything && (
          <JobAgent
            title="Code reviews"
            description="Reads code changes and explains them. It can only read: it cannot edit files or run commands. A strong model finds more."
            job="Review"
            off="The channel's own"
            providers={options.providers.filter((p) => ["claude-code", "pi"].includes(p.id))}
            load={() => rpc.call("review_settings", { id: channel.id }).then((saved) => ({ choice: saved.reviewer, error: null }))}
            save={(reviewer) => rpc.call("set_reviewer", { reviewer })}
          />
        )}
        {channel && !isEverything && channel.projectId !== "proj_personal" && <CheckSettings channel={channel} />}

        {channel && channel.pastChats.length > 0 && (
          <section>
            <SectionLabel>Past chats</SectionLabel>
            <ul>
              {channel.pastChats.map((chat) => (
                <li key={chat.threadId}>
                  <Row onClick={() => navigate.toPluginPanel(PANEL, { subPath: `chat/${chat.threadId}` })}>Ended {new Date(chat.endedAt).toLocaleString()}</Row>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

const TASKS_OPEN = "channels:tasks-open";

/** The channel's name, which opens its menu. */
function ChannelMenu(props: Parameters<typeof ChannelActions>[0]) {
  const { channel } = props;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className={cn("min-w-0 max-w-full gap-2 px-2", TOUCH)}>
          <ChannelIcon channel={channel} className="size-5" />
          <span className="truncate">{channel.name}</span>
          <Icon name="ChevronDown" className="size-4 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <ChannelActions {...props} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function DeleteChannel({ channel, onDone }: { channel: ChannelView; onDone: (deleted: boolean) => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = () => {
    setPending(true);
    setError(null);
    rpc.call("delete_channel", { id: channel.id }).then(
      () => onDone(true),
      (cause) => {
        setError(messageOf(cause));
        setPending(false);
      },
    );
  };
  return (
    <div role="alert" className="mx-3 mb-2 shrink-0 space-y-3 rounded-lg border border-border bg-card px-4 py-3.5 text-sm @3xl:mx-4">
      <p className="font-medium">Delete {channel.name}?</p>
      <p className="text-muted-foreground">
        Its notes, schedules and library entries are deleted, and its open tasks are canceled. This cannot be undone. Its chats are archived in bb, which can later remove their folders, with files and uncommitted code that are only there. To keep everything, archive the channel instead.
      </p>
      {error && <Problem>{error}</Problem>}
      <div className="flex flex-wrap gap-2">
        <Button variant="destructive" className={TOUCH} disabled={pending} onClick={remove}>{pending ? "Deleting" : "Delete channel"}</Button>
        <Button variant="outline" className={TOUCH} disabled={pending} onClick={() => onDone(false)}>Cancel</Button>
      </div>
    </div>
  );
}

/** Switches between a channel's chat, tasks and files where there is no room for both. Hidden while a phone's keyboard is up. */
type Tab = "chat" | "tasks" | "library";
function TabBar({ tab, waiting, open }: { tab: Tab; waiting: number; open: (tab: Tab) => void }) {
  return (
    <nav
      aria-label="Chat, tasks and library"
      className="flex shrink-0 justify-center pb-2 pt-1 pointer-coarse:group-has-[:is(input,textarea,[contenteditable=true]):focus]/page:hidden @4xl:hidden"
    >
      <div className="flex gap-1 rounded-full border border-border bg-card p-1 shadow-lg">
        {([["chat", "MessageSquare", "Chat"], ["tasks", "ListTodo", "Tasks"], ["library", "Folder", "Library"]] as const).map(([each, icon, label]) => (
          <button
            key={each}
            type="button"
            aria-current={tab === each ? "page" : undefined}
            className={cn(
              "flex h-11 min-w-22 cursor-pointer items-center justify-center gap-2 rounded-full px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              tab === each ? "bg-foreground/10 text-foreground" : "text-muted-foreground hover:bg-state-hover",
            )}
            onClick={() => open(each)}
          >
            <Icon name={icon} className="size-5" />
            {label}
            {each === "tasks" && <Count value={waiting} label={(n) => `${n} waiting for you`} />}
          </button>
        ))}
      </div>
    </nav>
  );
}

/** Routes: "" Everything, "<channel id>" chat, "<channel id>/settings", "<channel id>/group" to name a new group for it, "<channel id>/delete", "new", "new/<id of a channel in the same group>", "inbox", "tasks", "tasks/<channel id>", "tasks/<channel id>/add", "task/<id>", "library", "library/<channel id>", "item/<id>", "item/<id>/rename", "item/<id>/schedule", "reviews", "review/<id of a task or of a review opened by its link>", "search", "import", "chat/<thread id>" for a chat without a page of its own. */
function ChannelsPanel({ subPath }: { subPath: string }) {
  const navigate = useBbNavigate();
  const { channels, error, refetch } = useChannels(subPath);
  const tasks = useTasks(subPath);
  const library = useLibrary();
  const [showTasks, setShowTasks] = useState(() => localStorage.getItem(TASKS_OPEN) !== "no");
  const rpc = useRpc<typeof rpcContract>();
  const [menuError, setMenuError] = useState<string | null>(null);
  useEffect(() => setMenuError(null), [subPath]);
  const [id = "", view = "", adding] = subPath.split("/");
  /** The channel of the task list that was open last. */
  const listed = useRef<string | null>(null);
  const open = (next: string) => navigate.toPluginPanel(PANEL, { subPath: next });
  // Replace, so the system Back gesture does not reopen the page just closed.
  const back = (to: string) => navigate.toPluginPanel(PANEL, { subPath: to, replace: true });

  const [chat, setChat] = useState<{ threadId: string; title: string; channelId: string | null } | null>(null);
  useEffect(() => {
    if (id !== "chat" || !view) return;
    let current = true;
    rpc.call("chat_page", { threadId: view }).then(
      ({ to, ...found }) => current && (to === null ? setChat({ threadId: view, ...found }) : back(to)),
      (cause) => current && setMenuError(messageOf(cause)),
    );
    return () => void (current = false);
  }, [rpc, id, view]);
  /** Links to chats, anywhere on the page and in bb's own chat, open here instead of in bb's thread view. */
  const stay = (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element).closest?.("a[href]") as HTMLAnchorElement | null;
    const threadId = link && link.origin === location.origin && /^(?:\/projects\/[^/]+)?\/threads\/([^/]+)\/?$/.exec(link.pathname)?.[1];
    if (!threadId) return;
    event.preventDefault();
    event.stopPropagation();
    const known = channels?.find((c) => c.threadId === threadId)?.id ?? tasks.tasks?.find((t) => t.threadId === threadId)?.id;
    if (!known) open(`chat/${threadId}`);
    else if (channels?.some((c) => c.id === known)) open(known);
    // From a channel's chat, the task opens beside it.
    else open(channels?.some((c) => c.id === (id || "everything")) ? `${id || "everything"}/task/${known}` : `task/${known}`);
  };
  const everything = channels?.find((c) => c.kind === "everything");
  // For keyboard commands, which run outside React.
  useEffect(() => {
    if (!channels) return;
    const about = id === "tasks" || id === "library" ? view : id === "task" || id === "review" ? tasks.tasks?.find((t) => t.id === view)?.channelId : id;
    Object.assign(page, {
      open: true,
      channelId: channels.find((c) => c.id === about)?.id ?? (id && !["inbox", "tasks", "library", "reviews", "review", "search", "import"].includes(id) ? null : "everything"),
      onTasks: id === "tasks",
      order: ["everything", ...inOrder(channels.filter((c) => c.kind === "channel")).map((c) => c.id)],
    });
  }, [channels, tasks.tasks, id, view]);
  useEffect(() => () => void (page.open = false), []);
  if (!channels || !everything)
    return error ? <div className="p-4"><Problem>{error}</Problem></div> : <ListLoadingPlaceholder label="Loading channels" />;
  const creating = id === NEW;
  const importing = id === "import";
  const reading = id === "chat";
  const onInbox = id === "inbox";
  const reviewing = id === "review" && !!view;
  const onReviews = id === "reviews" || (id === "review" && !view);
  if (reviewing && !tasks.tasks && !tasks.error) return <ListLoadingPlaceholder label="Loading review" />;
  const reviewed = reviewing ? tasks.tasks?.find((t) => t.id === view) : undefined;
  const item = id === "item" ? library.items?.find((f) => f.id === view) : undefined;
  if (id === "item" && !library.items && !library.error) return <ListLoadingPlaceholder label="Loading file" />;
  // A file that is gone shows the list instead.
  const onLibrary = ["library", "search"].includes(id) || (id === "item" && !item);
  const task = id === "task" ? tasks.tasks?.find((t) => t.id === view) : undefined;
  // A task still loading, or gone, shows the list instead.
  const onTasks = id === "tasks" || (id === "task" && !task);
  // An unknown address opens Everything, like an empty one.
  const channel = channels.find((c) => c.id === (task?.channelId ?? reviewed?.channelId ?? item?.channelId ?? (reading ? chat?.channelId : null) ?? (onTasks || id === "library" ? view : id))) ?? everything;
  const settings = creating || (!task && !onTasks && !onLibrary && !item && !importing && !reading && !reviewing && view === "settings");
  const chatting = !settings && !task && !onTasks && !onLibrary && !item && !importing && !reading && !reviewing && !onReviews && !onInbox;
  const all = channel.kind === "everything";
  const newGroup = creating ? channels.find((c) => c.id === view)?.group : undefined;
  const title = task ? task.title : reviewing ? "Review" : onInbox ? "Inbox" : onReviews ? "Reviews" : item ? item.title : onLibrary ? (all ? "Library" : `${channel.name} library`) : reading ? (chat?.title ?? "Chat") : importing ? "Continue a Claude Code chat" : creating ? (newGroup ? `New channel in ${newGroup}` : "New channel") : onTasks ? (all ? "Tasks" : `${channel.name} tasks`) : channel.name;
  const waiting = tasks.waiting.filter((t) => all || t.channelId === channel.id).length;
  const working =
    channel.status === "working" ||
    channel.status === "switching" ||
    !!tasks.tasks?.some((t) => t.state === "working" && (all || t.channelId === channel.id));
  /** A task opened from a channel's chat, shown beside it. */
  const side = chatting && view === "task" ? tasks.tasks?.find((t) => t.id === adding) : undefined;
  const openBeside = (next: string) => open(next.startsWith("task/") ? `${channel.id}/${next}` : next);
  // A task's own address does not say which list it was opened from.
  if (onTasks) listed.current = channel.id;
  const listChannel = task ? (channels.find((c) => c.id === listed.current) ?? channel) : channel;
  const listing = onTasks || (!!task && !task.code);
  const openSettings = () => open(`${channel.id}/settings`);
  const list = (header?: string) => (
    <TaskList
      key={listChannel.id}
      tasks={tasks.tasks}
      items={library.items}
      error={tasks.error}
      channels={channels}
      channel={listChannel}
      selectedId={task?.id}
      adding={onTasks && adding === "add"}
      header={header}
      open={chatting ? openBeside : open}
    />
  );
  const toggle = (
    <IconButton
      icon={task?.code ? "Code" : "ListTodo"}
      label={`${showTasks ? "Hide" : "Show"} ${task?.code ? "changes" : "tasks"}`}
      className={cn("hidden @4xl:inline-flex", GLASS)}
      onClick={() => {
        localStorage.setItem(TASKS_OPEN, showTasks ? "no" : "yes");
        setShowTasks(!showTasks);
      }}
    />
  );
  return (
    <div className="@container h-full min-h-0" onClickCapture={stay} style={{ "--channel": channel.color } as CSSProperties}>
      <div className="flex h-full min-h-0">
        {listing && (
          // Stays while its tasks are opened one after another. A narrow page has room for one of the two.
          <section aria-label="Task list" className={cn("group/page min-h-0 w-full flex-col border-border-seam @4xl:flex @4xl:w-96 @4xl:shrink-0 @4xl:border-r", task ? "hidden" : "flex")}>
            <header className="flex h-12 shrink-0 items-center gap-2 px-3 @3xl:px-4">
              <h2 className="flex min-w-0 items-center gap-2 text-sm font-medium">
                {listChannel.kind !== "everything" && <ChannelIcon channel={listChannel} />}
                <span className="truncate">{listChannel.kind === "everything" ? "Tasks" : `${listChannel.name} tasks`}</span>
              </h2>
            </header>
            {(menuError ?? error) && <Bar><Problem>{menuError ?? error}</Problem></Bar>}
            {list()}
            {onTasks && <TabBar tab="tasks" waiting={waiting} open={(tab) => back(tab === "chat" ? channel.id : `${tab}/${channel.id}`)} />}
          </section>
        )}
        <section aria-label={title} className={cn("group/page relative isolate min-h-0 min-w-0 flex-1 flex-col", onTasks || side ? "hidden @4xl:flex" : "flex")}>
          {!settings && <Beam active={working} />}
          {task ? (
            <TaskPage key={task.id} task={task} tasks={tasks.tasks ?? []} scope={listChannel.kind === "everything" ? null : listChannel.id} open={open} onBack={() => back(task.parentId ? `task/${task.parentId}` : `tasks/${listChannel.id}`)} extra={task.code && toggle} beside={showTasks} refetch={tasks.refetch} />
          ) : onTasks ? (
            <p className="m-auto p-4 text-sm text-muted-foreground">Choose a task to see it here.</p>
          ) : reviewing ? (
            <ReviewPage key={view} id={view} task={reviewed} open={open} onBack={() => back(reviewed ? `task/${reviewed.id}` : "reviews")} />
          ) : item ? (
            <ItemPage key={item.id} item={item} start={adding} channel={channel} open={open} onBack={() => back(`library/${item.channelId}`)} />
          ) : (
            <>
              <header className="flex h-12 shrink-0 items-center gap-2 px-2 @3xl:px-4">
                {(settings || importing || reading) && <IconButton icon="ChevronLeft" label="Back" onClick={() => reading ? history.back() : back(importing ? NEW : creating ? "" : channel.id)} />}
                <h2 className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium">
                  {chatting ? (
                    <ChannelMenu
                      channel={channel}
                      groups={groupsOf(channels)}
                      open={open}
                      onError={setMenuError}
                      refetch={refetch}
                    />
                  ) : (
                    <>
                      {!creating && !importing && !onInbox && !onReviews && !(onLibrary && all) && <ChannelIcon channel={channel} className="ml-1" />}
                      <span className="truncate">{title}</span>
                    </>
                  )}
                </h2>
                {creating && (
                  <Button variant="ghost" size="sm" className={cn("text-muted-foreground", TOUCH)} onClick={() => open("import")}>
                    Continue a Claude Code chat
                  </Button>
                )}
                {chatting && !side && toggle}
              </header>
              {chatting && !all && view === "delete" && (
                <DeleteChannel
                  // Not the bare id: the chat below has that key, and React leaves one of two equal keys on screen.
                  key={`delete-${channel.id}`}
                  channel={channel}
                  onDone={(deleted) => {
                    back(deleted ? "" : channel.id);
                    if (deleted) void refetch();
                  }}
                />
              )}
              {chatting && !all && view === "group" && (
                <Bar>
                  <NameForm
                    label="New group name"
                    onDone={(group) => {
                      if (!group) return back(channel.id);
                      rpc.call("set_group", { id: channel.id, group }).then(() => (back(channel.id), refetch()), (cause) => setMenuError(messageOf(cause)));
                    }}
                  />
                </Bar>
              )}
              {(menuError ?? error) && <Bar><Problem>{menuError ?? error}</Problem></Bar>}
              {onInbox ? (
                <InboxPage channels={channels} tasks={tasks} open={open} />
              ) : onReviews ? (
                <ReviewsPage open={open} />
              ) : onLibrary ? (
                <LibraryPage key={channel.id} library={library} channels={channels} channel={channel} focus={id === "search"} open={open} />
              ) : reading ? (
                chat?.threadId === view ? <ChatView threadId={view} /> : !menuError && <ListLoadingPlaceholder label="Loading chat" />
              ) : importing ? (
                <ImportPage agent={everything.providerId && (everything.providerId === "claude-code" ? "Claude" : "Pi")} open={back} />
              ) : settings ? (
                <SettingsForm
                  key={creating ? NEW : channel.id}
                  channel={creating ? null : channel}
                  defaults={everything}
                  group={newGroup}
                  onSaved={back}
                  refetch={refetch}
                />
              ) : (
                <Chat key={channel.id} channel={channel} openSettings={openSettings} />
              )}
              {!settings && !importing && !reading && !onReviews && !onInbox && (
                <TabBar
                  tab={onLibrary ? "library" : "chat"}
                  waiting={waiting}
                  open={(tab) => back(tab === "chat" ? channel.id : `${tab}/${channel.id}`)}
                />
              )}
            </>
          )}
        </section>
        {side ? (
          <aside aria-label="Task" style={{ "--channel": channels.find((c) => c.id === side.channelId)?.color } as CSSProperties} className="group/page flex w-full min-w-0 flex-col border-border-seam @4xl:w-[42%] @4xl:max-w-xl @4xl:shrink-0 @4xl:border-l">
            <TaskPage key={side.id} task={side} tasks={tasks.tasks ?? []} scope={all ? null : channel.id} open={openBeside} onBack={() => back(side.parentId ? `${channel.id}/task/${side.parentId}` : channel.id)} extra={null} beside={false} refetch={tasks.refetch} />
          </aside>
        ) : (chatting || task?.code) && showTasks && (
          <aside aria-label={task?.code ? "Changes" : "Tasks"} className={cn("hidden shrink-0 flex-col border-l border-border-seam @4xl:flex", task?.code ? "w-[46%] max-w-2xl" : "w-80")}>
            {task?.code ? <Changes key={task.id} id={task.id} task={task} /> : list("h-12")}
          </aside>
        )}
      </div>
    </div>
  );
}

/** Counts what waits for the user, as the badges inside the page do. */
function useWaitingBadge() {
  const { channels } = useChannels("");
  const { waiting } = useTasks("");
  const { reviews } = useLinked("");
  const count = waitingFor(inboxOf({ waiting, channels: channels ?? [], reviews }));
  return count > 0 ? { count, label: `${count} waiting for you` } : null;
}

export default definePluginApp((app) => {
  registerCommands(app);
  app.slots.navPanel({
    id: PANEL,
    title: "Hearth",
    icon: "MessageSquare",
    path: PANEL,
    component: ChannelsPanel,
    experimental_useBadge: useWaitingBadge,
    experimental_sidebar: ChannelsSidebar,
  });
});
