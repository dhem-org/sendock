import { LogtoProvider, useHandleSignInCallback, useLogto } from "@logto/react";
import type { DashboardConfig } from "@sendock/contracts";
import type { ComponentType } from "react";
import { Account, Center } from "./account";
import { ErrorState, Loading } from "./ui";
import type { Auth } from "./workspace";
type Props = {
  config: DashboardConfig & { auth: Extract<DashboardConfig["auth"], { mode: "logto" }> };
  app: ComponentType<{ auth: Auth }>;
};
function Client({ config, app: App }: Props) {
  const { isLoading, isAuthenticated, error } = useHandleSignInCallback(() =>
    location.replace("/"),
  );
  const sdk = useLogto();
  const auth: Auth = {
    config,
    signIn: async () => {
      await sdk.signIn(`${location.origin}/callback`);
    },
    reauthenticate: async () => {
      await sdk.signIn({
        redirectUri: `${location.origin}/callback`,
        extraParams: { max_age: "0" },
      });
    },
    signOut: async () => {
      await sdk.signOut(`${location.origin}/`);
    },
    headers: async () => {
      const access = await sdk.getAccessToken(config.auth.resource);
      const profile = await sdk.getIdToken();
      if (!access || !profile) throw new Error("Please sign in again.");
      return { Authorization: `Bearer ${access}`, "X-Sendock-Profile": profile };
    },
  };
  if (error)
    return (
      <Center>
        <ErrorState
          error={new Error("Sign-in failed. Please try again.")}
          retry={() => location.replace("/")}
        />
      </Center>
    );
  if (!isAuthenticated) return isLoading ? <Loading /> : <Account auth={auth} />;
  return <App auth={auth} />;
}
export default function Cloud(props: Props) {
  const { endpoint, appId, resource, scopes } = props.config.auth;
  return (
    <LogtoProvider
      config={{ endpoint, appId, resources: [resource], scopes: ["email", ...scopes] }}
    >
      <Client {...props} />
    </LogtoProvider>
  );
}
