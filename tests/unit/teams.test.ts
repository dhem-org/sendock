import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { teams } from "../../packages/dashboard-api/src/teams.js";

const user = "20000000-0000-4000-8000-00000000000a";
const org = "20000000-0000-4000-8000-00000000000b";

function fixture(role?: string) {
  const query = vi.fn().mockResolvedValue({ rows: role ? [{ role }] : [], rowCount: role ? 1 : 0 });
  const connect = vi.fn();
  const pool = { query, connect } as unknown as Pool;
  return { query, connect, service: teams(pool, false) };
}

describe("Dashboard team boundaries", () => {
  it("does not grant privileges without a membership in the requested organization", async () => {
    const { service, query } = fixture();
    await expect(service.grant(user, org)).resolves.toBeNull();
    expect(query).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("organization_id=$1 AND user_id=$2"),
      [org, user],
    );
  });

  it("grants read-only viewer permissions with a stable organization UUID", async () => {
    const { service } = fixture("viewer");
    await expect(service.grant(user, org.toUpperCase())).resolves.toEqual({
      organizationId: org,
      role: "viewer",
      permissions: ["emails:read", "usage:read"],
    });
  });

  it("does not grant operator domain suspension to owners", async () => {
    const { service } = fixture("owner");
    const grant = await service.grant(user, org);
    expect(grant?.permissions).toContain("keys:manage");
    expect(grant?.permissions).not.toContain("domains:suspend");
  });

  it("rejects team-created owner invitations and policy-denied organization creation before writes", async () => {
    const { service, connect, query } = fixture("owner");
    await expect(service.invite(user, org, "reader@example.test", "owner")).rejects.toMatchObject({
      code: "invalid_request",
    });
    await expect(service.create(user, "Example")).rejects.toMatchObject({ code: "forbidden" });
    await expect(service.canRegister("reader@example.test", "short", true)).resolves.toBe(false);
    expect(connect).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });
});
