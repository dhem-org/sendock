# MCP server

Give your agent a searchable, offline copy of Sendock’s public guides and developer API. The server speaks MCP over stdio. It cannot send email, inspect an account or contact Sendock. No API key, Bun, checkout or database is needed once installed. The [agent skill](skills.md) is optional.

## Install locally

**Preview: not published.** Use Node.js 24 and a trusted archive. To create one from source, run `bun install --frozen-lockfile` and `bun run tools:pack` at the project root with Bun 1.4.5 and npm. The archive is in `apps/tools/dist/`. Move it to the target machine, then install in a dedicated directory:

```sh
mkdir -p "$HOME/sendock-docs"
cd "$HOME/sendock-docs"
npm install --ignore-scripts /absolute/path/sendock-mcp-0.1.0.tgz
node -p 'require.resolve("@sendock/mcp/mcp.js")'
```

Installation fetches public dependencies unless cached. Save the printed absolute path; keep the installation directory. Launching the installed file with Node avoids registry lookups. For source development only, `bun run mcp` builds and starts the server in the checkout.

## Choose your agent

Replace `/absolute/path/mcp.js` with the printed path. Use the manual instructions below or, for Cursor and VS Code, generate an install link in this page. Review the command before approving it. No credentials or shell wrapper needed.

### Claude Code

```sh
claude mcp add --transport stdio sendock -- node "/absolute/path/mcp.js"
```

### Codex

```sh
codex mcp add sendock -- node "/absolute/path/mcp.js"
```

### Cursor

Merge into `.cursor/mcp.json` in your project.

```json
{
  "mcpServers": {
    "sendock": { "command": "node", "args": ["/absolute/path/mcp.js"] }
  }
}
```

### VS Code / GitHub Copilot

Merge into `.vscode/mcp.json`, then run **MCP: List Servers** to start Sendock.

```json
{
  "servers": {
    "sendock": { "type": "stdio", "command": "node", "args": ["/absolute/path/mcp.js"] }
  }
}
```

### Gemini CLI

```sh
gemini mcp add sendock node "/absolute/path/mcp.js"
```

### OpenCode

Merge into your project’s `opencode.json`.

```json
{
  "mcp": {
    "sendock": { "type": "local", "command": ["node", "/absolute/path/mcp.js"] }
  }
}
```

### Pi

With MCP support enabled:

```sh
pi mcp add sendock -- node "/absolute/path/mcp.js"
```

### Antigravity CLI (agy)

```sh
agy mcp add sendock node "/absolute/path/mcp.js"
```

### Windsurf

Open the MCP settings in Cascade and merge into `~/.codeium/windsurf/mcp_config.json`.

```json
{
  "mcpServers": {
    "sendock": { "command": "node", "args": ["/absolute/path/mcp.js"] }
  }
}
```

### Custom / Other

Paste this prompt into your coding agent:

```text
Install the read-only Sendock documentation MCP for this project. Ask me for the absolute path to a trusted sendock-mcp-0.1.0.tgz or an existing installed mcp.js. Do not fetch an unpublished Sendock package. Check Node.js 24 and npm. If needed, ask before installing the archive with npm install --ignore-scripts in a dedicated directory outside the project; resolve @sendock/mcp/mcp.js there. Find this client's documented local stdio settings. Show me the change before merging a server named sendock, command node, one argument (the absolute installed mcp.js path), no credentials. Preserve all other settings and stop on conflicts. If unsupported, give me manual instructions instead. Explain how to restart and remove it. Verify by listing tools and calling discover_api for sendEmail. Never send email or change accounts.
```

## Verify and troubleshoot

Restart your client and list the server’s tools. Ask “Which fields does sendEmail require? Cite the schema.”

- `discover_api`: list public operations with no arguments, then request `name` values `sendEmail` and `SendEmail`.
- `search_docs`: try `query` set to `unknown handoff`.
- `read_guide`: try `guide` set to `delivery` or `sdk-python`.

A silent terminal is normal: the process waits for JSON-RPC on stdin. If tools are missing, check client trust settings, run `node --version` and use the absolute Node executable if your GUI has a different PATH. On Windows escape backslashes in JSON. Do not add startup messages to stdout. Only the server is offline; your agent may send prompts and results to its model provider.

## Update or remove

For fresh guides install a newly built archive in a new directory, switch the path and restart. To uninstall, remove only the `sendock` entry via the client’s MCP settings or remove command, restart, then run `npm uninstall @sendock/mcp` in the old installation directory.

**After official publication only:** `npx -y @sendock/mcp` or `bunx -p @sendock/mcp sendock-mcp` would launch the registry package. These commands may access the network; use an installed file for offline sessions.
