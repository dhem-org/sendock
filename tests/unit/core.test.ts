import { createSendock, type Database, type Queue, digest } from "@sendock/core";
import { createWorker } from "@sendock/worker";
import { expect, it, vi } from "vitest";

function fixture() {
  const organizationId = crypto.randomUUID();
  const id = crypto.randomUUID();
  const database: Database = {
    history: {
      emails: vi.fn(),
      add: vi.fn(),
      list: vi.fn(),
      remove: vi.fn(),
      events: vi.fn(),
      ingest: vi.fn(),
    },
    domains: { register: vi.fn(), list: vi.fn(), get: vi.fn(), change: vi.fn(), verify: vi.fn() },
    keys: {
      create: vi.fn(),
      list: vi.fn(),
      get: vi.fn(),
      rename: vi.fn(),
      rotate: vi.fn(),
      expire: vi.fn(),
      revoke: vi.fn(),
    },
    async findKey() {
      return null;
    },
    async get() {
      return null;
    },
    async accept() {
      return { id, replayed: false };
    },
    async reserveBatch() {
      return [];
    },
    async claim() {
      return null;
    },
    async finish() {},
  };
  return { organizationId, id, database };
}

it("authenticates by digest by default and accepts host auth without exposing it to storage", async () => {
  const { database, organizationId, id } = fixture();
  const token = crypto.randomUUID();
  const input = { from: "a@sendock.test", to: "b@example.test", subject: "s", text: "t" };
  const lookup = vi.spyOn(database, "findKey");
  await expect(createSendock({ database }).emails.send(input, { token })).rejects.toMatchObject({
    code: "unauthorized",
  });
  expect(lookup).toHaveBeenCalledWith(digest(token));
  const accept = vi.spyOn(database, "accept");
  const increment = vi.fn(() => {
    throw new Error("Observer failed");
  });
  const sendock = createSendock({
    database,
    auth: async (value) =>
      value === token ? { organizationId, permissions: ["emails:send"] } : null,
    metrics: { increment },
  });
  expect(await sendock.emails.send(input, { token })).toEqual({ id });
  expect(accept).toHaveBeenCalledWith(
    organizationId,
    { ...input, to: [input.to] },
    undefined,
    undefined,
    undefined,
  );
  accept.mockResolvedValueOnce({ id, replayed: true });
  await sendock.emails.send(input, { token, key: "repeat" });
  expect(increment).toHaveBeenCalledTimes(1);
  expect(lookup).toHaveBeenCalledTimes(1);
  await expect(sendock.emails.get(id, { token })).rejects.toMatchObject({ code: "forbidden" });
});

it("drains the relay and closes only its own consumer, once, even on publish failure", async () => {
  const { database, id } = fixture();
  const pending = Promise.withResolvers<void>();
  database.reserveBatch = async () => [id];
  const close = vi.fn(async () => {});
  const queue: Queue = { publish: () => pending.promise, consume: () => ({ close }) };
  const error = vi.fn();
  const worker = createWorker(
    createSendock({
      database,
      queue,
      provider: { send: async () => "submitted" },
      logger: { error },
    }),
  );
  const stop = worker.close();
  expect(worker.close()).toBe(stop);
  pending.reject(new Error("Private provider details"));
  await stop;
  expect(close).toHaveBeenCalledTimes(1);
  expect(error).toHaveBeenCalledWith("relay_error");
});
