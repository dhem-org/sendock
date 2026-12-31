# Sendock

Open-source transactional email for developers, designed to run as a standalone service or inside an existing Node.js server.

**Status:** Workspace scaffold only. There is no runnable server or published SDK yet.

## Getting started

Install [Bun](https://bun.sh/) and run these commands from the repository root:

```sh
bun install --frozen-lockfile
bun pm ls --all
```

## Repository layout

| Path | Purpose |
| --- | --- |
| `apps/server`, `apps/worker` | Standalone processes |
| `apps/dashboard`, `apps/docs` | Dashboard and documentation site |
| `packages/core`, `packages/contracts` | Embeddable email logic and shared API schemas |
| `packages/database`, `packages/queue`, `packages/storage` | Persistence, job queues and attachment storage |
| `packages/express`, `packages/worker` | Express adapter and reusable worker |
| `packages/provider-ses`, `packages/provider-smtp` | Delivery providers |
| `sdk/node` | TypeScript client |
| `examples/`, `docker/` | Integration examples and container setup |

The first implementation milestone is to send a test email through both the standalone service and an embedded Express app using the same core.

Planned licensing: AGPL-3.0 for the platform and MIT for the SDK.
