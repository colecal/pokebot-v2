# Deployment

pokebot is **local-first** by design: a laptop is the intended production environment. There is no hosted service, no shared database, and no credential ever leaves the machine.

## Local

```bash
npm install && npx playwright install chromium
npm run mock-retailer     # keep running (sandbox mode only)
npm run cli -- run --watchlist <your-watchlist.yaml>
npm run dashboard         # optional: http://127.0.0.1:4320
```

State lives in `data/pokebot.sqlite` (WAL mode). The process is crash-safe: on restart, interrupted attempts are detected and closed out before new work starts. Long-running monitoring is just the CLI under a process supervisor (systemd user unit, launchd, pm2) with `--polls` and per-retailer rate limits doing the pacing.

Secrets: `POKEBOT_OWNED_STORE_TOKEN` (proof of control) via your shell/secret manager — never in the repo. The SHA-256 pin in the watchlist file is safe to commit; the token is not.

## CI/CD

`.github/workflows/ci.yml` runs on every push/PR:

1. `npm ci`
2. `npx playwright install chromium --with-deps`
3. `npm run typecheck`
4. `npm run test` (unit + integration)
5. `npm run test:e2e` (mock store via Playwright webServer)
6. uploads the Playwright report on failure

Branch-protection suggestion: require the full pipeline green before merge; the blocked-action regression suite is the contract that safety behavior never regresses.

## Release lifecycle

- trunk-based development; feature branches → PR → CI → review → merge
- version workspaces together (fixed versioning) — the policy engine's rule ids are a public contract; removing/weakening a rule is a **breaking change** and must be called out in the changelog
- tag releases; `npm run test:all` is the release gate
