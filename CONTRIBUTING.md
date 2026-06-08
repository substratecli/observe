# Contributing to Substrate Observe

Thank you for your interest in contributing. This guide covers everything you
need to get the stack running locally and submit a pull request.

---

## Development setup

**Prerequisites:** Go 1.22+, Node.js 20+, Docker Desktop

```bash
git clone https://github.com/substratecli/observe.git
cd observe
cp .env.example .env   # add at least one provider key
```

### Run the full stack (recommended)

```bash
docker compose up -d postgres prometheus
```

Then in two terminals:

```bash
# Terminal 1 — Go backend on :8080
cd backend && go run .

# Terminal 2 — Vite dev server on :5173 (proxies /api → :8080)
cd frontend && npm install && npm run dev
```

Open **http://localhost:5173**. Hot-reload is active on both sides.

### Tests

```bash
# Go
cd backend && go test ./...

# Frontend
cd frontend && npx vitest run
```

---

## Branch & commit conventions

- Branch from `main` for features (`feat/short-description`) and fixes (`fix/short-description`).
- Use **Conventional Commits** for all commit messages and PR titles:

| Prefix | When to use |
|--------|-------------|
| `feat:` | New user-visible feature |
| `fix:` | Bug fix |
| `chore:` | Build, deps, tooling — no user-visible change |
| `docs:` | Documentation only |
| `refactor:` | Code change with no behaviour change |
| `perf:` | Performance improvement |

PR titles must follow the same format — they become the merge commit and
feed the auto-generated changelog on release.

---

## Pull request checklist

Before opening a PR:

- [ ] `go test ./...` passes (backend)
- [ ] `npx vitest run` passes (frontend)
- [ ] `npx tsc --noEmit` passes (no TypeScript errors)
- [ ] UI changes include a before/after screenshot in the PR description
- [ ] PR title follows Conventional Commits format

---

## Reporting bugs & requesting features

- **Bugs** → [open an issue](https://github.com/substratecli/observe/issues/new/choose)
- **Feature ideas** → [start a Discussion](https://github.com/substratecli/observe/discussions/new?category=ideas)

---

## License

By contributing, you agree that your contributions are licensed under the
[Apache License 2.0](LICENSE).
