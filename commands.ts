import type { PluginAppBuilder } from "@get-bb/plugin-sdk/app";

export const PANEL = "channels";

/** What the open Hearth page shows, for commands that act on it. The page keeps it current. */
export const page = {
  open: false,
  /** Null on a page about no channel, such as All tasks. */
  channelId: null as string | null,
  onTasks: false,
  /** Channels in the order they are listed. */
  order: [] as string[],
};

/** Cmd+Option is free of bb's own shortcuts. Everything here can be rebound in bb's Settings, Keyboard. */
export function registerCommands(app: PluginAppBuilder) {
  type Context = Parameters<Parameters<typeof app.commands.register>[0]["run"]>[0];
  const add = (id: string, title: string, key: string, subPath: () => string | null, isAvailable?: () => boolean) =>
    app.commands.register({
      id,
      title: `Hearth: ${title}`,
      defaultShortcut: { key, mod: true, alt: true },
      isAvailable,
      run({ navigate }: Context) {
        const to = subPath();
        if (to !== null) navigate.toPluginPanel(PANEL, { subPath: to });
      },
    });
  const step = (by: number) => () => {
    const { order } = page;
    if (!page.open || !order.length) return "";
    const from = order.indexOf(page.channelId ?? "");
    return order[(from + by + order.length) % order.length]!;
  };
  const current = () => (page.open ? page.channelId : null) ?? "everything";

  add("everything", "Go to Everything", "e", () => "");
  add("next", "Next channel", "ArrowDown", step(1));
  add("previous", "Previous channel", "ArrowUp", step(-1));
  add("new", "New channel", "n", () => "new");
  add("toggle-tasks", "Switch between chat and tasks", "t", () => (page.open && page.onTasks ? current() : `tasks/${current()}`));
  add("inbox", "Inbox", "b", () => "inbox");
  add("library", "Library", "l", () => "library");
  add("search", "Search channels, chats, tasks and files", "f", () => "search");
  add("add-task", "Add a task", "a", () => {
    // On a wide screen the box is already beside the chat.
    const box = Array.from(document.querySelectorAll<HTMLElement>("[data-channels-add-task]")).find((el) => el.offsetParent);
    if (!page.open || !box) return `tasks/${current()}/add`;
    box.focus();
    return null;
  });
  for (let n = 1; n <= 9; n++)
    add(`go-${n}`, `Go to channel ${n}`, String(n), () => page.order[n] ?? null, () => page.open && n < page.order.length);
}
