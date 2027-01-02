import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { Pool } from "pg";

const project = `sendock-test-${randomBytes(6).toString("hex")}`;
export const token = randomBytes(32).toString("hex");
export function compose(...args: string[]) {
  return execFileSync("docker", ["compose", "-f", "compose.yaml", "-p", project, ...args], {
    encoding: "utf8",
    timeout: 240000,
    stdio: ["ignore", "pipe", "inherit"],
    env: {
      ...process.env,
      SENDOCK_DEV_KEY: token,
      SENDOCK_DASHBOARD: "off",
      SENDOCK_WEBHOOK_KEY: "",
      SENDOCK_MARKETING_URL: "http://127.0.0.1:3000/v1/marketing/public",
      PG_HOST_PORT: "0",
      REDIS_HOST_PORT: "0",
      MAILPIT_HOST_PORT: "0",
      SMTP_HOST_PORT: "0",
      API_HOST_PORT: "0",
    },
  }).trim();
}
function endpoint(service: string, port: number) {
  return compose("port", service, String(port));
}
export async function start() {
  compose("up", "--build", "--wait", "--wait-timeout", "90");
  const connectionString = `postgres://sendock:local-only@${endpoint("postgres", 5432)}/sendock_dev`;
  const api = `http://${endpoint("server", 3000)}/v1/emails`;
  const mailpit = `http://${endpoint("mailpit", 8025)}/api/v1`;
  const host = spawn(process.execPath, ["examples/embedded/dist/index.js"], {
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, SENDOCK_WEBHOOK_KEY: "", DATABASE_URL: connectionString, PORT: "0" },
  });
  try {
    const [line] = await once(host.stdout, "data", { signal: AbortSignal.timeout(10000) });
    const port = /Listening on (\d+)/.exec(String(line))?.[1];
    if (!port) throw new Error("Embedded host failed to start");
    const embedded = `http://127.0.0.1:${port}/api/sendock/v1/emails`;
    const pool = new Pool({ connectionString });
    return {
      connectionString,
      api,
      embedded,
      mailpit,
      pool,
      async close() {
        if (host.kill()) await once(host, "exit");
        await pool.end();
      },
    };
  } catch (error) {
    host.kill();
    throw error;
  }
}
