import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./style.css";
import { type DashboardConfig, dashboardConfig, dashboardSession } from "@sendock/contracts";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Toaster, toast } from "sonner";
import { Account, Center, Join, pendingCode } from "./account";
import { HttpError, requester } from "./client";
import { ErrorState, Loading, ThemeProvider } from "./ui";
import { type Auth, Current } from "./workspace";

const Shell = lazy(() => import("./shell").then((m) => ({ default: m.Shell })));
const Cloud = lazy(() => import("./cloud"));
function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15000 } } });
}
const cache = client();
const channel = "BroadcastChannel" in window ? new BroadcastChannel("sendock-account") : null;
function SignedIn({ auth }: { auth: Auth }) {
  const queries = useQueryClient();
  const api = requester(auth);
  const account = requester(auth, true);
  const session = useQuery({
    queryKey: ["session"],
    queryFn: async () => {
      try {
        return {
          authorized: true,
          session: dashboardSession.parse(await api("/session")),
        } as const;
      } catch (error) {
        // Cache a denial, not the old grants, if a later refresh fails transiently.
        if (error instanceof HttpError && (error.status === 401 || error.status === 403))
          return { authorized: false, error } as const;
        throw error;
      }
    },
    refetchInterval: 60000,
    staleTime: 0,
  });
  const [reauthenticating, setReauthenticating] = useState(false);
  const retry = () => void session.refetch();
  useEffect(() => {
    const reload = () => location.replace("/");
    channel?.addEventListener("message", reload);
    const bfcache = (e: PageTransitionEvent) => {
      if (e.persisted) reload();
    };
    window.addEventListener("pageshow", bfcache);
    return () => {
      channel?.removeEventListener("message", reload);
      window.removeEventListener("pageshow", bfcache);
    };
  }, []);

  if (session.isPending)
    return (
      <Center>
        <Loading />
      </Center>
    );
  const access = session.data;
  if (!access?.authorized) {
    const reauthenticate = auth.reauthenticate;
    if (access?.error.status === 401 && !reauthenticate) return <Account auth={auth} />;
    return (
      <Center>
        <ErrorState error={access?.error ?? session.error} retry={retry} />
        {access && reauthenticate && (
          <button
            className="btn primary"
            type="button"
            disabled={reauthenticating}
            onClick={async () => {
              setReauthenticating(true);
              try {
                await reauthenticate();
              } catch {
                toast.error("Could not sign in again. Try again.");
              } finally {
                setReauthenticating(false);
              }
            }}
          >
            Sign in again
          </button>
        )}
      </Center>
    );
  }
  // Drop cached resources and open dialogs when a grant changes, not on
  // routine profile/progress updates or transient refresh failures.
  const authority = JSON.stringify([
    access.session.user.id,
    access.session.organizations.map(({ id, role, permissions }) => [id, role, permissions]),
  ]);
  const sessionNotice = session.error ? (
    <ErrorState error={new Error("Could not refresh your session.")} retry={retry} />
  ) : null;
  const signOut = async () => {
    try {
      if (auth.signOut) await auth.signOut();
      else await account("/sign-out", {});
      channel?.postMessage("sign-out");

      queries.clear();
      if (!auth.signOut) location.replace("/sign-in");
    } catch {
      toast.error("Could not sign out. Try again.");
    }
  };
  const value = {
    ...access.session,
    config: auth.config,
    ...(auth.reauthenticate ? { reauthenticate: auth.reauthenticate } : {}),
    api,
    account,
    refresh: async () => {
      await session.refetch();
    },
    signOut,
  };
  return (
    <Current.Provider value={value}>
      <PrivateCache key={authority}>
        {pendingCode() || location.pathname === "/join" || location.pathname === "/setup" ? (
          <Join sessionNotice={sessionNotice} />
        ) : (
          <Shell sessionNotice={sessionNotice} />
        )}
      </PrivateCache>
    </Current.Provider>
  );
}
function PrivateCache({ children }: { children: React.ReactNode }) {
  const [scope] = useState(client);
  useEffect(() => () => scope.clear(), [scope]);
  return <QueryClientProvider client={scope}>{children}</QueryClientProvider>;
}
function App() {
  const config = useQuery({
    queryKey: ["config"],
    staleTime: Infinity,
    queryFn: async () => {
      try {
        return dashboardConfig.parse(
          await (await fetch("/config.json", { cache: "no-store" })).json(),
        );
      } catch {
        throw new Error("Cannot load dashboard configuration. Contact your installation operator.");
      }
    },
  });
  if (config.isPending) return <Loading />;
  if (config.error)
    return (
      <Center>
        <ErrorState error={config.error} retry={() => void config.refetch()} />
      </Center>
    );
  const { auth } = config.data;
  if (auth.mode === "logto")
    return <Cloud config={config.data as DashboardConfig & { auth: typeof auth }} app={SignedIn} />;
  if (auth.mode === "standalone" && location.pathname === "/reset-password")
    return <Account auth={{ config: config.data }} />;
  return (
    <SignedIn
      auth={{
        config: config.data,
        ...(auth.mode === "host"
          ? {
              signIn: async () => location.assign(auth.login),
              signOut: async () => location.assign(auth.logout),
            }
          : {}),
      }}
    />
  );
}
const root = document.getElementById("root");
if (!root) throw new Error("Missing root element");
createRoot(root).render(
  <QueryClientProvider client={cache}>
    <ThemeProvider>
      <Suspense fallback={<Loading />}>
        <App />
      </Suspense>
    </ThemeProvider>
    <Toaster position="bottom-right" toastOptions={{ className: "toast" }} />
  </QueryClientProvider>,
);
