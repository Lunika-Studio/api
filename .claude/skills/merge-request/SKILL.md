---
name: merge-request
description: Branch naming and pull request template. Use when the user asks to open a PR / merge request.
---

# Pull Request Skill

Lulika repos are hosted on GitHub (`Lulika-Studio` org). Use the `gh` CLI.

## Branch Naming

```
feature/<short-name>
fix/<short-name>
refactor/<short-name>
test/<short-name>
```

## Before Opening

1. All work committed, no unintended files
2. `git fetch origin && git log origin/main..HEAD --oneline`
3. `npm run typecheck && npm test && npm run build` pass

## Create

```bash
gh pr create --base main --title "type: short description" --body-file <file>
```

## Description Template

```markdown
## Summary
- What changed and why

## Changes
- Files/areas modified

## Test Plan
- [ ] Local dev server
- [ ] Happy path
- [ ] Authorization and transaction tests
- [ ] Migration applied locally (if any)

## Notes
Known limitations or follow-ups.
```

## Rules

- Target `main`
- Title follows the commit convention
- Never merge or push without the user asking
