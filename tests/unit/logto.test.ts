import { once } from "node:events";
import { createServer } from "node:http";
import type { Request } from "express";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { expect, it } from "vitest";
import { logto } from "../../apps/server/src/logto.js";

it("requires the resource, application scope, and a verified profile for the same subject", async () => {
  const { publicKey, privateKey } = await generateKeyPair("ES384");
  const key = await exportJWK(publicKey);
  let reads = 0;
  const jwks = createServer((req, res) => {
    if (req.url !== "/oidc/jwks") {
      res.writeHead(404).end();
      return;
    }
    reads++;
    res
      .setHeader("Content-Type", "application/json")
      .end(JSON.stringify({ keys: [{ ...key, kid: "local", alg: "ES384" }] }));
  }).listen(0, "127.0.0.1");
  try {
    await once(jwks, "listening");
    const address = jwks.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture port");
    const endpoint = `http://127.0.0.1:${address.port}`;
    const resource = "https://api.dhem.io";
    const authenticate = logto({
      mode: "logto",
      endpoint,
      resource,
      appId: "fixture",
      scopes: ["access:dhem-api", "access:sendock"],
    });
    const now = Math.floor(Date.now() / 1000);
    const sign = (aud: string, input: Record<string, unknown>) =>
      new SignJWT({ iss: `${endpoint}/oidc`, aud, sub: "one", iat: now, exp: now + 60, ...input })
        .setProtectedHeader({ alg: "ES384", kid: "local" })
        .sign(privateKey);
    const verify = async (access = {}, profile = {}) => {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${await sign(resource, { scope: "access:dhem-api access:sendock", ...access })}`,
        "X-Sendock-Profile": await sign("fixture", {
          auth_time: now,
          email: "person@example.test",
          email_verified: true,
          ...profile,
        }),
      };
      return authenticate({ get: (name: string) => headers[name] } as Request);
    };
    expect(await verify()).toMatchObject({
      issuer: `${endpoint}/oidc`,
      subject: "one",
      fresh: true,
    });
    expect(await verify({}, { auth_time: undefined })).toMatchObject({ fresh: false });
    expect(await verify({}, { auth_time: now - 700 })).toMatchObject({ fresh: false });
    for (const invalid of [
      { aud: "wrong" },
      { iss: "wrong" },
      { exp: now - 60 },
      { scope: "access:dhem-api" },
      { scope: ["access:dhem-api", "access:sendock"] },
    ])
      expect(await verify(invalid)).toBeNull();
    for (const invalid of [{ aud: "wrong" }, { sub: "other" }, { email_verified: false }])
      expect(await verify({}, invalid)).toBeNull();
    expect(reads).toBe(1);
  } finally {
    jwks.close();
  }
});
