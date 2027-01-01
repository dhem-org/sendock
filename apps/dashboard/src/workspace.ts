import type { DashboardConfig, DashboardSession, Organization } from "@sendock/contracts";
import { createContext, useContext } from "react";

export type Requester = <T>(
  path: string,
  body?: unknown,
  method?: string,
  headers?: Record<string, string>,
) => Promise<T>;
export type Auth = {
  config: DashboardConfig;
  headers?: () => Promise<Record<string, string>>;
  reauthenticate?: () => Promise<void>;
  signIn?: () => Promise<void>;
  signOut?: () => Promise<void>;
};
export type Session = DashboardSession & {
  config: DashboardConfig;
  reauthenticate?: () => Promise<void>;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
  api: Requester;
  account: Requester;
};
export const Current = createContext<Session | null>(null);
export const Workspace = createContext<
  (Session & { org: Organization; request: Requester }) | null
>(null);
export function useSession() {
  const current = useContext(Current);
  if (!current) throw new Error("Missing account");
  return current;
}
export function useWorkspace() {
  const workspace = useContext(Workspace);
  if (!workspace) throw new Error("Missing organization");
  return workspace;
}
