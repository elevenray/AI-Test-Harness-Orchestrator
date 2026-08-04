# AI Test Orchestrator

A multi-agent harness that turns a user story into an executed, reported test
cycle — with validation gates that stop a bad generated test before it reaches
the report.

```bash
npm install
npm run demo:target &    # throwaway app under test, on :4173
npm run demo             # full cycle — no API key, no network
```

That runs a real cycle against a real page. Part of what you'll see:

```
▸ Writing automation (concurrency 4)
  ✔ automation_manifest art-manifest-tc-001 — clean
  ✔ automation_manifest art-manifest-tc-002 — clean
  ✖ automation_manifest art-manifest-tc-003 — BLOCKED
    ✖ [assertion.tautological] (line 9) Assertion compares literal to literal:
      `expect(true).toBe(true)` — always true regardless of the product.
    ✖ [assertion.swallowed-failure] (line 13) Empty catch block swallows any
      failure inside the try.
    ✖ [selector.hallucinated] (line 6) Selector `#submit-button` is declared as
      `observed` but is absent from the target DOM.
    ✖ [determinism.hard-wait] (line 7) Uses `waitForTimeout`, which flakes
      under CI load.
  ✔ automation_manifest art-manifest-tc-003 — clean
  ↻ tc-003 repaired on attempt 2
```

That rejected test would have run. It would have passed. It tested nothing.

---

## The problem

Traditional test automation is single-threaded: one engineer reads
requirements, writes cases, builds automation, runs it, triages failures, and
reports — serially, per feature, per release. It doesn't scale with release
velocity.

Handing that pipeline to LLM agents removes the bottleneck and introduces a
worse one. **An agent under pressure produces a test that runs green without
testing anything**, and that output is more expensive than no test at all: it
occupies a slot in the suite, reports a pass, and buys false confidence that
survives until the feature breaks in production.

So the interesting engineering problem here isn't "call an LLM to write a
test." It's everything that has to be true before you can trust what comes back.

## What it does

Given a user story, the orchestrator generates test cases, fans them out to
specialised agents working in parallel, validates every handoff, runs the
suite, triages the failures, and hands back one summary a person can read in
two minutes.

The human is in the loop at the start (write the story) and at the end (review
the summary) — not in the middle.

```
   User Story ──► Test Case Generator ──► test_plan.json
                                              │
                          ┌───────────────────┴───────────────────┐
                          │        Orchestrator / Router          │
                          └───────────────────┬───────────────────┘
                                              │  fan out, one agent per case
              ┌───────────────┬───────────────┼───────────────┐
              ▼               ▼               ▼               ▼
        Automation Dev   Automation Dev   Automation Dev   UI Tester
              │               │               │               │
              └───────────────┴───────┬───────┴───────────────┘
                                      ▼
                          ╔═══════════════════════╗
                          ║   VALIDATION GATES    ║ ◄── the part that matters
                          ╚═══════════╤═══════════╝
                          pass │      │ blocked
                               │      └──► repair loop ──► else quarantine
                               ▼
                      Run ──► Defect Detector ──► Regression
                                      │
                                      ▼
                              Manager (consolidate)
                                      │
                                      ▼
                            Summary → Human Review
