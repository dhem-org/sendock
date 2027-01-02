import { createSendock, digest, type Logger } from "@sendock/core";
import { postgresDatabase } from "@sendock/database";
import { smtpProvider } from "@sendock/provider-smtp";
import { bullQueue, marketingQueue, webhookQueue } from "@sendock/queue";
import { Pool } from "pg";
import { z } from "zod";
import { observations, readiness } from "./operations.js";

export const logger: Logger = {
  error: (event) => console.error(JSON.stringify({ level: "error", event })),
};
const port = z.coerce.number().int().min(1).max(65535);
const database = z.object({ DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/, hostname: /.+/ }) });
const providerConfig = z.object({ SENDOCK_PROVIDER: z.enum(["smtp", "ses"]).default("smtp") });
const smtp = z.object({
  SMTP_HOST: z.string().regex(/^[a-z0-9.-]+$/i),
  SMTP_PORT: port,
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
});
function config<T>(schema: z.ZodType<T>, prefix = "") {
  const env = prefix
    ? Object.fromEntries(
        Object.entries(process.env)
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, value]) => [key.slice(prefix.length), value]),
      )
    : process.env;
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => prefix + issue.path.join("."));
    throw new Error(`Invalid configuration: ${fields.join(", ")}`);
  }
  return parsed.data;
}
function connect(connectionString: string) {
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
  pool.on("error", () => logger.error("database_error"));
  return pool;
}

function marketingSettings() {
  const { SENDOCK_MARKETING_URL: marketingUrl } = config(
    z.object({
      SENDOCK_MARKETING_URL: z
        .url()
        .refine((value) => {
          const url = URL.parse(value);
          if (!url) return false;
          const local =
            process.env.NODE_ENV !== "production" &&
            url.protocol === "http:" &&
            ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
          return (
            (local || url.protocol === "https:") &&
            !url.username &&
            !url.password &&
            !url.search &&
            !url.hash &&
            url.href === value &&
            value.endsWith("/marketing/public")
          );
        })
        .optional(),
    }),
  );
  return marketingUrl ? { marketingUrl } : {};
}

async function sesRuntime() {
  if (config(providerConfig).SENDOCK_PROVIDER === "smtp") return null;
  const {
    AWS_REGION: region,
    SES_CONFIGURATION_SET: configurationSet,
    SES_MAIL_FROM_LABEL: mailFromLabel,
  } = config(
    z.object({
      AWS_REGION: z.string(),
      SES_CONFIGURATION_SET: z.string(),
      SES_MAIL_FROM_LABEL: z.string().optional(),
    }),
  );
  const { sesProvider } = await import("@sendock/provider-ses");
  return {
    region,
    mailFromLabel,
    configurationSet,
    provider: sesProvider({ region, configurationSet, mailFromLabel }),
  };
}

function webhookSettings() {
  const env = config(
    z.object({
      SENDOCK_WEBHOOK_KEY: z.union([z.literal(""), z.base64().length(44)]).optional(),
      SENDOCK_WEBHOOK_TIMEOUT_MS: z.coerce.number().int().min(1).max(30000).default(5000),
      SENDOCK_WEBHOOK_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(8),
      SENDOCK_WEBHOOK_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
    }),
  );
  return {
    concurrency: env.SENDOCK_WEBHOOK_CONCURRENCY,
    settings: env.SENDOCK_WEBHOOK_KEY
      ? {
          encryptionKey: env.SENDOCK_WEBHOOK_KEY,
          timeoutMs: env.SENDOCK_WEBHOOK_TIMEOUT_MS,
          maxAttempts: env.SENDOCK_WEBHOOK_ATTEMPTS,
        }
      : null,
  };
}

export async function apiRuntime() {
  const { settings } = webhookSettings();
  const marketing = marketingSettings();
  const env = config(
    database.extend({ PORT: port.default(3000), SENDOCK_HOST: z.ipv4().default("127.0.0.1") }),
  );
  const ses = await sesRuntime();
  const pool = connect(env.DATABASE_URL);
  const stats = observations();
  const http = {
    metrics: stats.metrics,
    database: postgresDatabase(pool, marketing),
    logger,
    ...(settings ? { webhooks: settings } : {}),
    ...(ses ? { providerDomains: ses.provider.domains } : {}),
  };
  return {
    pool,
    http,
    ready: readiness(pool),
    sendock: createSendock(http),
    port: env.PORT,
    host: env.SENDOCK_HOST,
    close: () => {
      stats.close();
      ses?.provider.close();
      return pool.end();
    },
  };
}

