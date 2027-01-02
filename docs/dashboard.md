# Dashboard, identities and organizations

The dashboard is optional. The default standalone API is **headless**: no authentication routes, account SMTP or UI configuration. The existing [developer key bootstrap](api-keys.md) works without users, an identity provider or a browser. Enabling the dashboard does not change `/v1` or its credentials.

## First send locally

Use Node 24, Bun 1.4.5, Docker Compose v2+ and OpenSSL. The default `compose.yaml` is for loopback development only. This example starts its seeded organization, not a production tenant.

```sh
bun install --frozen-lockfile
export SENDOCK_DEV_KEY="$(openssl rand -hex 32)"
export SENDOCK_AUTH_SECRET="$(openssl rand -hex 32)"
export SENDOCK_DASHBOARD=standalone
# Optional, to try switching to another organization:
export SENDOCK_ALLOW_ORG_CREATION=true
docker compose up --build --wait
export DATABASE_URL=postgres://sendock:local-only@127.0.0.1:55432/sendock_dev
umask 077
private=$(mktemp -d)
bun run owner "$private/setup" owner@example.test 00000000-0000-4000-8000-000000000001
```

1. Open [Set up Sendock](http://127.0.0.1:3000/setup). Paste the code from the private file using a secure local editor. Never print or log codes, sign-in links or API keys. Don't put them in source control. Use `127.0.0.1`, not `localhost`, throughout this example.
2. Register with the exact invited email. Open [Mailpit](http://127.0.0.1:8025) and follow the verification link. Sign in **in the setup tab** and accept the invitation. In a different tab, enter the setup code again after signing in. Delete the private file after use. Returning users just sign in.
3. Overview reads the configured provider and domain state. `sendock.test` is already verified for **Local**. Create a named sending key. Copy the one-time secret straight into your application’s secret store. This is a real credential restricted to one domain registration, never an admin key.
4. Send the prefilled test. The dashboard uses your session, not the new key. Open the test email and compare the recipient events with Mailpit. SMTP `submitted` means the relay accepted the message; even SES `delivered` does not prove inbox placement. Overview links to your latest test; Emails includes application submissions too. Use [the developer API](../README.md) to send from your application.
5. Members with sending access can dismiss or reopen the checklist without changing resources. Viewers see sending volume and recent emails instead of setup tasks. Use the organization picker to switch, Settings to invite members, and the account menu to sign out or revoke other sessions. `Ctrl/⌘ K` searches pages available to your role when no menu or dialog is open. Press Enter to open the first match or Escape to return to the previous control. The first Tab stop skips navigation.

`docker compose down` preserves the database, including ownership. Reuse the installation secret. On a previously owned installation, sign in or use password recovery instead of repeating setup. Compose Mailpit is ephemeral. No additional organization gets the seeded domain. Other organizations need [their own verified domain](domains.md). The development seed and Mailpit indicators aren't DNS bypasses.

## Sending dashboards

- **Overview** combines setup, the five most recent emails (`emails:read`) and volume (`usage:read`). **Usage** shows current day and month quota consumption and the [accounting projections](usage.md) for 7, 14, 30 or 90 UTC intake days including today. Both rates divide recipient counts by submitted recipients in the same range. Bounces include all bounces, not just the hard bounces used in reputation policy. No submissions means no rate. SMTP has no delivery feedback.
- **Webhooks** (`webhooks:manage`): [configure encryption](webhooks.md) before adding endpoints. Copy new signing secrets on creation or rotation; they cannot be retrieved. Inspect deliveries for the original event formatted as JSON, HTTP status and safe attempt errors, not response bodies or headers. Test and replay enqueue work; refresh to check completion. Replay requires a failed delivery and an unchanged, active destination.
- **Suppressions** (`suppressions:manage`): filter by exact case-insensitive address and reason, including retired entries. Removing one record does not remove other blocks. Confirm consent before removing a complaint or hard bounce. Omit query strings from access logs.

- **Emails** requires `emails:read`. Search subject, sender, recipient or message ID, filter by overall status and inclusive UTC acceptance dates, and sort by acceptance time. Results are paged server-side (20 per page). Filters, page and selected message are in the URL: treat links and browser history as sensitive, and omit query strings from access logs. Links grant no access. Details show recipient outcomes, attempts, safe reason codes and events, never message bodies.
- **Domains** uses the onboarding DNS checks. Select a registration to inspect ownership and provider readiness, recheck DNS, disable, enable or delete. Disabling invalidates queued work; deleting also retires the registration permanently. Re-registering the name won't rebind existing keys. Suspension remains operator-only.
- **API Keys** shows prefixes and approximate last use (five-minute update interval). Select a name to inspect grants, rename, schedule or shorten expiry (local time), rotate or revoke. Rotation invalidates the old secret immediately, preserving scope and expiry. For uninterrupted cutover create a second key, deploy it, then revoke the first. Copy new secrets immediately; they are shown only once.

## Self-hosting and upgrades

Owners and administrators can use **Contacts** to import and export profiles, manage memberships and topics, preview segments, record consent and review marketing limits. See [permission-based marketing](marketing.md) before enabling any marketing dispatch.

For [production Compose and migrations through 0011](operations.md), use the operations runbook. Use a dedicated database, Redis, HTTPS and an independent, functioning account SMTP relay. Configure the worker for [SMTP or SES](embedding.md) separately. Don't run the development seed, expose development ports, or use the sample Compose defaults in production. Back up PostgreSQL and secrets, stop old hosts, build with `bun run build`, and run `bun run migrate` once. 0005 adds product identities, membership and invitation records; 0006 adds isolated Better Auth tables. 0007 and 0008 index suppression filters and recent emails; allow time for index builds. Existing organizations start **without human owners**. No key, domain, sending policy, role or message history is inferred from an email address or promoted. These migrations also work for headless upgrades.

With `DATABASE_URL` set privately, choose **one** operator command:

```sh
umask 077
private=$(mktemp -d)
# Empty installation: creates the Default organization.
bun run owner "$private/setup" "$OWNER_EMAIL"
# OR: explicitly assign an existing ownerless organization (including CLI-bootstrapped ones).
bun run owner "$private/setup" "$OWNER_EMAIL" "$ORG_ID"
```

Transfer the 0600 file securely to the intended owner. The credential is bound to an organization and verified email, hashed at rest, single use and valid for 24 hours. Rerunning against that ownerless organization with a new file invalidates its previous code. Once owned, setup cannot replace an owner. Installation operators have no automatic membership; a dashboard owner cannot modify installation policy. `bun run bootstrap` is still for a **developer API administrator key**, not a login. If using both, specify the organization UUID for the second operation. Never infer an owner from an existing key.

### Standalone API environment

In addition to [the normal API settings](embedding.md):

| Variable                                                                | Meaning                                                                                                                                                                                                 |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SENDOCK_DASHBOARD`                                                     | Unset or `off` (headless), `standalone` (Better Auth), or `logto`.                                                                                                                                      |
| `SENDOCK_API_ORIGIN`                                                    | Public API origin, e.g. `https://api.example.org`. No path or trailing slash. HTTP only for loopback.                                                                                                   |
| `SENDOCK_UI_ORIGIN`                                                     | Exact dashboard origin, defaults to API origin. No wildcard. Use the same site and scheme for standalone cookies.                                                                                       |
| `SENDOCK_STATIC`                                                        | `true` by default. Set `false` to serve assets elsewhere. The API still returns `/config.json`.                                                                                                         |
| `SENDOCK_AUTH_SECRET`                                                   | Standalone only. At least 32 characters; generate 32 random bytes with a CSPRNG. Persist privately, identical across replicas, independent of developer keys and webhook secrets.                       |
| `SENDOCK_REGISTRATION`                                                  | `invite` (default), `closed` (only initial owner setup permits a new account), or explicit `public`. Existing verified users can still accept invitations when closed.                                  |
| `SENDOCK_ALLOW_ORG_CREATION`                                            | `false` by default. `true` allows **any authenticated user** to create and own new organizations. Consider the default sending policy and abuse risk before enabling, especially with public signup.    |
| `SENDOCK_AUTH_FROM`, `SENDOCK_AUTH_SMTP_HOST`, `SENDOCK_AUTH_SMTP_PORT` | Required for account and invitation mail. Port 465 uses implicit TLS, other ports require STARTTLS except local development.                                                                            |
| `SENDOCK_AUTH_SMTP_USER`, `SENDOCK_AUTH_SMTP_PASSWORD`                  | Optional relay credentials; provide both when authentication is needed.                                                                                                                                 |
| `SENDOCK_GITHUB_ID`, `SENDOCK_GITHUB_SECRET`                            | Optional standalone GitHub OAuth app. Callback `${SENDOCK_API_ORIGIN}/api/auth/callback/github`. New social accounts require public signup. No implicit account linking.                                |
| `SENDOCK_TRUSTED_PROXIES`                                               | Optional comma-separated trusted proxy IPs/CIDRs. Otherwise Express uses the socket peer for throttling. Have the last trusted proxy **overwrite** forwarded IP headers; never trust arbitrary clients. |
| `SENDOCK_MAILPIT`                                                       | Development-only SMTP indicator, not a transport selector. Set `true` only if the worker actually uses Mailpit.                                                                                         |

Set environment through the process supervisor or secret manager. Only the development subset is forwarded by Compose. Run the built server and worker as described in [embedding](embedding.md). Do not proxy or cache `/api/*` responses as static files. Protect `/config.json` and static assets from modification; the configuration determines where credentials are sent. Redact auth headers, cookies, query strings, request/response bodies, OAuth callbacks, invitation links and SMTP traffic from logs and telemetry.

[Better Auth on Express](https://www.better-auth.com/docs/integrations/express) handles password hashing, email verification (one hour), recovery (30 minutes), signed HTTP-only SameSite=Lax cookies (Secure on HTTPS) and server-side PostgreSQL sessions (seven days, no cookie cache). Passwords require 12–128 characters. Reset revokes existing sessions. Auth POSTs require trusted origins and are capped at 16 KiB; the proxy must preserve Content-Length. Database-backed IP limits include 10 sign-ins per minute and five signups, verification requests or reset requests per five minutes. Apply additional edge controls on exposed installations. Account mail does not depend on Sendock delivery, quotas, a sending domain or a worker. Test the relay before rollout; monitor `auth_mail_error` and let users retry verification/recovery after outages. Treat PostgreSQL backups and the relay as sensitive.

## Authority and switching

The selected provider verifies identity. Sendock maps stable issuer + subject to a product user. It never merges by email. Changing providers does **not** migrate memberships automatically; plan a verified handoff before switching. One person can belong to many organizations. The URL and last-used preference select an organization; the server checks current membership before granting access. Developer keys never follow that selection. Onboarding and developers can issue only domain-bound sending keys. Administrators and owners can also issue organization-wide credentials with a subset of their effective grants. Developers cannot modify organization-wide keys. Removing a member does **not** revoke keys they created: review them separately.

| Role      | Capabilities                                                                                                |
| --------- | ----------------------------------------------------------------------------------------------------------- |
| Viewer    | Read status and usage grants; inspect the member roster.                                                    |
| Developer | Viewer plus send, manage domains, inspect keys and issue scoped sending keys.                               |
| Admin     | Developer plus provider provisioning, webhook and suppression grants; invite and manage developers/viewers. |
| Owner     | Admin plus managing admins and transferring ownership.                                                      |

The UI only exposes implemented operations. Neither operator-only suspension nor additional backend features are granted by displaying a link. Invitations are sent directly via account SMTP, expire in seven days, require a matching verified email, and can be canceled. Reissuing supersedes the previous invitation. Limit: 50 per organization **and** per inviting user per hour across organizations. Role changes/removal invalidate invitations that member issued. Ownership requires an explicit transfer to another member within ten minutes of authentication. The old owner becomes admin in the same transaction. The owner cannot be removed or demoted directly.

## Static UI and source development

`bun run build` generates `apps/dashboard/dist`. Serve its contents at an origin root, not under an arbitrary subpath. Rewrite client paths (including `/setup`, `/join`, `/sign-in`, `/reset-password`, `/callback` and organization routes) to `index.html` without rewriting API or missing asset paths. Supply `/config.json` with no caching on that origin by proxying the API's response or copying the public JSON at deployment. Don't put secrets in it or in `VITE_*`. Example:

```json
{
  "apiBase": "https://api.example.org",
  "auth": { "mode": "standalone", "registration": "invite", "github": false }
}
```

Use TLS, a restrictive Content Security Policy, no framing, and `Referrer-Policy: no-referrer`. Prefer same origin; for separate origins use same-site hosts or proxy the API. Configure the exact UI origin on the API so credentialed CORS, email redirects and CSRF checks agree. The server policy, not this JSON, controls registration. There is no Next.js server, SSR or second backend.

For hot reload set `SENDOCK_UI_ORIGIN=http://127.0.0.1:5173` before starting the API on port 3000, then `bun run dashboard:dev`. Vite proxies only `/config.json`. The UI uses strict TypeScript, TanStack Router, per-user Query caches with organization-scoped keys, Table, React Hook Form and Zod contracts. Extend `src/ui.tsx` and the adapted shadcn/ui primitives in `src/components/ui`; use semantic light/dark tokens from `src/style.css`, Tailwind utilities, Lucide and Sonner. Reserve Recharts for actual analytics. No secret-bearing mutation results in persistent client caches. Keep navigation aligned with backend grants, including on deep links.

Use `bunx playwright install chromium` (or set `CHROMIUM_PATH` to an existing browser), then `bun run test:browser`. The tests build, start temporary loopback services with Docker Compose, and exercise Express and independently hosted assets. The browser flow covers all eight workspace pages, including receipt links, role changes, organization isolation, keyboard navigation and recovery from failed requests. It uses Mailpit for email. Populated webhook lists, payloads and failed attempts use intercepted local responses; the test opens replay confirmation without dispatching a webhook.

For visual review set `SENDOCK_SCREENSHOTS` to a private temporary directory; only fixture data is intended for capture. Do not enable traces on real credentials.

<!-- repo-only:start -->
### Dashboard design conventions

- Use `Page` for the page title, optional description and primary action. Use `Panel` for titled sections, with `.panel-body.stack` for padded content or a list for full-width rows. Use `Empty`, `ErrorState` and `Loading` for alternate states.
- Keep Geist for interface text and Geist Mono for identifiers and code. Use the shared heading scale, 14px body, 13px supporting copy and 12px metadata. Reserve filled teal for primary actions and completed steps; pair status colors with labels.
- Use `--canvas` behind `--surface` panels. Use `--gutter` for page edges, `--inset` for panel padding and `--control` for control height. Define colors in both themes in `apps/dashboard/src/style.css`, not in feature components.
- Wrap data tables in `.panel.table-wrap`. Records stack at 740px or less of available page width, not viewport width. Use `.stack-table`, a row header, `data-label` matching each data column heading and an optional `.table-action`. Keep the table caption and column headers.
- Review both themes at 1280px, 820px, 390px and 320px with the browser fixtures above. Check the drawer, keyboard focus, wrapped values and primary actions.

<!-- repo-only:end -->

## Optional host billing page

An embedding host may opt in by providing a `hostedBilling` handler to the dashboard adapter **and** setting `hostedBilling: true` in its public dashboard configuration. Standalone installations omit both. No provider dependency, subscription, hosted limits or billing calls are required for self-hosting. Config controls visibility, not authorization: the adapter verifies the current organization owner on every request, independently of developer keys.

Only the owner sees Billing in navigation and search. The page shows host-reported billing periods, included and billable recipients, plan comparisons, payment and production access status. Overview also surfaces payment warnings and usage thresholds. These periods need not match the UTC calendar counters under Usage. Organization changes and role changes discard private client state. Production access remains independent of payment.

<!-- repo-only:start -->
The optional `GET` and `POST` at `/api/dashboard/organizations/:orgId/billing` use the same dashboard headers and identity proof as other dashboard requests. See [the host interface](../apps/dashboard/src/billing-types.ts). Return a view including the current plan even when it is retired. Set `action: null` on unavailable choices. The UI sends an opaque plan key, integer USD cents for the overage cap, a recipient count for the reserve, or a plain-text review request (10–2,000 characters). Validate every action against current server-side state and derive account and pricing from trusted mappings, never from the browser. Only return provider-generated HTTPS destinations for checkout and portal; keep credentials, redirect URLs and usage details out of logs, cached responses and public config. A browser redirect is not evidence of payment. These optional host endpoints are outside the standalone OpenAPI contract.

<!-- repo-only:end -->

## Embedded and managed identity

<!-- repo-only:start -->
For embedding, keep the developer adapter and mount [the optional dashboard adapter](embedding.md#dashboard-and-developer-credentials) separately. The private [dashboard OpenAPI contract](dashboard.openapi.json) describes Sendock-owned routes, **not** Better Auth, the Logto provider, or the [developer API](openapi.json).

<!-- repo-only:end -->

Managed installations can select `logto` and set `LOGTO_ENDPOINT`, `LOGTO_APP_ID`, `LOGTO_RESOURCE` (defaults to `https://api.dhem.io`) and `LOGTO_SCOPES` (required, space-separated). Register `${SENDOCK_UI_ORIGIN}/callback` and post-logout `${SENDOCK_UI_ORIGIN}/`. Use the [official React SDK](https://docs.logto.io/quick-starts/react) with an SPA client and API resource. Configure required application scopes explicitly, e.g. the existing `access:dhem-api` plus a separately provisioned Sendock scope. No scope is an organization grant.

The API validates the resource access JWT with cached issuer JWKS, issuer, audience, expiry, subject and every required scope. A matching, independently verified app ID token supplies `email` and `email_verified=true`; include those claims and `auth_time` (required for recent-auth transfers) in the Logto configuration. The transfer dialog can request a new sign-in with `max_age=0`; reopen it after reauthentication. Never use a profile token alone for API access. Provider logout/disablement and token expiry are distinct: use short-lived tokens and perform live account-status checks in the host where required. This adapter does not connect to a private Dhem user database. The test uses local JWKS only; no real tenant or GitHub credentials are needed.
