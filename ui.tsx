import { Children, useState, type ReactNode } from "react";
import { ActivityMotion } from "@/components/ui/activity-motion";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SettingsRowList, SettingsWithControl } from "@/components/ui/settings-section";
import { cn } from "@/lib/utils";

/** bb's touch sizes are 36 to 40 px. Phones are this plugin's main use, so go to 44. */
export const TOUCH = "max-md:pointer-coarse:h-11";
const ROW =
  "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors duration-150 hover:duration-0 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:min-h-11";

export { message as messageOf } from "./lib/message";

export function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}

export function Row({ active, onClick, children }: { active?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      className={cn(ROW, active ? "bg-foreground/9 text-foreground shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--foreground)_7%,transparent)]" : "hover:bg-state-hover")}
    >
      {children}
    </button>
  );
}

export function IconButton({ icon, label, className, onClick, ...rest }: {
  icon: string;
  label: string;
  className?: string;
  disabled?: boolean;
  "aria-pressed"?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={label}
      className={cn("size-7 shrink-0 text-muted-foreground max-md:pointer-coarse:size-11", className)}
      onClick={onClick}
      {...rest}
    >
      <Icon name={icon} />
    </Button>
  );
}

/** A one-line name box. Escape or an empty name cancels. */
export function NameForm({ label, initial = "", onDone }: { label: string; initial?: string; onDone: (name: string | null) => void }) {
  const [name, setName] = useState(initial);
  return (
    <form
      className="flex min-w-0 flex-1 items-center gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        onDone(name.trim() || null);
      }}
      onKeyDown={(event) => event.key === "Escape" && onDone(null)}
    >
      <Input
        autoFocus
        aria-label={label}
        placeholder={label}
        className={cn("h-8 min-w-0 flex-1", TOUCH)}
        value={name}
        maxLength={60}
        onChange={(event) => setName(event.target.value)}
        onFocus={(event) => event.target.select()}
      />
      <Button type="submit" variant="ghost" size="icon" aria-label="Save" className="size-7 shrink-0 max-md:pointer-coarse:size-11">
        <Icon name="Check" />
      </Button>
      <IconButton icon="X" label="Cancel" onClick={() => onDone(null)} />
    </form>
  );
}

export function SectionLabel({ children }: { children: ReactNode }) {
  return <h3 className="px-2 pb-1 text-xs font-semibold text-muted-foreground">{children}</h3>;
}

/** A bar under the page header, for notices and actions. */
export function Bar({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 border-b border-border-seam px-4 py-2 text-sm">{children}</div>;
}

export function Spinner({ label }: { label: string }) {
  return (
    <ActivityMotion
      motion="spin"
      icon="Loading"
      className="shrink-0"
      iconClassName="size-4 text-timeline-accent"
      role="img"
      aria-label={label}
    />
  );
}

export function Switch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors duration-150 before:absolute before:-inset-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        checked ? "bg-success" : "bg-foreground/25",
      )}
    >
      <span className={cn("size-4 rounded-full bg-white shadow-sm motion-safe:transition-transform", checked && "translate-x-4")} />
    </button>
  );
}

/** How many things need the user. Draws nothing for none. */
export function Count({ value, label }: { value: number; label: (value: number) => string }) {
  if (value === 0) return null;
  return (
    <span
      role="img"
      aria-label={label(value)}
      className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-attention px-1.5 text-xs font-semibold tabular-nums text-attention-foreground"
    >
      {value}
    </span>
  );
}

const RISK = { low: "text-success-foreground", medium: "text-warning-text", high: "text-destructive-text", critical: "text-destructive-text" };

/** The same words and colors in every list. */
export function RiskLabel({ level }: { level: keyof typeof RISK }) {
  return <span className={cn("shrink-0 text-xs font-semibold", RISK[level])}>{level[0]!.toUpperCase() + level.slice(1)} risk</span>;
}

/** Mixed with the text color, so any channel color stays visible in light and dark. */
export const tint = (color: string) => `color-mix(in oklab, ${color} 78%, var(--foreground))`;

/** Buttons and tabs that float on the page like small pieces of glass. */
export const GLASS =
  "rounded-full bg-foreground/7 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--foreground)_8%,transparent),inset_0_1px_0_color-mix(in_oklab,var(--background)_20%,transparent)] dark:shadow-[inset_0_0_0_1px_rgb(255_255_255/0.07),inset_0_1px_0_rgb(255_255_255/0.08)]";

const light = (percent: number) => `color-mix(in oklab, var(--beam) ${percent}%, transparent)`;
const fade = (shape: string) => ({ maskImage: shape, WebkitMaskImage: shape });
// Two sets of rays with different spacing, so they never line up into a pattern.
const RAYS = [[5, 34], [8, 44]]
  .map(([gap, strength]) => `repeating-conic-gradient(from 122deg at 50% -7rem, transparent 0deg, ${light(strength!)} ${gap! * 0.3}deg, transparent ${gap! * 0.7}deg, transparent ${gap}deg)`)
  .join();
// Each speck repeats at its own large size, so no grid shows.
const DUST = [[211, 12, 30], [283, 71, 14], [337, 38, 52], [263, 88, 66], [389, 55, 8], [307, 24, 80], [241, 47, 38]];
const SPECKS = DUST.map(([size, x, y]) => `radial-gradient(circle at ${x}% ${y}%, color-mix(in oklab, var(--channel) 50%, white) 0 0.5px, transparent 1.3px) 0 0 / ${size}px ${size}px`).join();

