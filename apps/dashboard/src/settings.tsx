import { type Team, invitation } from "@sendock/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createColumnHelper, tableFeatures, useTable } from "@tanstack/react-table";
import { useState } from "react";
import { UserPlus, Ellipsis } from "lucide-react";
import { toast } from "sonner";
import { useWorkspace } from "./workspace";
import { Dialog, Divider, ErrorState, Item, Loading, Menu, Page } from "./ui";

type Member = Team["members"][number];
const features = tableFeatures({});
const helper = createColumnHelper<typeof features, Member>();
const columns = helper.columns([
  helper.accessor("name", {
    header: "Member",
    cell: ({ row }) => (
      <div className="row">
        <span className="avatar">{row.original.name[0]?.toUpperCase()}</span>
        <div className="min-w-0">
          <p>{row.original.name}</p>
          <small className="muted">{row.original.email}</small>
        </div>
      </div>
    ),
  }),
  helper.accessor("role", {
    header: "Role",
    cell: ({ row }) => <span className="badge capitalize">{row.original.role}</span>,
  }),
]);
const actions = {
  invite: "Invite member",
  edit: "Change role",
  remove: "Remove member",
  transfer: "Transfer ownership",
  cancel: "Cancel invitation",
};
type Action =
  | { type: "invite" }
  | { type: "edit" | "remove" | "transfer"; target: Member }
  | { type: "cancel"; target: Team["invitations"][number] };
function Members({ data, act }: { data: Member[]; act: (a: Action) => void }) {
  const { org } = useWorkspace();
  const table = useTable({ features, columns, data });
  return (
    <div className="panel table-wrap">
      <table className="stack-table">
        <thead>
          {table.getHeaderGroups().map((group) => (
            <tr key={group.id}>
              {group.headers.map((header) => (
                <th key={header.id}>
                  <table.FlexRender header={header} />
                </th>
              ))}
              <th aria-label="Actions" />
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => {
            const target = row.original;
            const manage =
              target.role !== "owner" &&
              (org.role === "owner" || (org.role === "admin" && target.role !== "admin"));
            return (
              <tr key={target.id}>
                {row.getAllCells().map((cell) =>
                  cell.column.id === "name" ? (
                    <th scope="row" key={cell.id}>
                      <table.FlexRender cell={cell} />
                    </th>
                  ) : (
                    <td data-label="Role" key={cell.id}>
                      <table.FlexRender cell={cell} />
                    </td>
                  ),
                )}
                <td className="table-action">
                  {manage && (
                    <Menu
                      trigger={
                        <button
                          type="button"
                          aria-label={`Manage ${target.name}`}
                          className="btn icon ghost"
                        >
                          <Ellipsis />
                        </button>
                      }
                    >
                      <Item onSelect={() => act({ type: "edit", target })}>Change role</Item>
                      {org.role === "owner" && (
                        <Item onSelect={() => act({ type: "transfer", target })}>
                          Transfer ownership
                        </Item>
                      )}
                      <Divider />
                      <Item className="danger" onSelect={() => act({ type: "remove", target })}>
                        Remove member
                      </Item>
                    </Menu>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
function Manage({ action, close }: { action: Action; close: () => void }) {
  const { org, request, refresh, reauthenticate } = useWorkspace();
  const cache = useQueryClient();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState(action.type === "edit" ? action.target.role : "developer");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const dangerous = ["transfer", "remove", "cancel"].includes(action.type);
  const roles = invitation.shape.role.options.filter((r) => r !== "admin" || org.role === "owner");
  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      switch (action.type) {
        case "invite":
          await request("/invitations", { email, role });
          break;
        case "edit":
          await request(`/members/${action.target.id}`, { role }, "PATCH");
          break;
        case "remove":
          await request(`/members/${action.target.id}`, undefined, "DELETE");
          break;
        case "cancel":
          await request(`/invitations/${action.target.id}`, undefined, "DELETE");
          break;
        case "transfer":
          await request(`/members/${action.target.id}/transfer`, {});
          break;
      }
      toast.success(action.type === "invite" ? "Invitation sent." : "Team updated.");
      close();
      await refresh();
    } catch (e) {
      setError(e as Error);
    } finally {
      setBusy(false);
      await cache.invalidateQueries({ queryKey: [org.id, "team"] });
    }
  };
  return (
    <Dialog title={actions[action.type]} onClose={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {action.type === "invite" ? (
          <label className="field">
            Email
            <input
              required
              type="email"
              placeholder="teammate@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
        ) : (
          <p>
            {action.target.email} · {org.name}
          </p>
        )}
        {(action.type === "invite" || action.type === "edit") && (
          <label className="field">
            Role
            <select
              className="capitalize"
              value={role}
              onChange={(e) => setRole(invitation.shape.role.parse(e.target.value))}
            >
              {roles.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <small className="muted">
              {role === "admin"
                ? "Manage developers, viewers and sending resources."
                : role === "developer"
                  ? "Send emails, manage domains and create scoped sending keys."
                  : "Read delivery status and usage."}
            </small>
          </label>
        )}
        {action.type === "transfer" && (
          <>
            <p className="muted">
              You’ll become an admin and lose owner privileges. Sign in again if your session is
              older than 10 minutes.
            </p>
            {reauthenticate && (
              <button type="button" className="btn" onClick={reauthenticate}>
                Sign in again before transfer
              </button>
            )}
            <label className="field">
              Confirm the new owner’s email
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
          </>
        )}
        {action.type === "remove" && (
          <p className="muted">
            This removes dashboard access. Developer keys issued by this member will still work.
          </p>
        )}
        {error && <ErrorState error={error} />}
        <div className="row justify-end">
          <button className="btn" type="button" onClick={close}>
            Back
          </button>
          <button
            className={`btn ${dangerous ? "danger" : "primary"}`}
            type="submit"
            disabled={busy || (action.type === "transfer" && email !== action.target.email)}
          >
            {action.type === "invite" ? "Send invitation" : actions[action.type]}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
export function Settings() {
  const { org, request } = useWorkspace();
  const [action, act] = useState<Action>();
  const query = useQuery({ queryKey: [org.id, "team"], queryFn: () => request<Team>("/members") });
  const canInvite = org.role === "admin" || org.role === "owner";
  return (
    <Page
      title="Settings"
      description="Organization members and access."
      action={
        canInvite && (
          <button type="button" className="btn primary" onClick={() => act({ type: "invite" })}>
            <UserPlus /> Invite member
          </button>
        )
      }
    >
      {query.isPending ? (
        <Loading />
      ) : query.error ? (
        <ErrorState error={query.error} retry={() => void query.refetch()} />
      ) : (
        <div className="stack">
          <h2>Members</h2>
          <Members data={query.data.members} act={act} />
          {canInvite && query.data.invitations.length > 0 && (
            <>
              <h2 className="mt-5">Pending invitations</h2>
              <div className="panel">
                {query.data.invitations.map((target) => (
                  <div key={target.id} className="row flex-wrap justify-between p-4">
                    <div>
                      <p>{target.email}</p>
                      <small className="muted">
                        {target.role} · Expires {new Date(target.expiresAt).toLocaleDateString()}
                      </small>
                    </div>
                    {(org.role === "owner" || target.role !== "admin") && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => act({ type: "cancel", target })}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
      {action && <Manage action={action} close={() => act(undefined)} />}
    </Page>
  );
}
