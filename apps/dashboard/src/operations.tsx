import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { Dialog, Empty, ErrorState, Loading } from "./ui";
import { useWorkspace } from "./workspace";

export function useResource<T>(group: string, path: string) {
  const { org, request } = useWorkspace();
  return useQuery({ queryKey: [org.id, group, path], queryFn: () => request<T>(path) });
}

export function Records<T extends { id: string }>({
  group,
  path,
  columns,
  empty,
  cells,
}: {
  group: string;
  path: string;
  columns: string[];
  empty: string;
  cells: (item: T) => ReactNode[];
}) {
  const [history, setHistory] = useState<string[]>([]);
  const after = history.at(-1);
  const query = useResource<{ data: T[]; nextCursor: string | null }>(
    group,
    path + (after ? `${path.includes("?") ? "&" : "?"}after=${after}` : ""),
  );
  if (query.error) return <ErrorState error={query.error} retry={query.refetch} />;
  if (query.isPending) return <Loading />;
  const { data, nextCursor } = query.data;
  return (
    <div className="stack">
      {data.length ? (
        <div className="panel table-wrap">
          <table className="stack-table [&_tbody_:is(th,td)]:whitespace-normal [&_tbody_:is(th,td)]:wrap-anywhere">
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c} scope="col">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((item) => (
                <tr key={item.id}>
                  {cells(item).map((cell, i) =>
                    i === 0 ? (
                      <th scope="row" key={columns[i]}>
                        {cell}
                      </th>
                    ) : (
                      <td key={columns[i]} data-label={columns[i]}>
                        {cell}
                      </td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title={empty} description="No records on this page." />
      )}
      <div className="row">
        {after && (
          <button type="button" className="btn" onClick={() => setHistory(history.slice(0, -1))}>
            Previous
          </button>
        )}
        {nextCursor && (
          <button
            type="button"
            className="btn"
            onClick={() => setHistory([...history, nextCursor])}
          >
            Next
          </button>
        )}
        <button
          type="button"
          className="btn ghost"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Refresh
        </button>
      </div>
    </div>
  );
}

export type Operation = {
  title: string;
  description: string;
  path: string;
  method?: "PATCH" | "DELETE";
  body?: (fields: FormData) => unknown;
  fields?: ReactNode;
  issue?: boolean;
  done?: (id: string) => void;
};
export function Confirm({
  action,
  group,
  close,
}: {
  action: Operation;
  group: string;
  close: () => void;
}) {
  const { org, request } = useWorkspace();
  const cache = useQueryClient();
  const [pending, busy] = useState(false);
  const [error, fail] = useState<unknown>();
  const [secret, show] = useState("");
  if (secret)
    return (
      <Dialog
        title="Signing secret"
        description="Save this now. It won’t be shown again."
        onClose={close}
      >
        <code className="wrap-anywhere">{secret}</code>
        <button type="button" className="btn primary" onClick={close}>
          I’ve saved it
        </button>
      </Dialog>
    );
  return (
    <Dialog
      title={action.title}
      description={action.description}
      onClose={() => {
        if (!pending) close();
      }}
    >
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          busy(true);
          fail(undefined);
          try {
            const result = await request<{ id: string; secret?: string } | undefined>(
              action.path,
              action.body?.(new FormData(e.currentTarget)),
              action.method ?? "POST",
            );
            void cache.invalidateQueries({ queryKey: [org.id, group] });
            action.done?.(result?.id ?? "");
            if (action.issue && result?.secret) show(result.secret);
            else {
              toast.success(
                `${action.title} · ${result && "eventId" in result ? "Queued" : "Done"}`,
              );
              close();
            }
          } catch (err) {
            fail(err);
          } finally {
            busy(false);
          }
        }}
      >
        {action.fields}
        {error != null && <ErrorState error={error} />}
        <button
          type="submit"
          className={action.method === "DELETE" ? "btn danger" : "btn primary"}
          disabled={pending}
        >
          Confirm {action.title.toLowerCase()}
        </button>
      </form>
    </Dialog>
  );
}