export async function workerRuntime() {
  const { settings, concurrency } = webhookSettings();
  const marketing = marketingSettings();
  const env = config(
    database.extend({
      REDIS_URL: z.url({ protocol: /^rediss?$/, hostname: /.+/ }),
      SENDOCK_WORKER_HEALTH_PORT: port.optional(),
      SENDOCK_MARKETING_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(2),
      SENDOCK_MARKETING_RATE_PER_SECOND: z.coerce.number().int().min(1).max(10000).default(5),
      SENDOCK_DISPATCH_RATE_PER_SECOND: z.coerce.number().int().min(1).max(10000).optional(),
      SENDOCK_DISPATCH_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
    }),
  );
  const ses = await sesRuntime();
  function smtpDelivery(prefix = "") {
    const {
      SMTP_HOST: host,
      SMTP_PORT: port,
      SMTP_USER: user,
      SMTP_PASSWORD: pass,
    } = config(smtp, prefix);
    if (!!user !== !!pass)
      throw new Error(`Configure both ${prefix}SMTP_USER and ${prefix}SMTP_PASSWORD`);
    return smtpProvider({
      host,
      port,
      secure: port === 465,
      requireTLS: process.env.NODE_ENV === "production" || !!user,
      ...(user && pass ? { auth: { user, pass } } : {}),
    });
  }
  const provider = ses?.provider ?? smtpDelivery();
  const pool = connect(env.DATABASE_URL);
  // Do not start consumers or the privileged feedback poller against an old schema.
  if (!(await readiness(pool)())) {
    await pool.end();
    ses?.provider.close();
    throw new Error("Worker database not ready");
  }
  const stats = observations();
  const queue = bullQueue(
    env.REDIS_URL,
    logger,
    env.SENDOCK_DISPATCH_RATE_PER_SECOND
      ? { ratePerSecond: env.SENDOCK_DISPATCH_RATE_PER_SECOND }
      : undefined,
  );
  const marketingJobs = marketing.marketingUrl
    ? marketingQueue(env.REDIS_URL, logger, {
        ratePerSecond: env.SENDOCK_MARKETING_RATE_PER_SECOND,
      })
    : null;
  const hooks = settings ? webhookQueue(env.REDIS_URL, logger) : null;
  type Resource = { close(): Promise<void> } | null | undefined;
  let feedback: Resource;
  let marketingFeedback: Resource;
  let marketingSes: typeof ses = null;
  async function drain(...resources: Resource[]) {
    const results = await Promise.allSettled(resources.map(async (resource) => resource?.close()));
    if (results.some((r) => r.status === "rejected")) throw new Error("Worker shutdown failed");
  }
  async function close(...workers: Resource[]) {
    try {
      await drain(feedback, marketingFeedback, ...workers);
    } finally {
      ses?.provider.close();
      marketingSes?.provider.close();
      try {
        await drain(queue, hooks, marketingJobs);
      } finally {
        stats.close();
        await pool.end();
      }
    }
  }
  try {
    if (marketingJobs && ses) {
      const { MARKETING_SES_CONFIGURATION_SET: configurationSet } = config(
        z.object({ MARKETING_SES_CONFIGURATION_SET: z.string() }),
      );
      if (configurationSet === ses.configurationSet)
        throw new Error("Use a separate marketing configuration set");
      const { sesProvider } = await import("@sendock/provider-ses");
      marketingSes = {
        ...ses,
        configurationSet,
        provider: sesProvider({
          region: ses.region,
          configurationSet,
          mailFromLabel: ses.mailFromLabel,
        }),
      };
    }
    const sendock = createSendock({
      ...(marketingJobs
        ? {
            marketing: {
              queue: marketingJobs,
              // Identity readiness is shared; only the delivery configuration set differs.
              provider:
                marketingSes && ses
                  ? { policy: ses.provider.policy, send: marketingSes.provider.send }
                  : smtpDelivery("MARKETING_"),
            },
          }
        : {}),
      database: postgresDatabase(pool, marketing),
      queue,
      provider,
      metrics: stats.metrics,
      logger,
      ...(settings && hooks ? { webhooks: { ...settings, queue: hooks } } : {}),
    });
    if (ses) {
      const { SES_TOPIC_ARN: topicArn, SES_QUEUE_URL: queueUrl } = config(
        z.object({ SES_TOPIC_ARN: z.string(), SES_QUEUE_URL: z.string() }),
      );
      const { startFeedback } = await import("@sendock/provider-ses/feedback");
      if (marketingSes) {
        const env = config(
          z.object({ MARKETING_SES_TOPIC_ARN: z.string(), MARKETING_SES_QUEUE_URL: z.string() }),
        );
        if (env.MARKETING_SES_TOPIC_ARN === topicArn || env.MARKETING_SES_QUEUE_URL === queueUrl)
          throw new Error("Use dedicated marketing feedback resources");
        marketingFeedback = startFeedback(
          {
            region: ses.region,
            configurationSet: marketingSes.configurationSet,
            topicArn: env.MARKETING_SES_TOPIC_ARN,
            queueUrl: env.MARKETING_SES_QUEUE_URL,
          },
          sendock.ingest,
          sendock.report,
        );
      }
      feedback = startFeedback(
        { region: ses.region, configurationSet: ses.configurationSet, topicArn, queueUrl },
        sendock.ingest,
        sendock.report,
      );
    }
    return {
      sendock,
      close,
      concurrency,
      marketingConcurrency: env.SENDOCK_MARKETING_CONCURRENCY,
      dispatchConcurrency: env.SENDOCK_DISPATCH_CONCURRENCY,
      healthPort: env.SENDOCK_WORKER_HEALTH_PORT,
      ready: readiness(pool, [
        queue,
        ...(hooks ? [hooks] : []),
        ...(marketingJobs ? [marketingJobs] : []),
      ]),
    };
  } catch (error) {
    await close();
    throw error;
  }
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
    console.log(JSON.stringify({ event: "draining" }));
    // Leave headroom before Compose sends SIGKILL. Keep this armed for leaked handles.
    setTimeout(() => {
      console.error(JSON.stringify({ level: "error", event: "shutdown_timeout" }));
      process.exit(1);
    }, 110000).unref();
    try {
      await close();
      console.log(JSON.stringify({ event: "drained" }));
    } catch {
      console.error(JSON.stringify({ level: "error", event: "shutdown_error" }));
      process.exitCode = 1;
    }
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
