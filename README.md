# Keera for VS Code

A native VS Code client for **Keera** — orchestrate teams of AI coding agents directly from VS Code.

## Features

- **Projects & Agents sidebar** — auto-detects the open VS Code workspace against your Keera projects, displays live agent status (`running`, `needs_input`, `waiting`, `idle`), and lets you spawn, restart, or delete agents.
- **Native VS Code Terminals** — attaches VS Code `Pseudoterminal` tabs directly to Keera's persistent server-side PTY WebSockets (`/{project}/ws?agent_id={id}` and `/engineering-manager/ws`), including history replay and terminal resize sync.
- **Inbox** — surfaces pending agent questions and permission requests with a sidebar badge and native QuickPick / InputBox replies.
- **Tasks** — view, create, update status, and delete tasks on the active project.
- **Worktrees** — inspect agent git worktrees and open any worktree in a new VS Code window.
- **Status Bar** — live connection status, running agent count, and pending inbox count.
- **Live updates** — the sidebar subscribes to Keera's broadcasting WebSocket (`/app/local`, channels `sidebar-agents`, `sidebar-inbox`, `sidebar-tasks`, `sidebar-projects`) instead of polling, reconnects with exponential backoff, and refetches all state after every reconnect.

## Settings

- `keera.serverUrl` — Base URL of your local Keera server (default: `http://127.0.0.1:4545`).

## Development

```bash
npm install
npm run typecheck
npm run build
```

Open this folder in VS Code and press **F5** (`Run Keera Extension`) to launch an Extension Development Host window.
