import { emailFilters, emailStatus, type EmailFilters, type EmailPage } from "@sendock/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { tableFeatures, useTable, type ColumnDef } from "@tanstack/react-table";
import { useState } from "react";
import { Status, when } from "./sending-ui";
import { Empty, Loading, ErrorState } from "./ui";
import { useWorkspace } from "./workspace";

const to = "/$orgId/emails";
const features = tableFeatures({});
type Row = EmailPage["data"][number];
export function EmailHistory({ filters }: { filters: EmailFilters }) {
  const { org, request } = useWorkspace();
  const params = { orgId: org.id };
  const navigate = useNavigate({ from: to });
  const [invalid, setInvalid] = useState(false);
  const { page = 1, sort = "desc" } = filters;
  const history = useQuery({
    queryKey: [org.id, "emails", filters],
    staleTime: 0,
    queryFn: () => {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(filters))
        if (value !== undefined) query.set(key, String(value));
      return request<EmailPage>(`/emails?${query}`);
    },
  });
  const columns: ColumnDef<typeof features, Row>[] = [
    {
      header: "Subject",
      accessorKey: "subject",
      cell: ({ row: { original: item } }) => (
        <>
          <Link
            className="sending-text-button"
            to={to}
            params={params}
            search={{ ...filters, messageId: item.id }}
          >
            {item.subject || "(No subject)"}
          </Link>
          <small className="muted">{item.from}</small>
        </>
      ),
    },
    {
      header: "To",
      accessorKey: "to",
      cell: ({ row: { original: item } }) => (
        <>
          {item.to}
          {item.recipientCount > 1 && ` +${item.recipientCount - 1}`}
        </>
      ),
    },
    {
      header: "Status",
      accessorKey: "status",
      cell: ({ row }) => <Status value={row.original.status} />,
    },
    {
      header: "Accepted",
      accessorKey: "createdAt",
      cell: ({ row }) => (
        <time dateTime={row.original.createdAt}>{when(row.original.createdAt)}</time>
      ),
    },
  ];
  const table = useTable({
    features,
    columns,
    data: history.data?.data ?? [],
    getRowId: (r) => r.id,
  });
  return (
    <>
      <form
        className="history-filters"
        key={JSON.stringify(filters)}
        onSubmit={(event) => {
          event.preventDefault();
          const fields = Array.from(new FormData(event.currentTarget)).filter(([, v]) =>
            String(v).trim(),
          );
          const parsed = emailFilters.safeParse({ ...Object.fromEntries(fields), sort });
          if (
            !parsed.success ||
            (parsed.data.start && parsed.data.end && parsed.data.start > parsed.data.end)
          ) {
            setInvalid(true);
            return;
          }
          setInvalid(false);
          void navigate({ search: parsed.data });
        }}
      >
        <label className="field">
          Search
          <input
            name="q"
            type="search"
            placeholder="Subject, address or ID"
            maxLength={254}
            defaultValue={filters.q}
          />
        </label>
        <label className="field">
          Status
          <select name="status" defaultValue={filters.status}>
            <option value="">All statuses</option>
            {emailStatus.options.map((s) => (
              <option value={s} key={s}>
                {s.charAt(0).toUpperCase() + s.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          From (UTC)
          <input type="date" name="start" defaultValue={filters.start} />
        </label>
        <label className="field">
          Through (UTC)
          <input type="date" name="end" defaultValue={filters.end} />
        </label>
        <div className="row">
          <button className="btn" type="submit">
            Apply
          </button>
          <Link
            className="btn ghost"
            to={to}
            params={params}
            search={{}}
            onClick={(event) => {
              event.currentTarget.closest("form")?.reset();
              setInvalid(false);
            }}
          >
            Reset
          </Link>
        </div>
      </form>
      <div className="history-mobile-sort">
        <Link
          className="btn"
          to={to}
          params={params}
          search={{ ...filters, page: 1, sort: sort === "asc" ? "desc" : "asc" }}
        >
          Accepted {sort === "asc" ? "↑" : "↓"}
        </Link>
      </div>
      {invalid && (
        <p role="alert" className="danger">
          Check the search and date range. Start must not follow end.
        </p>
      )}
      {history.error ? (
        <ErrorState error={history.error} retry={() => void history.refetch()} />
      ) : history.isPending ? (
        <Loading />
      ) : (
        <>
          {history.data.data.length ? (
            <div className="panel table-wrap">
              <table className="stack-table">
                <caption className="sending-sr">Email history</caption>
                <thead>
                  <tr>
                    {table.getFlatHeaders().map((h) => (
                      <th key={h.id} scope="col">
                        {h.id === "createdAt" ? (
                          <Link
                            to={to}
                            params={params}
                            search={{ ...filters, page: 1, sort: sort === "asc" ? "desc" : "asc" }}
                          >
                            Accepted {sort === "asc" ? "↑" : "↓"}
                          </Link>
                        ) : (
                          String(h.column.columnDef.header)
                        )}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.getRowModel().rows.map((row) => (
                    <tr key={row.id}>
                      {row.getAllCells().map((cell) => {
                        const Tag = cell.column.id === "subject" ? "th" : "td";
                        return (
                          <Tag
                            key={cell.id}
                            scope={Tag === "th" ? "row" : undefined}
                            data-label={String(cell.column.columnDef.header)}
                          >
                            <table.FlexRender cell={cell} />
                          </Tag>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="No emails found" description="Try another search or send a test email." />
          )}
          <div className="sending-between">
            <span className="muted">Page {page}</span>
            <div className="row">
              <button
                type="button"
                className="btn"
                disabled={page === 1}
                onClick={() => void navigate({ search: { ...filters, page: page - 1 } })}
              >
                Previous
              </button>
              <button
                type="button"
                className="btn"
                disabled={!history.data.hasMore}
                onClick={() => void navigate({ search: { ...filters, page: page + 1 } })}
              >
                Next
              </button>
            </div>
          </div>
        </>
      )}
    </>
  );
}
