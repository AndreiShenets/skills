---
name: babysit-and-merge-pr
description: Watch and squash-merge one or more PRs once checks pass, then delete their remote and local branches. Use when the user asks to watch and merge PR(s).
---

# Babysit and Merge PR

Load and follow `babysit-pr` for watching, review/CI handling, rebasing, and pre-merge freshness checks. This skill authorizes merging once ready and extends `babysit-pr` to one or more PRs with squash-merge and branch cleanup.

## Workflow

1. **Watch each target PR** via `babysit-pr`. In T3 Code, pass `until: "merged"` to `watch_pull_request`; register watches for all pending PRs before ending a turn.
2. **Merge each ready PR** (in user-specified order, base-before-child for stacked PRs, or as each passes `babysit-pr`'s merge gate):
   - Run `babysit-pr`'s pre-merge freshness check right before each merge (earlier merges advance the base branch and can make remaining PRs `BEHIND` or `DIRTY`).
   - Squash-merge without auto-deleting branches so cleanup stays guarded, matching the verified head SHA where supported: use `pull_request_merge` (squash) if available, otherwise the PR host's CLI/API (e.g., for GitHub: `gh pr merge <pr> --squash --match-head-commit <sha>`).
   - Confirm the PR state is `MERGED` before deleting branches. If queued in a merge queue, keep watching until merged.
   - On merge rejection: if the base moved, rebase and re-wait via `babysit-pr`; if squash-merge is disabled or approvals/permissions block it, stop on that PR without falling back to another merge method, unwatch it, and report the blocker.
3. **Delete remote and local branches** after confirming `MERGED` (skip if another open PR targets the branch as its base):
   - **Remote**: delete the head branch on the PR's head repository (skip if already auto-deleted or on a fork without push rights).
   - **Local**: if a matching local branch exists, verify its tip is an ancestor of the merged PR head (`git merge-base --is-ancestor <branch> <merged-head-sha>`); if it has unpushed commits, keep it and report it.
   - If the local branch is checked out in the current worktree and the working tree is clean, switch to the base branch and `git pull --ff-only` first; if the working tree is dirty or the branch is checked out in another worktree, keep the branch and report it.
   - Delete with `git branch -D <branch>` (squash commits do not share ancestry, so `-d` refuses).

## Completion

Done when every target PR is squash-merged and its remote and local branches are deleted (already-absent branches count as done). Continue independent PRs if one hits a blocker. Before handing back with any blocked, obsolete, closed-unmerged, or retained-branch PR, unwatch still-watched PRs (per `babysit-pr`) and report each PR's merge and branch-cleanup status.
