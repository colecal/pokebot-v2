# Interactive flow builder

Automation in this system is authored **one way**: as a **Flow** — an ordered
list of steps you program interactively in a live browser, then replay. There is
no YAML watchlist and no per-retailer adapter; you build the steps by doing them.

## Build a flow

```bash
npm run mock-retailer                       # a local target to practice on
npm run build:flow -- --name my-checkout --url http://127.0.0.1:4310
```

A headed browser opens at the target and you get a `flow>` REPL. Each command
**appends a step and runs it immediately** against the live page, so you watch
it work as you go:

```
flow> goto http://127.0.0.1:4310/product/queue-gated
flow> click #add-to-cart
flow> wait #cart-total
flow> goto http://127.0.0.1:4310/checkout
flow> queue #queue-advance [data-mock-queue]        # advance a queue until it clears
flow> fill #ship-name Ada Tester
flow> fixture 4242424242424242 12/30 123            # set the payment fixture
flow> pay #card-number #card-expiry #card-cvc #payment-continue
flow> place #place-order [data-mock-confirmation]   # place the order
flow> prompt click the Continue button              # hand the page to the prompt handler
flow> list
flow> run                                            # replay from scratch in a fresh page
flow> save flows/my-checkout.json
flow> quit
```

### Step commands

| Command | Step | Sensitive |
|---|---|---|
| `goto <url>` | navigate | |
| `click <selector>` / `clicktext <text>` | click | |
| `fill <selector> <value>` | fill (`$card`/`$expiry`/`$cvc` resolve from the fixture) | |
| `secret <selector> <value>` | fill, masked in the saved JSON | |
| `wait <selector\|ms>` | wait for element or time | |
| `assert <text>` | assert text visible | |
| `shot <label>` | screenshot | |
| `queue <advanceSel> <queueSel>` | advance a queue until it disappears | ✔ |
| `pay <cardSel> <expSel> <cvcSel> [submitSel]` | enter payment fixture | ✔ |
| `place <selector> [confirmSel]` | place the order | ✔ |
| `prompt <instruction>` / `promptx <instruction>` | delegate the page to the prompt handler (`promptx` = sensitive) | (promptx) |

Meta: `fixture`, `own`, `list`, `undo`, `run`, `save`, `help`, `quit`.

## Run a saved flow

```bash
npm run run:flow -- flows/my-checkout.json [--headed] [--dashboard] [--port 4320]
npm run demo:flow                       # runs the bundled sandbox checkout with a live dashboard
pokebot show flows/my-checkout.json     # print steps + authorization status
```

`--dashboard` mounts the live view (`apps/local-dashboard`) so each step streams
to a status card over SSE.

## Prompt steps (Claude + Playwright)

A `prompt` step delegates the current page to a `PromptHandler`
(`packages/flow-builder/src/prompt-handler.ts`). The bundled
`heuristicPromptHandler` understands a few intents offline (`click X`,
`fill <sel> with <v>`, `wait for <sel>`, `assert <text>`). To let Claude drive a
page from a free-form instruction, implement the handler against the Claude
Agent SDK with Playwright tool access and pass it to `FlowRunner`/`FlowBuilder`:

```ts
const claudePromptHandler: PromptHandler = async ({ page, instruction }) => {
  // give the model the page (snapshot/screenshot + a tool that performs
  // page.click/fill/etc.) and the instruction; return { ok, summary }.
};
new FlowRunner({ promptHandler: claudePromptHandler });
```

## Authorization (the one safeguard kept)

Non-sensitive steps run against any target. The **sensitive** steps
(advance-queue, payment, place-order, and `promptx`) are autonomous purchase
actions and only execute against a target you're authorized to automate:

- **localhost / 127.0.0.1** — always authorized (sandboxes, your dev server).
- **a site you own** — set `i_own_this` (the `own` command) and provide
  `POKEBOT_FLOW_TOKEN` (optionally pinned with `POKEBOT_FLOW_TOKEN_SHA256`).
- **an allowlisted host** — `POKEBOT_AUTHORIZED_HOSTS=host1,host2` plus the token.

Against any other (external) host, sensitive steps **pause** (or skip/abort,
per `onUnauthorized`) instead of auto-purchasing — see
`packages/flow-builder/src/authorization.ts`. This is the only difference
between "automation framework for sites I control" and a universal checkout bot,
and it costs nothing for your own site or a sandbox.
