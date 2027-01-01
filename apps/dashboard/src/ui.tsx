import {
  CircleAlert,
  Inbox,
  LoaderCircle,
  type LucideIcon,
  Monitor,
  Moon,
  Sun,
} from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { createContext, type ReactNode, useContext, useState } from "react";

export function Brand() {
  return (
    <span className="brand">
      <img src="/mark.svg" width="25" height="25" alt="" />
      Sendock
    </span>
  );
}
export function Page({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{title}</h1>
          {description && <p className="muted">{description}</p>}
        </div>
        {action}
      </header>
      {children}
    </div>
  );
}
export { Dialog } from "./components/ui/dialog";
export function Panel({
  title,
  icon: Icon,
  children,
}: {
  title: string;
  icon: LucideIcon;
  children: ReactNode;
}) {
  return (
    <section className="panel" aria-label={title}>
      <header className="panel-head">
        <Icon size={17} aria-hidden />
        <h2>{title}</h2>
      </header>
      {children}
    </section>
  );
}

export function Empty({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <Inbox size={22} aria-hidden />
      <h3>{title}</h3>
      <p className="muted">{description}</p>
      {action}
    </div>
  );
}
export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div role="alert" className="notice error">
      <CircleAlert size={16} />
      <span>
        {error instanceof Error ? error.message : "Something went wrong. Please try again."}
      </span>
      {retry && (
        <button className="btn" type="button" onClick={retry}>
          Retry
        </button>
      )}
    </div>
  );
}
export function Loading() {
  return (
    <div className="loading" role="status">
      <LoaderCircle className="animate-spin" size={17} /> Loading…
    </div>
  );
}
const themes = [
  ["system", Monitor],
  ["light", Sun],
  ["dark", Moon],
] as const;
type ThemeMode = (typeof themes)[number][0];
const ThemePreference = createContext<{
  selected: ThemeMode;
  change: (mode: ThemeMode) => void;
} | null>(null);
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [selected, setSelected] = useState<ThemeMode>(() => {
    const stored = localStorage.getItem("sendock-theme");
    return stored === "light" || stored === "dark" ? stored : "system";
  });
  function change(mode: ThemeMode) {
    localStorage.setItem("sendock-theme", mode);
    setSelected(mode);
    document.documentElement.dataset.theme =
      mode === "system"
        ? matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light"
        : mode;
  }
  return (
    <ThemePreference.Provider value={{ selected, change }}>{children}</ThemePreference.Provider>
  );
}
export function Theme() {
  const preference = useContext(ThemePreference);
  if (!preference) throw new Error("Missing theme provider");
  return (
    <fieldset className="theme-controls" aria-label="Appearance">
      {themes.map(([mode, Icon]) => (
        <button
          key={mode}
          type="button"
          title={mode}
          aria-label={`${mode} theme`}
          aria-pressed={preference.selected === mode}
          onClick={() => preference.change(mode)}
        >
          <Icon size={15} />
        </button>
      ))}
    </fieldset>
  );
}
export function Menu({
  trigger,
  children,
  side = "bottom",
}: {
  trigger: ReactNode;
  children: ReactNode;
  side?: "bottom" | "top";
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" sideOffset={6} align="start" side={side}>
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
export const Item = DropdownMenu.Item;
export const Divider = DropdownMenu.Separator;
