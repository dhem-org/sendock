import { acceptInvitation } from "@sendock/contracts";
import { ArrowRight, MailCheck } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { HttpError, requester } from "./client";
import { Brand, Dialog, ErrorState, Theme } from "./ui";
import { type Auth, useSession } from "./workspace";

const params = new URLSearchParams(location.search);
const resetToken =
  location.pathname === "/reset-password"
    ? new URLSearchParams(location.hash.slice(1)).get("token")
    : null;
const codeKey = "sendock-pending";
if (location.pathname === "/join" && /^#[\w-]{43}$/.test(location.hash)) {
  sessionStorage.setItem(codeKey, location.hash.slice(1));
  history.replaceState(null, "", "/join");
}
if (resetToken) history.replaceState(null, "", "/reset-password");
export function pendingCode() {
  return sessionStorage.getItem(codeKey);
}
function returnHome() {
  sessionStorage.removeItem(codeKey);
  location.replace("/");
}
export function Center({ children }: { children: ReactNode }) {
  return (
    <main className="entry">
      <div className="entry-theme">
        <Theme />
      </div>
      <div className="entry-content">
        <Brand />
        {children}
      </div>
    </main>
  );
}
type Fields = { name: string; email: string; password: string; code: string };
const actions = {
  login: "Sign in",
  register: "Create account",
  forgot: "Send reset link",
  reset: "Set new password",
  setup: "Continue",
};
const titles = {
  login: "Sign in to Sendock",
  register: "Create your account",
  forgot: "Recover your account",
  reset: "Set a new password",
  setup: "Set up Sendock",
};
type View = keyof typeof actions;
export function Account({ auth }: { auth: Auth }) {
  const {
    config: { auth: provider },
  } = auth;
  const account = requester(auth, true);
  const [view, setView] = useState<View>(
    location.pathname === "/reset-password"
      ? "reset"
      : location.pathname === "/setup"
        ? "setup"
        : pendingCode() && location.pathname === "/join"
          ? "register"
          : "login",
  );
  const [error, setError] = useState<Error | null>(null);
  const [sent, setSent] = useState(false);
  const [verified, setVerified] = useState(params.has("verified"));
  const {
    register,
    handleSubmit,
    formState: { isSubmitting },
    getValues,
    reset,
  } = useForm<Fields>();
  function change(next: View) {
    setSent(false);
    setError(null);
    setVerified(false);
    reset({ ...getValues(), password: "" });
    setView(next);
  }
  const signup = view === "register";
  const login = view === "login";
  const setup = view === "setup";
  const publicSignup = provider.mode === "standalone" && provider.registration === "public";
  const invited = !!pendingCode();
  const allowSignup = publicSignup || invited;
  const submit = handleSubmit(async ({ email, name, password, code }) => {
    setError(null);
    try {
      if (setup) {
        sessionStorage.setItem(codeKey, code.trim());
        change("register");
        return;
      }
      if (provider.mode !== "standalone") {
        await auth.signIn?.();
        return;
      }
      if (view === "forgot") await account("/request-password-reset", { email });
      else if (view === "reset") {
        await account("/reset-password", { newPassword: password, token: resetToken });
        location.replace("/sign-in?reset=1");
        return;
      } else if (signup) {
        await account("/sign-up/email", { email, name, password }, "POST", {
          "X-Sendock-Invitation": pendingCode() ?? "",
        });
      } else {
        await account("/sign-in/email", { email, password });
        location.replace(
          ["/sign-in", "/join", "/setup", "/reset-password"].includes(location.pathname)
            ? "/"
            : location.pathname,
        );
        return;
      }
      setSent(true);
    } catch (e) {
      setError(e instanceof Error ? e : new Error("Unable to continue."));
    }
  });
  async function resend() {
    try {
      await account("/send-verification-email", { email: getValues("email") });
      toast.success("Check your inbox for a verification link.");
    } catch (e) {
      setError(e as Error);
    }
  }
  async function github() {
    try {
      const { url } = await account<{ url: string }>("/sign-in/social", {
        provider: "github",
        callbackURL: `${location.origin}/`,
      });
      location.assign(url);
    } catch (e) {
      setError(e as Error);
    }
  }
  if (sent)
    return (
      <Center>
        <MailCheck className="accent" />
        <h1>Check your email</h1>
        <p className="muted">
          {signup
            ? "Use the verification link, then sign in here to continue."
            : "If this email belongs to an account, a password reset link is on its way."}
        </p>
        <button className="btn" onClick={() => change("login")} type="button">
          Back to sign in
        </button>
      </Center>
    );
  const external = provider.mode !== "standalone";
  const invalidReset = view === "reset" && !resetToken;
  return (
    <Center>
      <div>
        <h1>{external && !setup ? titles.login : titles[view]}</h1>
        <p className="muted mt-1">
          {setup
            ? "Enter the one-time code from your installation operator."
            : invited
              ? "Use the email address your invitation was issued to."
              : view === "forgot"
                ? "Enter your email to request a password reset link."
                : login
                  ? "Continue to your organizations."
                  : signup
                    ? "Start with your name and email address."
                    : ""}
        </p>
      </div>
      {verified && <div className="notice">Email verified. You can now sign in.</div>}
      {params.has("reset") && login && (
        <div className="notice">Password updated. Sign in again.</div>
      )}
      {(params.has("error") || invalidReset) && (
        <div role="alert" className="notice error">
          This link is invalid or expired. Request a new one.
        </div>
      )}
      <form className="stack" onSubmit={submit}>
        {setup ? (
          <label className="field">
            Setup code
            <input
              type="password"
              autoComplete="off"
              required
              pattern={"[\\w\\-]{43}"}
              {...register("code")}
            />
          </label>
        ) : (
          !external && (
            <>
              {signup && (
                <label className="field">
                  Full name
                  <input autoComplete="name" required maxLength={80} {...register("name")} />
                </label>
              )}
              {view !== "reset" && (
                <label className="field">
                  Email
                  <input
                    type="email"
                    placeholder="you@company.com"
                    autoComplete="email"
                    required
                    maxLength={254}
                    {...register("email")}
                  />
                </label>
              )}
              {view !== "forgot" && !invalidReset && (
                <div className="field">
                  <div className="row justify-between">
                    <label htmlFor="password">
                      {view === "reset" ? "New password" : "Password"}
                    </label>
                    {login && (
                      <button type="button" className="text-link" onClick={() => change("forgot")}>
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <input
                    id="password"
                    type="password"
                    autoComplete={login ? "current-password" : "new-password"}
                    minLength={login ? 1 : 12}
                    maxLength={128}
                    required
                    {...register("password")}
                  />
                  {!login && <small className="muted">At least 12 characters</small>}
                </div>
              )}
            </>
          )
        )}
        {error && <ErrorState error={error} />}
        {error instanceof HttpError && error.code === "EMAIL_NOT_VERIFIED" && (
          <button className="text-link" type="button" onClick={resend}>
            Resend verification email
          </button>
        )}
        {!invalidReset && (
          <button type="submit" disabled={isSubmitting} className="btn primary">
            {isSubmitting
              ? "Please wait…"
              : external && !setup
                ? "Continue to sign in"
                : actions[view]}{" "}
            <ArrowRight />
          </button>
        )}
      </form>
      {login && provider.mode === "standalone" && provider.github && (
        <button type="button" className="btn" onClick={github}>
          Continue with GitHub
        </button>
      )}
      <div className="row justify-center muted entry-footer">
        {login ? (
          allowSignup && !external ? (
            <>
              <span>New here?</span>
              <button className="text-link" type="button" onClick={() => change("register")}>
                Create account
              </button>
            </>
          ) : (
            <a className="text-link" href="/setup">
              Set up an installation
            </a>
          )
        ) : (
          <button type="button" className="text-link" onClick={() => change("login")}>
            {signup ? "Already have an account? Sign in" : "Back to sign in"}
          </button>
        )}
      </div>
      {invited && !setup && (
        <button className="text-link" type="button" onClick={returnHome}>
          Use a different invitation
        </button>
      )}
    </Center>
  );
}

export function Join({
  newOrg = false,
  close,
  sessionNotice,
}: {
  newOrg?: boolean;
  close?: () => void;
  sessionNotice?: ReactNode;
}) {
  const { user, api, signOut } = useSession();
  const [code] = useState(pendingCode);
  const [value, setValue] = useState(code ?? "");
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const title = newOrg ? "Create organization" : "Accept invitation";
  const content = (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const { id } = await api<{ id: string }>(
            newOrg ? "/organizations" : "/invitations/accept",
            newOrg ? { name: value } : { token: value.trim() },
          );
          if (!newOrg) sessionStorage.removeItem(codeKey);
          location.replace(`/${z.uuid().parse(id)}/overview`);
        } catch (e) {
          setError(
            e instanceof HttpError && e.status === 404
              ? new Error("This invitation expired, was already used or belongs to another email.")
              : (e as Error),
          );
          setBusy(false);
        }
      }}
    >
      {newOrg ? (
        <label className="field">
          Organization name
          <input maxLength={80} required value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
      ) : (
        <>
          <p className="muted">
            Join the organization as <strong>{user.email}</strong>.
          </p>
          {!code && (
            <label className="field">
              Invitation or setup code
              <input
                type="password"
                required
                autoComplete="off"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
          )}
        </>
      )}
      {error && <ErrorState error={error} />}
      <div className="row justify-end">
        <button type="button" className="btn" onClick={close ?? returnHome}>
          Cancel
        </button>
        <button className="btn primary" disabled={busy || switching || !value.trim()} type="submit">
          {title}
        </button>
      </div>
    </form>
  );
  return close ? (
    <Dialog title={title} onClose={close}>
      {content}
    </Dialog>
  ) : (
    <Center>
      <h1>{title}</h1>
      {sessionNotice}
      {content}
      {!newOrg && (
        <button
          className="text-link"
          type="button"
          disabled={busy || switching}
          onClick={async () => {
            const invitation = acceptInvitation.safeParse({ token: value.trim() });
            if (invitation.success) sessionStorage.setItem(codeKey, invitation.data.token);
            setSwitching(true);
            try {
              await signOut();
            } finally {
              setSwitching(false);
            }
          }}
        >
          Sign in with a different account
        </button>
      )}
    </Center>
  );
}
