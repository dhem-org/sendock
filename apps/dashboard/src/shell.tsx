import { emailFilters, resourceId } from "@sendock/contracts";
import { useQueryClient } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Link,
  Navigate,
  Outlet,
  RouterProvider,
  useNavigate,
  useParams,
  useRouterState,
} from "@tanstack/react-router";
import {
  Ban,
  Menu as Bars,
  ChartColumn,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Command,
  CreditCard,
  Globe2,
  KeyRound,
  LayoutGrid,
  LogOut,
  Mail,
  Plus,
  Search,
  Settings2,
  ShieldCheck,
  Ticket,
  Users,
  WebhookIcon,
  X,
} from "lucide-react";
import { Dialog as Drawer } from "radix-ui";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { Center, Join } from "./account";
import { Domains, Emails, Keys, Overview } from "./sending";
import { Settings } from "./settings";
import { Suppressions } from "./suppressions";
import { Brand, Dialog, Divider, Empty, Item, Menu, Theme } from "./ui";
import { Usage } from "./usage";
import { useBilling } from "./use-billing";
import { Webhooks } from "./webhooks";
import { type Requester, useSession, useWorkspace, Workspace } from "./workspace";

const entries = [
  ["overview", "Overview", LayoutGrid, null],
  ["emails", "Emails", Mail, "emails:read"],
  ["contacts", "Contacts", Users, "contacts:read"],
  ["domains", "Domains", Globe2, "domains:manage"],
  ["keys", "API Keys", KeyRound, "keys:manage"],
  ["webhooks", "Webhooks", WebhookIcon, "webhooks:manage"],
  ["suppressions", "Suppressions", Ban, "suppressions:manage"],
  ["usage", "Usage", ChartColumn, "usage:read"],
  ["billing", "Billing", CreditCard, null],
  ["settings", "Settings", Settings2, null],
] as const;
const root = createRootRoute({ component: Outlet, notFoundComponent: Home });
const home = createRoute({ getParentRoute: () => root, path: "/", component: Home });
const workspace = createRoute({ getParentRoute: () => root, path: "$orgId", component: Frame });
const emails = createRoute({
  getParentRoute: () => workspace,
  path: "emails",
  component: Emails,
  validateSearch: (search) => {
    const result = emailFilters.extend({ messageId: resourceId.optional() }).safeParse(search);
    return result.success ? result.data : {};
  },
});
const router = createRouter({
  routeTree: root.addChildren([
    home,
    workspace.addChildren([
      createRoute({ getParentRoute: () => workspace, path: "overview", component: Overview }),
      emails,
      createRoute({
        getParentRoute: () => workspace,
        path: "contacts",
        component: lazyRouteComponent(() => import("./marketing")),
      }),
      createRoute({ getParentRoute: () => workspace, path: "usage", component: Usage }),
      createRoute({
        getParentRoute: () => workspace,
        path: "billing",
        component: lazyRouteComponent(() => import("./billing")),
      }),
      createRoute({
        getParentRoute: () => workspace,
        path: "suppressions",
        component: Suppressions,
      }),
      createRoute({ getParentRoute: () => workspace, path: "webhooks", component: Webhooks }),
      createRoute({ getParentRoute: () => workspace, path: "domains", component: Domains }),
      createRoute({ getParentRoute: () => workspace, path: "keys", component: Keys }),
      createRoute({ getParentRoute: () => workspace, path: "settings", component: Settings }),
    ]),
  ]),
  defaultNotFoundComponent: Home,
});
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
const SessionNotice = createContext<ReactNode>(null);
export function Shell({ sessionNotice }: { sessionNotice: ReactNode }) {
  return (
    <SessionNotice.Provider value={sessionNotice}>
      <RouterProvider router={router} />
    </SessionNotice.Provider>
  );
}

