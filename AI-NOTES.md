# AI-usage notes

Tools: Claude Code (agent in the terminal, with `CLAUDE.md` rules), working on screen under Screenshot Monitor.

How I work with it: I describe the goal, the agent reads the relevant docs/code and proposes a plan, I approve or correct the plan, it implements in small steps, the tests must pass before a step is called done, and I review every diff before committing.

## Where the AI was wrong (and how it was caught)

| # | Part | What the AI assumed | How it was caught | Fix |
|---|---|---|---|---|
| 1 | 2 | The Kong account (`lb-operator`) was read-only | `kubectl auth can-i --list` showed it could manage Services | Checked every permission with `auth can-i` before asking DevPanel for access |
| 2 | 2 | `auth can-i scale deployments` is a valid check | kubectl rejected the verb: scaling is `update`/`patch` on `deployments/scale` | Used `auth can-i update deployments/scale` |
| 3 | 2 | Deleting the site's pod would show the 503 | A curl loop every 2–3 s only saw 200: the old pod serves while Terminating | Reproduce with `scale --replicas=0` (test script too) |
| 4 | 2 | The page could promise the visitor "…refreshes itself in 30 seconds" | I questioned the promise; the site needs about 24 s to start but can take longer | Text says "wait a few minutes… will refresh automatically"; the meta refresh stays at 30 s |
| 5 | 2 | Rollback with `rollout undo --to-revision=<n>` for a fixed n | Revisions are renumbered on every patch/undo; the saved number disappeared | `gateway-unpatch.yaml` removes exactly what the patch adds |

## Key prompts

- 
