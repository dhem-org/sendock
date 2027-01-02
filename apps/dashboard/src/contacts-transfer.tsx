import type { MarketingChange, MarketingResult } from "@sendock/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { batches, columns, csvRows, parseContacts } from "./contacts-csv";
import type { Listing } from "./marketing-api";
import { Dialog, ErrorState } from "./ui";
import { useWorkspace } from "./workspace";

function download(filename: string, parts: string[], type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(parts, { type }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

export function Transfer({ listing, close }: { listing: Listing | null; close: () => void }) {
  const { request, org } = useWorkspace();
  const cache = useQueryClient();
  const [preview, setPreview] = useState<ReturnType<typeof parseContacts>>();
  const [pending, busy] = useState(false);
  const [done, finish] = useState(false);
  const [error, fail] = useState<unknown>();
  const [count, report] = useState(0);
  const stopped = useRef(false);
  const batchId = useRef<string | undefined>(undefined);
  useEffect(() => {
    stopped.current = false;
    return () => {
      stopped.current = true;
    };
  }, []);
  async function load(file?: File) {
    setPreview(undefined);
    batchId.current = undefined;
    fail(undefined);
    report(0);
    if (!file) return;
    busy(true);
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error("Split this file into files under 10 MB.");
      setPreview(
        parseContacts(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())),
      );
    } catch (e) {
      fail(e);
    } finally {
      busy(false);
    }
  }
  async function run() {
    busy(true);
    fail(undefined);
    if (listing) report(0);
    let processed = listing ? 0 : count;
    try {
      if (listing) {
        const parts = [`${columns.join(",")}\r\n`];
        let cursor: string | null | undefined;
        do {
          const page: MarketingResult = await request("/marketing/query", {
            ...listing,
            cursor: cursor ?? undefined,
            limit: 200,
          });
          if (stopped.current) return;
          parts.push(csvRows(page.contacts ?? []));
          processed += page.contacts?.length ?? 0;
          report(processed);
          cursor = page.cursor;
        } while (cursor);
        download("contacts.csv", parts, "text/csv;charset=utf-8");
      } else if (preview) {
        for (const contacts of batches(preview.contacts.slice(count))) {
          if (stopped.current) return;
          // A lost response must not replay the batch as a new edit.
          batchId.current ??= crypto.randomUUID();
          await request("/marketing/change", {
            requestId: batchId.current,
            action: "upsert",
            contacts,
          } satisfies MarketingChange);
          batchId.current = undefined;
          processed += contacts.length;
          report(processed);
        }
      }
      finish(true);
    } catch (err) {
      fail(err);
    } finally {
      if (!listing) void cache.invalidateQueries({ queryKey: [org.id, "marketing"] });
      busy(false);
    }
  }
  return (
    <Dialog
      title={listing ? "Export CSV" : "Import CSV"}
      onClose={close}
      description={
        listing
          ? "Download all contacts matching the current search and filters. Store this file securely."
          : "Match by email. Imports update profiles, never consent. Existing opt-outs remain in effect."
      }
    >
      {!listing && !done && (
        <>
          <label className="field">
            UTF-8 CSV · up to 10 MB
            <input
              type="file"
              accept=".csv,text/csv"
              disabled={pending}
              onChange={(e) => void load(e.target.files?.[0])}
            />
          </label>
          <p className="muted text-sm wrap-anywhere">
            Required: email. Optional: firstName, lastName, tags (JSON array), properties and
            metadata (JSON objects). Status and creation date are ignored. Omit columns you don’t
            want to change.
          </p>
          {preview && (
            <div className="stack">
              <p>
                {preview.contacts.length} valid · {preview.errors.length} errors
              </p>
              {preview.errors.length > 0 ? (
                <div className="notice error flex-col" role="alert">
                  These rows will be skipped. Correct the file or import only valid contacts.
                  {preview.errors.slice(0, 10).map((e) => (
                    <p key={e}>{e}</p>
                  ))}
                </div>
              ) : (
                <p className="wrap-anywhere">
                  Preview:{" "}
                  {preview.contacts
                    .slice(0, 3)
                    .map((c) => c.email)
                    .join(", ")}
                </p>
              )}
            </div>
          )}
        </>
      )}
      {(pending || count > 0 || done) && (
        <p role="status">
          {done ? "Complete" : pending ? "Working…" : "Stopped"} · {count}
          {preview ? ` of ${preview.contacts.length}` : ""} contacts{" "}
          {listing ? "prepared" : "saved"}
        </p>
      )}
      {!!error && <ErrorState error={error} />}
      {!listing && (!!error || !!preview?.errors.length) && (
        <button
          className="btn self-start"
          type="button"
          onClick={() => {
            const lines = [...(preview?.errors ?? [])];
            if (error)
              lines.push(
                preview
                  ? `Import stopped after ${count} confirmed contacts. Resume this import to retry the next batch.`
                  : error instanceof Error
                    ? error.message
                    : "Cannot read file. Use UTF-8 CSV.",
              );
            download("import-errors.txt", [lines.join("\r\n")], "text/plain;charset=utf-8");
          }}
        >
          Download import errors
        </button>
      )}
      {pending && !listing && (
        <p className="muted">
          Closing stops after the current batch. Saved changes are not rolled back.
        </p>
      )}
      {done ? (
        <button className="btn" type="button" onClick={close}>
          Done
        </button>
      ) : (
        <button
          className="btn primary"
          type="button"
          disabled={pending || (!listing && !preview?.contacts.length)}
          onClick={run}
        >
          {listing
            ? "Download CSV"
            : count
              ? "Resume import"
              : preview?.errors.length
                ? "Import valid contacts only"
                : "Import contacts"}
        </button>
      )}
    </Dialog>
  );
}
