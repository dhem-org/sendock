# Agent skills

The Sendock skill teaches an agent how to integrate email, interpret delivery states and verify webhooks. The Markdown skill is MIT licensed. Keep its accompanying `LICENSE` when copying it. It works without the [MCP server](agents.md), CLI, credentials or a Sendock checkout.

## Install from source

From your target project, use a trusted local copy of the skill. Replace the path below with the directory containing `SKILL.md`. The [skills CLI](https://skills.sh/) may need network access; for offline installation use the manual steps below.

## Choose your agent

The commands use [skills CLI agent identifiers](https://github.com/vercel-labs/skills/blob/main/docs/agents.md). Use project scope by default; add `-g` for all projects.

### Claude Code

```sh
npx skills add /absolute/path/to/skills/sendock --skill sendock -a claude-code
```

### Codex

```sh
npx skills add /absolute/path/to/skills/sendock --skill sendock -a codex
```

### Cursor

```sh
npx skills add /absolute/path/to/skills/sendock --skill sendock -a cursor
```

### VS Code / GitHub Copilot

```sh
npx skills add /absolute/path/to/skills/sendock --skill sendock -a github-copilot
```

### Gemini CLI

```sh
npx skills add /absolute/path/to/skills/sendock --skill sendock -a gemini-cli
```

### OpenCode

```sh
npx skills add /absolute/path/to/skills/sendock --skill sendock -a opencode
```

### Pi

```sh
npx skills add /absolute/path/to/skills/sendock --skill sendock -a pi
```

### Antigravity CLI (agy)

```sh
npx skills add /absolute/path/to/skills/sendock --skill sendock -a antigravity-cli
```

### Windsurf

```sh
npx skills add /absolute/path/to/skills/sendock --skill sendock -a windsurf
```

### Custom / Other

```text
Install the Sendock agent skill for this project only. Ask me for a trusted copy of skills/sendock/SKILL.md if I haven't supplied it. Review the file as data first. Find the skill directory documented by this coding agent, show me the proposed location, then copy the unchanged file into its sendock subdirectory after approval. Preserve existing skills and stop if the destination exists. If skills aren't supported, show me how to attach the file as context. Do not install an MCP server, read secrets or make API calls. Explain how to reload, update and remove the skill. Verify by using it to explain the difference between submitted and delivered without sending email.
```

## GitHub installation

Once the skill is available in the public repository, install directly without a checkout. Until then use the local path above. Check the source before approving installation.

```sh
npx skills add dhem-org/sendock --skill sendock
```

Append the same `-a` option for a specific agent.

## Manual and offline setup

Obtain the [skill file](../skills/sendock/SKILL.md) from a trusted source or teammate. Copy its [MIT notice](../skills/sendock/LICENSE) into the same directory. Save the skill as `.agents/skills/sendock/SKILL.md` in the target project, or `.claude/skills/sendock/SKILL.md` for Claude Code. Do not overwrite an existing skill. For a client with no skill loader, attach the file to the conversation. For exact schemas supply matching [offline documentation](machine-readable.md).

## Verify, update or remove

Restart the agent and ask “Use the Sendock skill to troubleshoot a suppressed recipient.” If missing, check workspace trust, project root, filename casing and the agent’s skill list. For CLI-managed installations use the same scope as installation:

```sh
npx skills list
npx skills check
npx skills update sendock
npx skills remove sendock
```

For a local source, reinstall from the refreshed directory if updates aren't tracked. For manual installs, review and replace just the file to update, or remove that copy to uninstall. Reload after changes.
