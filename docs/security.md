# Security

## Threat model

The framework defends against three failure classes:

1. **The agent doing something unauthorized** — buying on a real retailer, solving a real CAPTCHA, exceeding a budget. Mitigated by the default-deny policy engine, capability validation, POL-003 defense in depth, spending/price/quantity rules, test-payment enforcement, and the no-resume state machine.
2. **Misconfiguration or malicious config** — forged capability flags, a "borrowed" owned-store entry, an over-broad API scope list. Mitigated by registry validation, proof-of-control (env token + optional SHA-256 pin + domain allowlist), and scope checks against the granted list rather than the requested one.
3. **Operator-harm** — runaway spend, duplicate orders, lost audit trail. Mitigated by spending limits seeded from persisted orders, idempotent cart/notification keys, WAL-mode SQLite, and decision logging that records *allows* as well as blocks.

## Hard guarantees

- **No evasion tooling exists in the codebase.** No stealth plugins, fingerprint spoofing, proxy rotation, CAPTCHA-solver integrations, or hidden-iframe tricks — and POL-000 blocks those action types in every mode so they cannot be added behind a flag.
- **Third-party autonomy is structurally impossible**: monitor adapters have no checkout methods; the registry rejects third-party capability claims; POL-003 and POL-010 block at evaluation time; the state machine cannot resume past a human pause.
- **Payments are test fixtures** (industry-standard test PANs) unless an operator implements their own provider AND enables `production_payment_approved` under verified proof of control for their own store.
- **Every sensitive decision is auditable**: timestamp, trace id, mode, retailer, action, rule, reason, safe alternative — in SQLite, JSONL logs and metrics.

## Secrets handling

- Proof-of-control token: environment variable only; pin its SHA-256 in config. Rotate by updating both.
- API credentials: inject via environment into your `CommerceApiProvider`; never log them (the scoped client logs scopes and operation names, not credentials).
- The SQLite database contains order history and decisions but no card numbers beyond fixture ids.

## Responsible-use boundaries

This project intentionally does not and will not implement: real-CAPTCHA solving or outsourcing, queue bypassing, retailer anti-bot evasion, automated account creation, multi-account purchasing, or purchase-limit circumvention. PRs adding such capabilities should be rejected on review; the policy unit tests (`tests/unit/policy-rules.test.ts`) will fail loudly if the rules are weakened.