function Home() {
  const { user, organizations, allowCreate, signOut } = useSession();
  const notice = useContext(SessionNotice);
  const [dialog, setDialog] = useState<"create" | "join">();
  const org =
    organizations.find((o) => o.id === localStorage.getItem(`sendock-org:${user.id}`)) ??
    organizations[0];
  if (org) return <Navigate to="/$orgId/overview" params={{ orgId: org.id }} replace />;
  return (
    <Center>
      <h1>Welcome to Sendock</h1>
      {notice}
      <p className="muted">
        Signed in as {user.email}.{" "}
        {allowCreate
          ? "Create an organization or join an existing team."
          : "Ask your operator for a setup code or your team for an invitation."}
      </p>
      {allowCreate && (
        <button className="btn primary" type="button" onClick={() => setDialog("create")}>
          Create organization
        </button>
      )}
      <button className="btn" type="button" onClick={() => setDialog("join")}>
        Enter invitation or setup code
      </button>
      <button className="text-link" type="button" onClick={signOut}>
        Sign out
      </button>
      {dialog && <Join newOrg={dialog === "create"} close={() => setDialog(undefined)} />}
    </Center>
  );
}
function Frame() {
  const { orgId } = useParams({ from: "/$orgId" });
  const session = useSession();
  const notice = useContext(SessionNotice);
  const org = session.organizations.find((v) => v.id === orgId);
  if (!org)
    return (
      <Center>
        {notice}
        <Empty
          title="Organization unavailable"
          description="Check your membership or switch organizations."
          action={
            <a className="btn" href="/">
              Your organizations
            </a>
          }
        />
      </Center>
    );
  const request: Requester = (path, ...rest) =>
    session.api(`/organizations/${org.id}${path}`, ...rest);
  return (
    <Workspace.Provider value={{ ...session, org, request }}>
      <Layout key={org.id} orgId={org.id} />
    </Workspace.Provider>
  );
}
function BillingNotice() {
  const { org } = useWorkspace();
  const { data, error } = useBilling();
  if (error || !data || (!data.warning && data.usage.threshold === null)) return null;
  return (
    <div className="session-notice">
      <div className={data.warning ? "notice error flex-wrap" : "notice flex-wrap"} role="status">
        <span>
          {data.warning ||
            `You’ve reached ${data.usage.threshold}% of your included emails this period.`}
        </span>
        <Link className="underline" to="/$orgId/billing" params={{ orgId: org.id }}>
          Review billing
        </Link>
      </div>
    </div>
  );
}
function Layout({ orgId }: { orgId: string }) {
  const { organizations, user, config, allowCreate, account, signOut } = useSession();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const { org } = useWorkspace();
  const notice = useContext(SessionNotice);
  const path = useRouterState({ select: (s) => s.location.pathname });
  const drawerTrigger = useRef<HTMLButtonElement>(null);
  const [drawer, setDrawer] = useState(false);
  const [modal, setModal] = useState<"jump" | "join" | "create" | "security">();
  const [filter, setFilter] = useState("");
  const available = entries.filter(([slug, , , permission]) =>
    slug === "billing"
      ? config.hostedBilling && org.role === "owner"
      : !permission || org.permissions.includes(permission),
  );
  const current = available.find(([slug]) => path.replace(/\/$/, "") === `/${orgId}/${slug}`);
  const result = available.filter(([, title]) =>
    title.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const jump = useCallback(() => {
    setFilter("");
    setDrawer(false);
    setModal("jump");
  }, []);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        if (!document.querySelector('[role="dialog"], [role="menu"]')) jump();
      }
    };
    window.addEventListener("keydown", keys);
    localStorage.setItem(`sendock-org:${user.id}`, orgId);
    return () => window.removeEventListener("keydown", keys);
  }, [orgId, user.id, jump]);
  useEffect(() => {
    document.title = `${current?.[1] ?? "Sendock"} · ${org.name} · Sendock`;
  }, [current, org.name]);
  const close = () => {
    setDrawer(false);
    setModal(undefined);
  };
  function select(id: string) {
    close();
    if (id !== orgId) cache.removeQueries({ queryKey: [orgId] });
    void navigate({ to: "/$orgId/overview", params: { orgId: id } });
  }
  const links = (items: typeof available) =>
    items.map(([slug, title, Icon]) => (
      <Link
        key={slug}
        to={`/$orgId/${slug}`}
        params={{ orgId }}
        onClick={close}
        className="nav-link"
      >
        <Icon size={17} />
        {title}
      </Link>
    ));
  const sidebar = (
    <>
      <div className="side-brand">
        <Brand />
        {drawer && (
          <button
            className="btn ghost icon"
            aria-label="Close navigation"
            type="button"
            onClick={close}
          >
            <X />
          </button>
        )}
      </div>
      <Menu
        trigger={
          <button
            className="org-picker"
            type="button"
            aria-label={`Switch organization: ${org.name}`}
          >
            <span className="avatar org-icon">{org.name[0]?.toUpperCase()}</span>
            <span className="truncate">{org.name}</span>
            <ChevronsUpDown size={15} />
          </button>
        }
      >
        <div className="menu-label">Organizations</div>
        {organizations.map((item) => (
          <Item key={item.id} onSelect={() => select(item.id)}>
            <span className="truncate">{item.name}</span>
            {item.id === orgId && <Check size={15} />}
          </Item>
        ))}
        <Divider />
        {allowCreate && (
          <Item
            onSelect={() => {
              setDrawer(false);
              setModal("create");
            }}
          >
            <Plus />
            Create organization
          </Item>
        )}
        <Item
          onSelect={() => {
            setDrawer(false);
            setModal("join");
          }}
        >
          <Ticket />
          Enter invitation code
        </Item>
      </Menu>
      <nav aria-label="Workspace">
        <p className="nav-label">Workspace</p>
        {links(available.filter(([slug]) => slug !== "settings"))}
        <div className="nav-rule" />
        {links(available.filter(([slug]) => slug === "settings"))}
      </nav>
      <div className="side-foot">
        <div className="row justify-between appearance">
          <span>Theme</span>
          <Theme />
        </div>
        <Menu
          side="top"
          trigger={
            <button type="button" className="account-picker" aria-label="Account menu">
              <span className="avatar">{user.name[0]?.toUpperCase()}</span>
              <span className="min-w-0 text-left">
                <span className="block truncate">{user.name}</span>
                <small className="block truncate muted">{user.email}</small>
              </span>
              <ChevronsUpDown size={14} />
            </button>
          }
        >
          <div className="menu-label truncate">{user.email}</div>
          <Divider />
          {config.auth.mode === "standalone" && (
            <Item
              onSelect={() => {
                setDrawer(false);
                setModal("security");
              }}
            >
              <ShieldCheck />
              Session security
            </Item>
          )}
          <Item onSelect={() => void signOut()}>
            <LogOut />
            Sign out
          </Item>
        </Menu>
      </div>
    </>
  );
  return (
    <div className="shell">
      <a className="skip" href="#main">
        Skip navigation
      </a>
      <aside className="sidebar desktop">{sidebar}</aside>
      <div className="canvas">
        <header className="topbar">
          <button
            type="button"
            className="btn icon ghost mobile"
            ref={drawerTrigger}
            aria-label="Open navigation"
            onClick={() => setDrawer(true)}
          >
            <Bars />
          </button>
          <img className="mobile" src="/mark.svg" width="22" height="22" alt="Sendock" />
          <span className="truncate muted">{org.name}</span>
          <ChevronRight className="muted" size={13} />
          <span className="shrink-0">{current?.[1]}</span>
          <button aria-label="Jump to page" className="jump" type="button" onClick={jump}>
            <Search size={15} />
            <span>Jump to…</span>
            <kbd>
              <Command size={11} /> K
            </kbd>
          </button>
        </header>
        <main id="main" tabIndex={-1}>
          {notice && <div className="session-notice">{notice}</div>}
          {config.hostedBilling && org.role === "owner" && current?.[0] === "overview" && (
            <BillingNotice />
          )}
          {current ? (
            <Outlet />
          ) : (
            <Empty
              title="Page unavailable"
              description="This page isn’t available for your role."
              action={
                <Link className="btn" to="/$orgId/overview" params={{ orgId }}>
                  Back to overview
                </Link>
              }
            />
          )}
        </main>
      </div>
      <Drawer.Root open={drawer} onOpenChange={setDrawer}>
        <Drawer.Portal>
          <Drawer.Overlay className="overlay" />
          <Drawer.Content
            className="sidebar drawer"
            aria-describedby={undefined}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (document.activeElement === document.body) drawerTrigger.current?.focus();
            }}
          >
            <Drawer.Title className="sr-only">Navigation</Drawer.Title>
            {sidebar}
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>
      {(modal === "join" || modal === "create") && (
        <Join newOrg={modal === "create"} close={close} />
      )}
      {modal === "security" && (
        <Dialog
          title="Session security"
          description="Sign out on all other browsers and devices. This session will stay active."
          onClose={close}
        >
          <button
            type="button"
            className="btn"
            onClick={async () => {
              try {
                await account("/revoke-other-sessions", {});
                toast.success("Other sessions signed out.");
                close();
              } catch {
                toast.error("Could not revoke sessions. Sign in again.");
              }
            }}
          >
            Sign out other sessions
          </button>
        </Dialog>
      )}
      {modal === "jump" && (
        <Dialog title="Jump to" onClose={close}>
          <input
            aria-label="Find a page"
            placeholder="Find a page…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              const first = result[0];
              if (e.key === "Enter" && first) {
                close();
                void navigate({ to: `/$orgId/${first[0]}`, params: { orgId } });
              }
            }}
          />
          <div>{result.length ? links(result) : <p className="muted">No matching pages</p>}</div>
        </Dialog>
      )}
    </div>
  );
}