/** Light falling from the top of the page in the channel's color, held to a brightness text stays readable on. It breathes, and its dust falls, while an agent works. */
export function Beam({ active }: { active: boolean }) {
  return (
    <div
      aria-hidden="true"
      data-active={active || undefined}
      className="channels-beam pointer-events-none absolute inset-x-0 top-0 -z-10 h-80 overflow-hidden opacity-35 [--beam:oklch(from_var(--channel)_max(l,0.62)_c_h)] dark:opacity-75 dark:[--beam:oklch(from_var(--channel)_min(l,0.55)_c_h)] @3xl:dark:opacity-100"
    >
      <style>{`
        @keyframes channels-breathe { 50% { opacity: 0.45 } }
        @keyframes channels-fall { to { background-position: ${DUST.map(([size]) => `0 ${size}px`).join()} } }
        @media (prefers-reduced-motion: no-preference) {
          .channels-beam[data-active] > .rays { animation: channels-breathe 4s ease-in-out infinite }
          .channels-beam[data-active] > .dust { animation: channels-fall 24s linear infinite }
        }
      `}</style>
      <div className="absolute inset-0" style={{ background: `radial-gradient(17rem 6rem at 50% 0, ${light(60)}, transparent), radial-gradient(24rem 18rem at 50% 0, ${light(16)}, transparent)` }} />
      <div className="rays absolute inset-0" style={{ background: RAYS, ...fade("radial-gradient(17rem 19rem at 50% 0, black, rgb(0 0 0 / 0.35) 35%, transparent)") }} />
      <div className="dust absolute inset-0 hidden dark:block" style={{ background: SPECKS, ...fade("radial-gradient(16rem 18rem at 50% 0, black, transparent)") }} />
      <div className="absolute inset-x-0 top-0 h-px" style={{ background: `linear-gradient(90deg, transparent 15%, ${light(90)} 50%, transparent 85%)` }} />
    </div>
  );
}

/** The channel's icon on a lit tile of its color. */
export function ChannelIcon({ channel, className }: { channel: { icon: string; color: string }; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex size-6 shrink-0 items-center justify-center rounded-[28%]", className)}
      style={{
        color: tint(channel.color),
        background: `linear-gradient(color-mix(in oklab, ${channel.color} 30%, transparent), color-mix(in oklab, ${channel.color} 12%, transparent))`,
        boxShadow: `inset 0 0 0 1px color-mix(in oklab, ${channel.color} 22%, transparent), inset 0 1px 0 color-mix(in oklab, ${channel.color} 45%, transparent)`,
      }}
    >
      <Icon name={channel.icon} className="size-[62%]" />
    </span>
  );
}

/** Fades a row in when it appears. */
export const APPEAR = "motion-safe:transition-[opacity,translate] motion-safe:duration-200 motion-safe:starting:-translate-y-1 motion-safe:starting:opacity-0";

export type Choice = { id: string; name: string };

export function Picker({ label, value, options, onChange, disabled, placeholder = "Choose", className }: {
  label: string;
  value: string;
  options: Choice[];
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
}) {
  // Keep showing a saved value that bb no longer offers, instead of silently picking another.
  const known = value === "" || options.some((o) => o.id === value);
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger aria-label={label} className={cn("@min-[36rem]/settings:w-64", TOUCH, className)}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {!known && <SelectItem value={value}>{value} (unavailable)</SelectItem>}
        {options.map((o) => (
          <SelectItem key={o.id} value={o.id}>
            {o.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export const Rows = ({ children }: { children: ReactNode }) => (
  <SettingsRowList>
    {Children.toArray(children).map((child, i) => (
      <div key={i} className="py-3 first:pt-0 last:pb-0">
        {child}
      </div>
    ))}
  </SettingsRowList>
);

export function PickerRow({ description, ...picker }: Parameters<typeof Picker>[0] & { description?: string }) {
  return (
    <SettingsWithControl label={picker.label} description={description}>
      <Picker {...picker} />
    </SettingsWithControl>
  );
}

/** A few choices in one piece of glass. */
export function Tabs<T extends string>({ label, tabs, value, onChange }: { label: string; tabs: readonly T[]; value: T; onChange: (tab: T) => void }) {
  return (
    <div role="group" aria-label={label} className={cn("flex w-full max-w-96 p-0.5", GLASS)}>
      {tabs.map((each) => (
        <Button
          key={each}
          size="sm"
          variant="ghost"
          className={cn("h-7 min-w-0 flex-1 rounded-full px-1 text-muted-foreground dark:text-foreground/85 aria-pressed:bg-card aria-pressed:shadow-sm aria-pressed:hover:bg-card dark:aria-pressed:bg-foreground/14 dark:aria-pressed:hover:bg-foreground/14", TOUCH)}
          aria-pressed={value === each}
          onClick={() => onChange(each)}
        >
          {each}
        </Button>
      ))}
    </div>
  );
}

/** Opens a menu where its children are right-clicked. Touch has no right click, so each action also needs a place that can be tapped. */
export function RightClick({ menu, className, children }: { menu: ReactNode; className?: string; children: ReactNode }) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  return (
    <div
      className={cn("relative", className)}
      onContextMenu={(event) => {
        // Text boxes keep the system's menu, and the innermost item wins.
        // Menus opened from inside count as inside for React, but not for the page.
        if (!menu || !event.currentTarget.contains(event.target as Node) || event.defaultPrevented || (event.target as Element).closest("input, textarea")) return;
        event.preventDefault();
        const box = event.currentTarget.getBoundingClientRect();
        setAt({ left: event.clientX - box.left, top: event.clientY - box.top });
      }}
    >
      {children}
      <DropdownMenu open={at !== null} onOpenChange={(open) => !open && setAt(null)}>
        <DropdownMenuTrigger asChild>
          <span aria-hidden="true" className="pointer-events-none absolute size-0" style={at ?? undefined} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">{menu}</DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
