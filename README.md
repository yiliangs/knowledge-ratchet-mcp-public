<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/mark-transparent/kr-mark-dark-256.png">
    <img src="assets/mark-transparent/kr-mark-light-256.png" alt="Knowledge Ratchet logo" width="112">
  </picture>
</p>

<h1 align="center">Knowledge Ratchet MCP</h1>

Knowledge Ratchet is a Model Context Protocol (MCP) server that lets coding agents reuse verified fixes across sessions. Each record describes when to apply a procedure, how it was tested and when to retire it.

For example, a test runner can report success after launching the wrong build. An agent can record the check that caught the mismatch, the environment where it worked and the evidence that the correct binary loaded. A later agent can find that check before starting another test run.

This source distribution includes the TypeScript server, local dashboard and tests. It starts with an empty catalog. The default store lives outside the checkout, and Git publishing is off.

## Quick start

Use Node.js 20 or later and Git. Run these commands from the repository root.

```sh
npm ci
npm test
npm run smoke
```

The smoke tests run a local MCP client against the server. They exercise search, draft review, automatic acceptance and recovery from a failed Git push using a temporary local remote. No model account or API key is required.

Run `npm start` for the stdio server or `npm run monitor` for the local dashboard. See [Local deployment](#local-deployment) to connect an agent.

## Runtime catalog

`ratchet_find` searches only validated managed ratchets from the configured store. Each ratchet has an observable trigger, a proven procedure, verification evidence, scope, and a retirement condition.

Legacy material is outside the MCP boundary. Existing `.claude/rules`, project cards, skills, commands, and `CONTEXT.md` files are neither indexed nor queued. If an old source contains a valuable recovery mechanism, submit that mechanism explicitly as one atomic ratchet draft.

## Publication modes

`ratchet_record` is the single submission surface. The configured publication mode determines what happens after validation and duplicate detection.

| Mode | Behavior |
|---|---|
| `review` | Store one atomic draft under `knowledge/drafts/*.yaml`. It remains absent from `ratchet_find` until `ratchet_review_draft` approves it. This is the default. |
| `automatic` | Record the ratchet directly under `knowledge/entries/*.yaml`, expose it immediately through `ratchet_find`, and return an activation receipt. |

Both modes enforce the same ratchet schema, verification requirements, overlap checks, write lock, and Git publication boundary. Automatic mode bypasses only human approval.

## MCP tools

| Tool | Purpose |
|---|---|
| `ratchet_find` | Search verified managed ratchets |
| `ratchet_get` | Read one complete canonical ratchet |
| `ratchet_record` | Validate and submit one atomic ratchet according to the configured publication mode |
| `ratchet_list_drafts` | Page ratchet drafts by review status |
| `ratchet_get_draft` | Read one complete draft |
| `ratchet_review_draft` | Approve, dismiss, or reopen a draft |
| `ratchet_list_stale` | Find ratchets with expired verification |
| `ratchet_find_conflicts` | Find lexical near-duplicates and possible polarity conflicts among ratchets |
| `ratchet_catalog_status` | Report publication mode, canonical ratchet counts, and draft counts |

Conflict results are candidates for review, not established contradictions.

## Dashboard

`npm run monitor` keeps the monitor attached to the current terminal. `npm run monitor:start` starts it as an idempotent detached process that survives the terminal closing. T3 Code also exposes **Open ratchet monitor** in the project scripts menu and opens its preview automatically.

The monitor is served at `http://127.0.0.1:4747`. It shows managed ratchet activity, complete evidence and retirement details, catalog counts, store revision, and MCP runtime readiness. The dashboard is local because the STDIO server and Git-backed knowledge store live on the same machine.

## Configuration

| Variable | Default |
|---|---|
| `KNOWLEDGE_RATCHET_STORE_ROOT` | `~/.knowledge-ratchet/knowledge` |
| `KNOWLEDGE_RATCHET_AUTO_PUBLISH` | `false` (local writes only) |
| `KNOWLEDGE_RATCHET_PUBLICATION_MODE` | `review` (set `automatic` for immediate activation) |
| `KNOWLEDGE_RATCHET_PUBLISH_BRANCH` | `main` |
| `KNOWLEDGE_RATCHET_MAX_FILE_BYTES` | `2000000` |
| `KNOWLEDGE_RATCHET_MONITOR_HOST` | `127.0.0.1` |
| `KNOWLEDGE_RATCHET_MONITOR_PORT` | `4747` |

The store root is the MCP's complete filesystem knowledge boundary. It does not scan sibling repositories, user rules, or project documentation.

## Local deployment

After building, register the compiled stdio server with your client. Run the corresponding command from the repository root in PowerShell.

```powershell
codex mcp add knowledge-ratchet -- node "$PWD/dist/src/server.js"
claude mcp add --scope user knowledge-ratchet -- node "$PWD/dist/src/server.js"
```

Restart the client after registration.

## Optional Git sync

To share records across machines, use a separate private Git repository with a `knowledge` directory. Set `KNOWLEDGE_RATCHET_STORE_ROOT` to the absolute path of that directory and set `KNOWLEDGE_RATCHET_AUTO_PUBLISH=true` only after checking who can read the remote. Git sync pushes drafts as well as approved records. Review controls search visibility, not access to Git history.

## Managed authoring contract

`ratchet_record` is the only submission surface for new operational ratchets. In review mode it creates or reuses an atomic draft. In automatic mode it creates or reuses the canonical ratchet directly. Draft approval performs canonical creation and draft-state publication under the same process-safe lock and Git commit.

Automatic Git publication requires the store repository to be checked out on the configured publication branch and synchronized with `origin/<branch>`. If a push fails after the MCP creates a local managed commit, the next write retries that pending publication. Unrelated or diverged local commits remain blocked from the managed branch.

A ratchet records only the residual, non-obvious invocation or failure caveat that future agents would otherwise have to rediscover. It does not duplicate behavior already owned by code, tests, executable automation, or canonical documentation.
