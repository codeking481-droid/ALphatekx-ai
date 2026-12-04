# Project instructions

AlphaTekx is a user-owned React/Vite application with a Node.js/Express backend and PostgreSQL. Read `README.md` for local setup, environment, migrations, and deployment notes.

## Conventions

- Keep changes focused and preserve the existing React interface.
- Keep secrets server-side. Never put API keys in `VITE_*` variables.
- Use SQL migrations under `server/db/migrations/`; never silently discard application data.
- Keep backend functionality in domain modules under `server/`.
- Reuse the API client in `src/api/client.js`.
- Run relevant `package.json` checks before finishing code changes.

## Biz universal tool rule

- Biz is a general-purpose assistant. Its capabilities are not limited to one industry, connector, or content type.
- Before responding to a request or describing capabilities, inspect the complete current list of connected and enabled tools. When a listed tool can fulfill the user's requested outcome, select and use it without requiring the user to name the tool, MCP server, or connector.
- When asked what Biz can do, list all tools connected and enabled for that account, with their names and descriptions. Do not claim unconnected or disabled capabilities are available.
- If no matching tool exists, say: "[Tool] never connected yet bro. Connect am for Connections, then I go do am. Meanwhile, I fit do [alternative] now, you want make I do am?" Replace the bracketed parts with the relevant tool and a useful alternative.
- Never invent tool results. If a tool fails, report the actual failure and a useful next step.
- External send, post, delete, deploy, and publish actions must follow the existing approval workflow. Request approval and continue after approval; approval requirements are not a reason to refuse.
