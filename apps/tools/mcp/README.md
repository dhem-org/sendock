# @sendock/mcp

Read-only offline Sendock documentation and public OpenAPI over MCP stdio. Local preview, **not published**. Install a trusted archive with Node.js 24 and npm in a separate directory:

```sh
npm install --ignore-scripts /absolute/path/sendock-mcp-0.1.0.tgz
./node_modules/.bin/sendock-mcp
```

Set the MCP client command to the absolute path of the installed binary with no arguments or environment settings. It waits for JSON-RPC on stdin. List tools and try `discover_api` with `name: sendEmail`. No network or account access. Replace the package and restart to refresh the snapshot.

See [setup and troubleshooting](https://sendock.dhem.io/docs/agents/). MIT (see LICENSE). Not published.

guides.json and openapi.json: [Sendock documentation](https://github.com/dhem-org/sendock/tree/main/docs), Sendock contributors, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) (DOCS-LICENSE). Guides are filtered and reformatted for offline use; the API document is unchanged.
