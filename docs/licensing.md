# Licensing FAQ

## Which license applies?

Sendock's original software is [GNU AGPL version 3 only](https://github.com/dhem-org/sendock/blob/main/LICENSE) unless an exception below applies. This includes the server, dashboard, documentation site software, backend workspaces and `@sendock/backend`. Third-party works retain their own terms.

| Exception                                                                                                     | Terms                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `sdk/` including the `sendock` Node.js and Python clients                                                     | [MIT](https://github.com/dhem-org/sendock/blob/main/sdk/LICENSE)                                                                    |
| `apps/tools/` CLI and MCP code, `skills/sendock/` skill                                                       | MIT; retain the included notices                                                                                                    |
| `docs/` guides and OpenAPI documents, root README and generated documentation content including MCP snapshots | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); [legal text](https://github.com/dhem-org/sendock/blob/main/docs/LICENSE) |
| Original example snippets in those guides and README                                                          | Also available under [MIT](https://github.com/dhem-org/sendock/blob/main/sdk/LICENSE)                                               |

Package READMEs follow their package's license. The MIT SDK grant includes its generated client code; it does not relicense the platform. The CLI includes the MIT Node SDK. MCP's `guides.json` and `openapi.json` are documentation, not MIT software. For reuse, credit [Sendock contributors](https://github.com/dhem-org/sendock), link the source and license, preserve supplied notices and indicate changes, including previous modifications. No endorsement is implied.

## What third-party notices should I keep?

Keep the dashboard build's license files and `dependencies.md` with the JavaScript and fonts, including shadcn (MIT), Lucide and Geist (OFL-1.1 for the fonts). The backend archive references rather than bundles its external packages. Examples include Express, pg and BullMQ (MIT), Nodemailer (MIT-0), Drizzle and the optional AWS clients (Apache-2.0). MCP uses the MIT Model Context Protocol SDK and Zod. Before redistributing a build, review the actual dependency tree and retain applicable notices, including any Apache NOTICE files. This list is not a transitive dependency audit.

## Can I run a paid service?

Yes. AGPL permits commercial hosting. If you modify the program and users interact with that version remotely over a network, [section 13](https://www.gnu.org/licenses/agpl-3.0.html#section13) requires a prominent offer to **all those users** of access to the version's Corresponding Source, free of charge over the network. Provide a visible source link and make the offer discoverable to API users too. Running an unchanged server alone does not trigger this modification requirement.

Conveying copies, including browser JavaScript, containers or packages, has separate obligations under sections 4–6. Preserve notices, mark changes with dates and supply matching Corresponding Source as required, including build and installation scripts. For downloads, make it available alongside the artifact, not just a moving branch. Keep secrets out of source and builds.

## Can my application stay private?

An independent client using the HTTP API through an MIT SDK generally need not adopt AGPL just for that reason. Native [embedding](embedding.md) in one process is different: the host and library may form one covered work. Package names, separate repositories or a network boundary alone do not decide this. Unrelated applications are not automatically covered merely because they share an owner. Review the actual integration before relying on separation.

## What about commercial embedding and Dhem Cloud?

For proprietary embedding without relying on AGPL, request separate commercial terms privately from the maintainer **before** integration. Identify the version, components, operator and whether you host or redistribute. No alternative license is granted by this page, a paid hosting subscription or installation of the archive.

The copyright owner can use their own code privately and authorize alternative terms for rights they control. If a separate party operates Dhem's private backend, document its permission privately, including the actual components used. Keep proprietary Dhem Cloud-only code outside this repository. Public integrations remain under their stated licenses; private code is not an exception to obligations on covered code.

Check third-party terms and [contribution permissions](https://github.com/dhem-org/sendock/blob/main/CONTRIBUTING.md) for the exact release. Commercial terms cannot waive others' rights. See the [GNU FAQ on separate licenses](https://www.gnu.org/licenses/gpl-faq.html#DeveloperViolate) and [combined works](https://www.gnu.org/licenses/gpl-faq.html#MereAggregation). This guide is not legal advice; seek counsel on uncertain boundaries.