```

## The gates

Every artifact passes eight gates before it is allowed downstream. Each check
corresponds to a specific way a generated test can be green and worthless.

| Gate | Catches |
|---|---|
| **schema** | Malformed handoffs, attributed to the agent that produced them rather than discovered three stages later |
| **plan-quality** | Unfalsifiable acceptance criteria ("works correctly"), non-executable steps, negative cases with no negative outcome, near-duplicates |
| **assertion** | No assertions · `expect(true).toBe(true)` · self-comparison · vacuous matchers on fixtures · assertions reachable only inside an `if` · try/catch swallowing the failure · `.skip` / `.only` · commented-out assertions · unenforced soft assertions · a manifest that miscounts its own assertions |
| **selector** | Hallucinated elements, cross-checked against a DOM snapshot harvested from the running target |
| **determinism** | `waitForTimeout` · unawaited retrying assertions · unseeded random data · module-scope mutable state · forced serial mode |
| **coverage** | Planned cases that produced no automation; duplicate or orphaned manifests |
| **traceability** | Defects citing a test case or artifact that does not exist |
| **sanitization** | API keys, JWTs, hardcoded credentials, internal hostnames, private IPs, personal email addresses in any artifact |

The gates are usable standalone, on an artifact from any pipeline:

```bash
npx tsx src/cli.ts gate --file some-artifact.json
npx tsx src/cli.ts gate --list
```

### Two decisions worth arguing about

**The selector gate checks agent claims against ground truth, twice.** The
manifest must declare every selector it used, *and* every declared selector must
exist in a DOM snapshot the runner harvested — not one the agent produced.
Either check alone is bypassable: an agent that uses a selector it never
declared escapes verification entirely. So code is checked against declarations,
and declarations against reality.

**Facts are computed; only judgement is delegated.** The manager's counts and
verdict, and the regression agent's transitions, are derived arithmetically from
the accepted artifacts — no model involved. Ask a model to summarise a cycle and
it will produce a fluent report with figures that are approximately right, and
those figures are the part nobody verifies, because verifying them means redoing
the work the summary exists to save.

The model is called only where the question is genuinely linguistic: *is this
regression explained by the change summary?* If that annotation fails or is
declined, the transition stays marked unexplained rather than defaulting to
benign. Prose can be generated. Numbers a release decision rests on cannot.

## The contract pattern

Every agent-to-agent handoff is a typed schema, not a paragraph of prose.

- **Structured handoffs.** What makes the pipeline debuggable and lets agents
  run in parallel without stepping on each other.
- **Provenance is stamped by the orchestrator, never by the agent.** An agent
  cannot forge where its output came from, which is what makes the trace chain
  trustworthy enough to gate on.
- **Failure containment.** A blocked artifact gets its findings — and the
  specific remedy for each — fed back for another attempt. Most first-attempt
  failures clear on the second pass. What doesn't is *quarantined and reported*,
  never silently dropped.
- **Idempotent retries.** Any agent can be re-run on its own contract without
  replaying the pipeline.
- **Traceability.** Every defect resolves back to the exact case, agent, and run
  that produced it. The ledger is append-only and keeps rejected artifacts too —
  what an agent *tried* to hand off is the most useful debugging signal there is.

If you're evaluating this repo, [`src/contracts`](src/contracts) and
[`src/validation`](src/validation) are the ones that matter. The agent prompts
are the least interesting part.

## Agent roster

Each agent is a **skill + contract**: the skill defines what it knows how to do,
the contract defines what it receives, what it must produce, and how it hands
off.

| Agent | In | Out |
|---|---|---|
| Test Case Generator | User story | `test_plan` — cases with type, priority, falsifiable acceptance criteria |
| Automation Dev | One test case + DOM snapshot | `automation_manifest` — spec source, every selector declared with its source, assumptions flagged |
| UI Tester | DOM snapshot | `ui_findings` — layout, error states, a11y gaps, each with mandatory evidence |
| Defect Detector | Run results | `defects` — deduped by root cause, classified product-bug / test-defect / infrastructure / flake |
| Regression | Current run + stored baseline | `regression_report` — transitions computed, not generated; includes coverage that *disappeared* |
| Manager | Everything above | `summary` — computed counts, derived review queue, markdown |

Add or remove agents freely. The contract pattern is what matters, not this
exact list.

## What actually works

Everything above runs. Specifically:

- ✅ Contracts, all eight gates, repair loop, parallel fan-out, ledger, CLI
- ✅ 40 tests (`npm test`) over the gate logic and regression maths — they found
  three real bugs in the gates
- ✅ Full offline cycle with no key and no network
- ✅ Baseline persistence, so cycle 2 reports what broke since cycle 1
- ✅ Anthropic adapter (`ATO_PROVIDER=anthropic`) behind a model-agnostic seam
- ⚠️ **The offline runner does not drive a browser.** It replays fixtures written
  to match what the bundled demo target actually does. Every payload it emits is
  stamped `runner: 'simulated'` and the report carries a banner saying so.
  Install Playwright and the real runner takes over automatically.
- ⚠️ DOM harvest falls back to parsing served HTML when Playwright is absent,
  which under-reports on a client-rendered app. The selector gate warns rather
  than passing silently — unverifiable is not the same as verified.
- 🚧 Baselines are local files, so regression comparison is per-machine. Shared
  CI baselines would need a real store.

## Regression across cycles

Each cycle checkpoints its results to `.baselines/<storyDigest>.json`, and the
next cycle for that story compares against it:

```
  baseline: run-121217-mseuhqkx (simulated, 3 results)
▸ Regression comparison

  **Newly failing**
  - `tc-003` passed → failed
  **Coverage disappeared**
  - `tc-004` passed → absent — coverage shrank without anything failing
```

`disappeared` is the category most regression reporting omits and the one worth
having: a test present in the baseline and absent now turns nothing red — the
suite just gets smaller and greener, which is indistinguishable from progress.
It escalates itself into the summary's review queue.

Two refusals are built into the store, and both matter more than the storage:

- **A blocked cycle never overwrites a good baseline.** Checkpointing a run
  whose coverage was incomplete makes the *next* cycle report the missing cases
  as `disappeared` and the recovered ones as `newlyPassing` — a page of fiction
  generated from a bad checkpoint.
- **Runner types are not comparable.** Simulated and real-browser results
  measure different things, so the agent reports why it declined rather than
  producing transitions that describe the harness instead of the product.

Refusals are always reported. A baseline that quietly declined to update is
indistinguishable from one that never existed.

## Running against your own app

```bash
cp .env.example .env          # set ATO_PROVIDER=anthropic and your key
npm i -D @playwright/test && npx playwright install chromium
npx tsx src/cli.ts cycle --story your-story.md --target http://localhost:3000
```

Point it at a throwaway or staging environment. The generated specs fill forms
and click buttons; they have no idea which of those actions are destructive.

`ato cycle` exits non-zero only on a `blocked` verdict — a cycle whose results
can't be trusted. `needs-review` exits 0: the harness worked and found
something, which is a successful run of the harness, not a failure of it.

## Layout

```
src/contracts/     typed schemas for every handoff
src/validation/    the gates, and the lexer they run on
src/orchestrator/  router, parallel fan-out, repair loop, ledger, baselines
src/agents/        one folder per agent: skill/prompt + contract
src/llm/           provider-agnostic adapter (mock, anthropic)
src/runner/        DOM harvest, Playwright runner, offline runner
demo-target/       deliberately buggy toy app under test
examples/          sample user story
reports/           sample manager output
tests/             tests for the gates
```

## Why this exists

Test authoring is the bottleneck in every release cycle. This is the harness for
letting a team of agents do the first-pass work in parallel, with enough
structure around them that the output is worth reading.

The gates are the point. Agents are easy; trusting them is not.

## License

MIT — see [LICENSE](LICENSE).
