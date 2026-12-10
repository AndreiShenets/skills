---
name: wait-pipeline
description: 'Wait for Azure DevOps (cloud or on-premises) pipeline builds and Octopus Deploy deployments to finish. Use when asked to wait for or watch a pipeline, build, or deployment, or for the deploy phase in "monitor, merge, deploy" / "ensure deploy" workflows.'
---

# Wait for Pipeline & Deployment

Wait for standalone or post-merge Azure DevOps builds (cloud or on-premises) and Octopus Deploy deployments using the bundled [wait script](scripts/wait.mjs).

- **PR checks, reviews, and merges:** use `babysit-pr` / `babysit-and-merge-pr` (`watch_pull_request` in T3 Code), not this skill.
- **Deployments after merge** (e.g. *"monitor, merge, deploy"* / *"ensure deploy"*): complete the PR merge first, then run this skill to await the post-merge Azure DevOps build and its downstream Octopus deployment.

## Inputs

Identify what to wait for before invoking `wait.mjs`:

1. **Azure DevOps target** (if waiting on a build):
   - **Cloud (`--cloud`):** `dev.azure.com` or `*.visualstudio.com` (uses `az pipelines runs`).
   - **On-premises (`--onprem`):** self-hosted Azure DevOps Server (requires the `azure-devops` skill installed beside this skill, or `--azdo <path>` pointing to `azdo.mjs`).
   - **Build selector:** `--build-id <id>`, or `--branch <branch>` with `--commit <merged-sha>` (and `--pipeline <id>` for cloud / `--definition <id>` for on-prem when multiple pipelines target the branch).
2. **Octopus target** (if waiting on a deployment):
   - Explicit `--octopus-task <ServerTasks-id>`, **or**
   - `--octopus-project <name>` with `--octopus-env <env>`.
   - Pass `--octopus-space <space>` (e.g. `Default`) whenever `OCTOPUS_SPACE` is not set in the environment (`--no-prompt` requires an explicit space).
   - If project/environment is unknown, check the repository pipeline YAML first or ask the user before waiting.

## Run

Replace `<skill-path>` with this skill's directory. Run `node "<skill-path>/scripts/wait.mjs" --help` for full flags.

Run `wait.mjs` as a single long-running command (in T3 Code, launch it as a background shell command so the thread wakes when it exits). For PRs touching multiple apps, launch one background `wait.mjs` call per app in parallel. Never write ad-hoc polling or `sleep` loops.

```text
# Azure DevOps Cloud build only
node "<skill-path>/scripts/wait.mjs" --cloud --build-id 12345 --project "My Project"

# Azure DevOps On-Prem build only
node "<skill-path>/scripts/wait.mjs" --onprem --build-id 12345 --cwd "/path/to/my-repo"

# Octopus deployment only (by task ID or project/env)
node "<skill-path>/scripts/wait.mjs" --octopus-task ServerTasks-98765 --octopus-space Default
node "<skill-path>/scripts/wait.mjs" --octopus-project my-service --octopus-env dev --octopus-space Default

# Post-merge deploy: On-Prem ADO build -> Octopus deployment
node "<skill-path>/scripts/wait.mjs" --onprem --branch main --commit a1b2c3d --cwd "/path/to/my-repo" --octopus-project my-service --octopus-env dev --octopus-space Default --json

# Cloud ADO build -> Octopus deployment
node "<skill-path>/scripts/wait.mjs" --cloud --build-id 12345 --project "My Project" --octopus-project my-service --octopus-env staging --octopus-space Default --json
```

When chained (`--cloud`/`--onprem` + `--octopus-*`), `wait.mjs` awaits the Azure DevOps build first. If the build finishes `partiallySucceeded`, it continues to Octopus and reports `outcome: "succeededWithIssues"`. If the build fails (`failed`, `canceled`) or times out, it stops immediately and skips Octopus.

## Report and stop

Report each awaited stage's final **status/state**, **result**, **duration**, and **web URL** (if available), then stop. See `--help` for exit code meanings.

On Windows PowerShell (`pwsh -Command`), non-zero native exit codes are flattened to `1`; append `; exit $LASTEXITCODE` when you need the exact exit code (`--json` emits `outcome`/`exitCode` for wait results, while CLI, auth, and usage errors write to stderr only).

Never auto-retry, cancel, or re-queue pipelines or deployments, scrape build logs, or edit code.
