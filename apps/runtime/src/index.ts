import { type Logger, createSendock, digest } from "@sendock/core";
import { postgresDatabase } from "@sendock/database";
import { smtpProvider } from "@sendock/provider-smtp";
import { bullQueue } from "@sendock/queue";
import { Pool } from "pg";
import { z } from "zod";

export const logger: Logger = {
  error: (event) => console.error(JSON.stringify({ level: "error", event })),
};
const port = z.coerce.number().int().min(1).max(65535);
const database = z.object({ DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/, hostname: /.+/ }) });
const worker = database.extend({
  REDIS_URL: z.url({ protocol: /^rediss?$/, hostname: /.+/ }),
  SMTP_HOST: z.string().regex(/^[a-z0-9.-]+$/i),
  SMTP_PORT: port,
});
function config<T>(schema: z.ZodType<T>) {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join("."));
    throw new Error(`Invalid configuration: ${fields.join(", ")}`);
  }
  return parsed.data;
}
function connect(connectionString: string) {
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
  pool.on("error", () => logger.error("database_error"));
  return pool;
}

export function apiRuntime() {
  const env = config(
    database.extend({ PORT: port.default(3000), SENDOCK_HOST: z.ipv4().default("127.0.0.1") }),
  );
  const pool = connect(env.DATABASE_URL);
  return {
    sendock: createSendock({ database: postgresDatabase(pool), logger }),
    port: env.PORT,
    host: env.SENDOCK_HOST,
    close: () => pool.end(),
  };
}

export function workerRuntime() {
  const env = config(worker);
  const pool = connect(env.DATABASE_URL);
  const queue = bullQueue(env.REDIS_URL, logger);
  const provider = smtpProvider({ host: env.SMTP_HOST, port: env.SMTP_PORT });
  return {
    sendock: createSendock({ database: postgresDatabase(pool), queue, provider, logger }),
    async close() {
      try {
        await queue.close();
      } finally {
        await pool.end();
      }
    },
  };
}

export async function databaseTask(task: (pool: Pool) => Promise<void>) {
  const env = config(database);
  const pool = connect(env.DATABASE_URL);
  try {
    await task(pool);
  } catch {
    logger.error("database_error");
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

export function developmentKey() {
  const env = config(
    database.extend({
      NODE_ENV: z.literal("development"),
      SENDOCK_DEV_KEY: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  );
  const url = new URL(env.DATABASE_URL);
  if (
    url.pathname !== "/sendock_dev" ||
    url.search ||
    !["127.0.0.1", "localhost", "[::1]", "postgres"].includes(url.hostname)
  )
    throw new Error("Development database required");
  return digest(env.SENDOCK_DEV_KEY);
}

export function onShutdown(close: () => Promise<void>) {
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await close();
    } catch {
      console.error(JSON.stringify({ level: "error", event: "shutdown_error" }));
      process.exitCode = 1;
    }
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
