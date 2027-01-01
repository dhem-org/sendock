import { createRemoteJWKSet, jwtVerify, errors } from "jose";
import type { DashboardConfig } from "@sendock/contracts";
import type { DashboardOptions } from "@sendock/dashboard-api";

// Only an API access token admits a request. A matching, verified ID token
// supplies the user's profile, which Logto need not put in resource tokens.
export function logto(
  config: Extract<DashboardConfig["auth"], { mode: "logto" }>,
): DashboardOptions["authenticate"] {
  const issuer = `${config.endpoint}/oidc`;
  const keys = createRemoteJWKSet(new URL(`${issuer}/jwks`));
  const verify = async (token: string, audience: string) =>
    (
      await jwtVerify(token, keys, {
        issuer,
        audience,
        requiredClaims: ["exp", "sub", "iat"],
        algorithms: ["RS256", "ES384", "ES256"],
      })
    ).payload;
  return async (req) => {
    const access = /^Bearer ([^\s,]+)$/i.exec(req.get("Authorization") ?? "")?.[1];
    const profile = req.get("X-Sendock-Profile");
    if (!access || !profile) return null;
    try {
      const claims = await verify(access, config.resource);
      const scopes = typeof claims.scope === "string" ? claims.scope.split(" ") : [];
      if (!claims.sub || !config.scopes.every((scope) => scopes.includes(scope))) return null;
      const user = await verify(profile, config.appId);
      if (user.sub !== claims.sub || user.email_verified !== true || typeof user.email !== "string")
        return null;
      const age =
        typeof user.auth_time === "number" ? Date.now() / 1000 - user.auth_time : Infinity;
      return {
        issuer,
        subject: claims.sub,
        email: user.email,
        name: typeof user.name === "string" ? user.name : user.email,
        fresh: age >= 0 && age < 600,
      };
    } catch (error) {
      if (error instanceof errors.JOSEError) return null;
      throw error;
    }
  };
}
