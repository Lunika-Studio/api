---
name: commit
description: Conventional commit format and checks. Use when the user asks to commit changes.
---

# Commit Skill

## Format

```
<type>: <short description in lowercase>
```

| Type       | When to use                                              |
| ---------- | -------------------------------------------------------- |
| `feat`     | New feature or significant addition                      |
| `fix`      | Bug fix                                                  |
| `refactor` | Code change that neither fixes a bug nor adds a feature  |
| `test`     | Adding or updating tests                                 |
| `docs`     | Documentation only                                       |
| `chore`    | Build, config, dependency updates                        |
| `style`    | Formatting only                                          |

Examples:

```
feat: add product list page with search and pagination
fix: keep admin session after token refresh
refactor: move order status labels into constants
```

## Before Committing

1. `git status` and `git diff --staged`
2. Run `npm run typecheck`, `npm test`, and `npm run build`
3. Stage specific files, not `git add .`
4. Never commit `.env*` (except `.env.example`) or anything containing keys, passwords, or tokens

## Rules

- Lowercase, no trailing period, describe WHAT changed
- One logical change per commit
- Commit only when the user asks
