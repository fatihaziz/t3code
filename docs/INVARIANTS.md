# Workflow & TokenSaver Formal Invariants

This document records the implicit and explicit invariants of the T3 Code thread workflow state machine (`FRAME -> EXPLORE -> BUILD -> PROVE`, `BLOCKED`, `DONE`), its UI projection, and TokenSaver v1 (`ci_logs` compression + CCR retrieval accounting).

Every invariant specifies:

- **Formal statement** (state predicate or transition relation)
- **Enforcement site(s)** in production code
- **Proof method & model bounds** (verified by `packages/contracts/src/workflow.invariants.test.ts` and `apps/server/src/orchestration-v2/ThreadWorkflowInvariant.test.ts`)

---

## Summary Table

| ID     | Domain     | Invariant                                                                                                                                      | Primary Enforcement Site                                                                                                                   | Counterexamples Found          |
| ------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| INV-W1 | Ownership  | Child/subagent actors never mutate parent workflow                                                                                             | `ThreadWorkflowDecider.ts:resolveAuthoritativeOwnerRun`                                                                                    | 0                              |
| INV-W2 | Ownership  | Single active main-run authority; stale/inactive runs rejected                                                                                 | `ThreadWorkflowDecider.ts:deriveWorkflowAuthority`                                                                                         | 0                              |
| INV-W3 | Ownership  | Run handoff via `resume` preserves stage, scope, workers, evidence                                                                             | `ThreadWorkflowDecider.ts:decideThreadWorkflowState` (`resume`)                                                                            | 0                              |
| INV-R1 | Rounds     | `repairRound` is non-negative and monotonically non-decreasing; increments iff blocking review                                                 | `workflow.ts:ThreadWorkflowState`, `ThreadWorkflowDecider.ts` (`review`)                                                                   | 0                              |
| INV-R2 | Rounds     | Human-visible display round is always `>= 1` (never `Round 0`)                                                                                 | `ThreadDetailsWorkflow.logic.ts:resolveWorkflowDisplayRound`                                                                               | 1 (fixed in Track 2)           |
| INV-D1 | DONE       | `DONE` requires `FRAME`, `EXPLORE`, `PROVE` (and `BUILD` unless `planOnly`) plus passing evidence for all required checks                      | `ThreadWorkflowDecider.ts` (`complete`, `prove`)                                                                                           | 0                              |
| INV-D2 | DONE       | `planOnly` bypasses `BUILD` on completion and never routes blocking reviews into `BUILD`                                                       | `ThreadWorkflowDecider.ts` (`prove`, `complete`, `review`), `ThreadDetailsWorkflow.logic.ts`                                               | 1 (**CE-2**, fixed in Track 1) |
| INV-D3 | Summary    | `threadWorkflowSummary(state)` counts, `openCheck`, `workerCounts`, and `currentTask` match `state` exactly                                    | `packages/contracts/src/workflow.ts:threadWorkflowSummary`                                                                                 | 0                              |
| INV-B1 | BLOCKED    | `BLOCKED` preserves `interruptedStage` and rejects all stage-advancing operations until `resume`                                               | `ThreadWorkflowDecider.ts` (`block`, `frame`, `explore`, `build`, `prove`, `review`, `complete`)                                           | 1 (**CE-1**, fixed in Track 1) |
| INV-B2 | BLOCKED    | `resume` from `BLOCKED` restores `interruptedStage` verbatim and clears `blocker`                                                              | `ThreadWorkflowDecider.ts` (`resume`)                                                                                                      | 0                              |
| INV-T1 | TokenSaver | At-most-once savings credit per `(sessionId, occurrenceId, part)` across confirm replays                                                       | `TokenSaverService.ts:compressCiLogs`, `HeadroomProtocol2.ts:confirm`                                                                      | 0                              |
| INV-T2 | TokenSaver | Digest mismatch at delivery boundary credits zero savings and increments `rejectedCount`                                                       | `TokenSaverService.ts:compressCiLogs`, `HeadroomProtocol2.ts:confirm`                                                                      | 0                              |
| INV-T3 | TokenSaver | Session-scoped retrieval isolation (ownership checked before binary call) and at-most-once retrieval debit                                     | `TokenSaverService.ts:retrieveForSession`, `HeadroomProtocol2.ts:deterministicUuidV5`                                                      | 0                              |
| INV-T4 | TokenSaver | Measured-zero (`status: "available", netSavedTokens: 0`) is strictly disjoint from unavailable (`status: "unavailable", netSavedTokens: null`) | `packages/contracts/src/tokenSaver.ts`, `TokenSaverService.ts:mapHeadroomStats`, `ThreadDetailsWorkflow.logic.ts:resolveTokenSaverDisplay` | 0                              |
| INV-S1 | Snapshot   | `applyWorkflowRunsUpdate` maintains newest-first run order, deterministic question order, and removal/closure soundness                        | `packages/contracts/src/workflow.ts:applyWorkflowRunsUpdate`                                                                               | 0                              |

---

## Domain A: Main-Run Ownership & Stale/Child Run Rejection

### INV-W1 — Child/Subagent Isolation

- **Formal statement**:
  $$\forall s \in \text{State} \cup \{\bot\},\; \forall op \in \text{Op},\; \forall \text{auth},\; \forall r \in \text{RunId}:\; \text{actorRole} = \text{"child"} \implies \text{decide}(s, op, \text{auth}, r, \text{"child"}) = \text{Fail}$$
- **Enforcement**:
  - `apps/server/src/orchestration-v2/ThreadWorkflowDecider.ts` (`resolveAuthoritativeOwnerRun`, lines 71–73)
  - `apps/server/src/mcp/toolkits/workflow/threadWorkflow.ts` (`scope.thread?.subagent === true ? "child" : ...`, lines 173–178)
- **Proof method & bounds**:
  - Bounded BFS state-space exploration across all reachable workflow states (depth $\le 8$) testing all 10 operation kinds with `actorRole = "child"` (both with and without `actorRunId`).
  - Live `OrchestratorV2` E2E verification in `apps/server/src/orchestration-v2/ThreadWorkflowInvariant.test.ts`.

### INV-W2 — Single Active Main-Run Authority & Stale/Inactive Rejection

- **Formal statement**:
  Let $\text{Active} = \{\text{"preparing"}, \text{"starting"}, \text{"running"}, \text{"waiting"}\}$, and let
  $$M(\text{runs}) = \arg\max_{r \in \text{runs},\; r.\text{status} \in \text{Active}} r.\text{ordinal}$$
  (or $\bot$ if no run is active). Let $\text{Inactive}(\text{runs}) = \{r.\text{id} \mid r \in \text{runs} \land r.\text{id} \neq M(\text{runs})\}$. Then:
  1. $r \in \text{Inactive}(\text{runs}) \implies \text{decide}(s, op, \text{auth}, r, \_) = \text{Fail}$.
  2. $M(\text{runs}) \neq \bot \land r \neq M(\text{runs}) \implies \text{decide}(s, op, \text{auth}, r, \_) = \text{Fail}$.
  3. $\text{hasRuns} \land M(\text{runs}) = \bot \land (r \neq \bot \lor (\text{actorRole} = \text{"main"} \land op.\text{action} \neq \text{"set\_auto"})) \implies \text{decide} = \text{Fail}$.
- **Enforcement**:
  - `apps/server/src/orchestration-v2/ThreadWorkflowDecider.ts` (`deriveWorkflowAuthority`, lines 40–61; `resolveAuthoritativeOwnerRun`, lines 74–100).
- **Proof method & bounds**:
  - Exhaustive enumeration over run configurations with 0..3 runs spanning all statuses (`queued`, `preparing`, `starting`, `running`, `waiting`, `completed`, `failed`, `interrupted`, `cancelled`) and ordinals $1..3$.
  - Bounded BFS over `R1` active $\to$ `R1` interrupted $\to$ `R2` active handoff traces.

### INV-W3 — Authoritative Ownership Continuity on Resume

The main run owns the workflow, not every worker. For an existing worker ID,
a BUILD update that omits the role or owner preserves that field, including
an explicitly unassigned owner. Only new workers default to the main run.
An explicit owner (including null) overrides the default.

- **Formal statement**:
  When active main run $R_2$ executes `resume` on a non-`BLOCKED` workflow state $s$:
  $$s'.\text{ownerRunId} = R_2 \;\land\; (s'.\text{stage}, s'.\text{scope}, s'.\text{workers}, s'.\text{acceptanceChecks}, s'.\text{repairRound}) = (s.\text{stage}, s.\text{scope}, s.\text{workers}, s.\text{acceptanceChecks}, s.\text{repairRound})$$
- **Enforcement**:
  - `apps/server/src/orchestration-v2/ThreadWorkflowDecider.ts` (`case "resume"`, lines 518–523).
- **Proof method & bounds**:
  - Bounded BFS across all reachable non-`BLOCKED` states where `ownerRunId !== currentMainRunId`.

---

## Domain B: Repair Round Monotonicity & Human-Visible Round $\ge 1$

### INV-R1 — Repair Round Non-Negativity & Monotonicity

- **Formal statement**:
  For every valid transition $s \xrightarrow{op} s'$:
  1. $s.\text{repairRound} \in \mathbb{Z}_{\ge 0}$ (schema-enforced by `NonNegativeInt`).
  2. $s'.\text{repairRound} \ge s.\text{repairRound}$ across all operations (never decreases or resets).
  3. $s'.\text{repairRound} = s.\text{repairRound} + 1 \iff op.\text{action} = \text{"review"} \land \exists f \in op.\text{findings}: \text{isBlockingWorkflowFindingCategory}(f.\text{category})$.
  4. If $op.\text{action} = \text{"review"}$ and all findings are non-blocking (`cleanup`, `suggestion`, `style`), then $s'.\text{repairRound} = s.\text{repairRound}$, $s'.\text{stage} = s.\text{stage}$, $s'.\text{satisfiedStages} = s.\text{satisfiedStages}$, and $s'.\text{acceptanceChecks} = s.\text{acceptanceChecks}$.
- **Enforcement**:
  - `packages/contracts/src/workflow.ts` (`ThreadWorkflowState`, `isBlockingWorkflowFindingCategory`, lines 453–458, 501).
  - `apps/server/src/orchestration-v2/ThreadWorkflowDecider.ts` (`case "review"`, lines 430–478).
- **Proof method & bounds**:
  - Bounded BFS over all 10 operations including blocking (`failed_requirement`, `regression`, `design_invalidation`) and non-blocking (`cleanup`, `suggestion`, `style`) review findings up to `repairRound <= 3`.
  - Schema decoding tests rejecting negative and non-integer `repairRound` values.

### INV-R2 — Human-Visible Display Round $\ge 1$ (No Round 0)

- **Formal statement**:
  Persisted `repairRound` is 0-based ($0$ = initial pass, $k > 0$ = $k$-th repair round). For any persisted $r \in \mathbb{Z}_{\ge 0}$, the human-visible display round
  $$d(r) = \max(1, \lfloor r \rfloor + 1)$$
  satisfies:
  1. $d(r) \ge 1$ for all finite numbers $r$ (in particular $d(0) = 1$, never `Round 0`).
  2. $r_1 < r_2 \implies d(r_1) < d(r_2)$ for all $r_1, r_2 \in \mathbb{Z}_{\ge 0}$.
  3. $d(r) - 1 = r$ for all $r \in \mathbb{Z}_{\ge 0}$ (exact 1-based bijection preserving `data-workflow-repair-round={r}` parity).
- **Enforcement**:
  - `apps/web/src/components/chat/ThreadDetailsWorkflow.logic.ts` (`resolveWorkflowDisplayRound`).
  - `apps/web/src/components/chat/ThreadDetailsWorkflow.tsx` (both `ThreadDetailsWorkflow` and `ThreadWorkflowStatusBar`).
- **Proof method & bounds**:
  - Exhaustive verification over $r \in \{-10, \dots, 100\}$ plus fractional and non-finite inputs (`NaN`, `±Infinity`), verifying `d(r) >= 1` and `label !== "Round 0"`.

---

## Domain C: DONE Completeness, Plan-Only Bypass & Summary Consistency

### INV-D1 — DONE Completeness & Evidence Soundness

Within one outcome and scope, replaying FRAME does not rewind the current
phase. EXPLORE, BUILD and PROVE cannot move backwards. BLOCKED suspends
the phase; resume restores it. A blocking review can reopen BUILD or
EXPLORE and clears evidence only for the affected checks. A new outcome
or scope starts at FRAME without inheriting stage coverage or check evidence,
even when every check ID and description matches. An accepted plan supplied
with the new frame can still cover stages.

`ThreadWorkflowInvariant.test.ts` generates handoffs with three initial
worker ownership forms, two repair routes and both frame identity changes.
Each trace drives the production decider through partial and complete proof.

- **Formal statement**:
  For every reachable state $s$ with $s.\text{stage} = \text{"DONE"}$:
  1. $\{\text{"FRAME"}, \text{"EXPLORE"}, \text{"PROVE"}\} \subseteq s.\text{satisfiedStages}$.
  2. $\neg s.\text{planOnly} \implies \text{"BUILD"} \in s.\text{satisfiedStages}$.
  3. $|s.\text{acceptanceChecks}| \ge 1$.
  4. $\forall c \in s.\text{acceptanceChecks}:\; c.\text{required} \implies (c.\text{status} = \text{"passed"} \land c.\text{evidence} \neq \text{null} \land \text{trim}(c.\text{evidence}) \neq \text{""})$.
  5. $s.\text{interruptedStage} = \text{null} \land s.\text{blocker} = \text{null}$.
- **Enforcement**:
  - `apps/server/src/orchestration-v2/ThreadWorkflowDecider.ts` (`case "complete"`, lines 526–568; `case "prove"`, lines 356–400).
- **Proof method & bounds**:
  - Bounded BFS attempting `complete` from every reachable state (including partial evidence, failed required checks, optional failed checks, post-review invalidated checks, and `accept_plan` shortcuts).
  - Note: evidence is only invalidated on blocking review for checks listed in `finding.affectedCheckIds`; unaffected checks retain their prior evidence.

### INV-D2 — Plan-Only BUILD Bypass

- **Formal statement**:
  When $s.\text{planOnly} = \text{true}$:
  1. `prove` and `complete` are reachable without `"BUILD"` ever entering $s.\text{satisfiedStages}$.
  2. No transition (including blocking `review` with `failed_requirement` or `regression`) enters `stage = "BUILD"`; blocking reviews route to `"EXPLORE"`.
  3. In UI progress rail projection (`resolveStageProgressSteps`), `BUILD` renders as `"skipped"`, and every non-`DONE`, non-`BLOCKED` state has exactly one step with visual `"current"`.
- **Enforcement**:
  - `apps/server/src/orchestration-v2/ThreadWorkflowDecider.ts` (`case "prove"`, line 366; `case "complete"`, line 540; `case "review"`, lines 449–455).
  - `apps/web/src/components/chat/ThreadDetailsWorkflow.logic.ts` (`resolveStageProgressSteps`, lines 81–96).
- **Counterexample found (CE-2)**:
  - Trace: `frame(planOnly: true) -> explore -> prove -> review(category: "failed_requirement")`.
  - Pre-fix `ThreadWorkflowDecider.ts:452` unconditionally selected `targetStage = hasDesignInvalidation ? "EXPLORE" : "BUILD"`, ignoring `state.planOnly`. This placed a `planOnly` workflow into `stage: "BUILD"`, causing `resolveStageProgressSteps` to mark `BUILD` as `"skipped"` and render zero `"current"` steps.
  - Fixed by `@perf-architect` in `ThreadWorkflowDecider.ts` (`targetStage = hasDesignInvalidation || state.planOnly ? "EXPLORE" : "BUILD"` and invalidates `EXPLORE | BUILD | PROVE`). Verified green.

### INV-D3 — Summary Consistency

- **Formal statement**:
  For every valid `ThreadWorkflowState` $s$ and `sum = threadWorkflowSummary(s)`:
  1. `sum.passedCheckCount + sum.openCheckCount === sum.totalCheckCount === s.acceptanceChecks.length`.
  2. `sum.openCheck === null` $\iff$ `sum.openCheckCount === 0`; otherwise `sum.openCheck` is the first element of `s.acceptanceChecks` with `status !== "passed"`.
  3. `sum.workerCounts.active + sum.workerCounts.completed + sum.workerCounts.blocked + cancelledCount === sum.workerCounts.total === s.workers.length`.
  4. `sum.currentTask === (s.deliverable ?? s.outcome)`.
  5. `sum.stage === s.stage`, `sum.interruptedStage === s.interruptedStage`, `sum.repairRound === s.repairRound`, `sum.planOnly === s.planOnly`, `sum.ownerRunId === s.ownerRunId`, `sum.blocker === s.blocker`.
  6. `threadWorkflowSummary(null) === undefined` and `threadWorkflowSummary(undefined) === undefined`.
- **Enforcement**:
  - `packages/contracts/src/workflow.ts` (`threadWorkflowSummary`, `threadWorkflowWorkerCounts`, lines 643–695).
- **Proof method & bounds**:
  - Verified on every reachable state in the BFS state space plus exhaustive check-status tuples ($3^4 = 81$ combinations) and worker-status tuples ($4^3 = 64$ combinations).

---

## Domain D: BLOCKED Stage Preservation & Resumption

### INV-B1 — BLOCKED Entry & Preservation

- **Formal statement**:
  1. `block` from core stage $c \in \{\text{FRAME, EXPLORE, BUILD, PROVE}\}$ yields $s'.\text{stage} = \text{"BLOCKED"}$, $s'.\text{interruptedStage} = c$, and $s'.\text{blocker} \neq \text{null}$.
  2. `block` while already `BLOCKED` preserves $s.\text{interruptedStage}$ while updating `blocker`.
  3. `block` from `state = null` or `stage = "DONE"` MUST fail.
  4. While $s.\text{stage} = \text{"BLOCKED"}$, every stage-advancing operation (`frame`, `explore`, `build`, `prove`, `review`, `complete`) MUST fail without clearing `interruptedStage` or `blocker`.
- **Enforcement**:
  - `apps/server/src/orchestration-v2/ThreadWorkflowDecider.ts` (`case "block"`, lines 481–502; `BLOCKED` guards in `frame`, `explore`, `build`, `prove`, `review`, `complete`).
- **Counterexample found (CE-1)**:
  - Trace: `frame -> explore -> block(reason, resumeCondition) -> frame(...)`.
  - Pre-fix `ThreadWorkflowDecider.ts:232-288` lacked `if (state?.stage === "BLOCKED")` in `case "frame"`, silently clearing `interruptedStage` and `blocker` without `resume` while keeping prior `satisfiedStages`.
  - Fixed by `@perf-architect` in `ThreadWorkflowDecider.ts` (`if (state !== null && state.stage === "BLOCKED") return Result.fail("Workflow is BLOCKED; resume before re-framing.");`). Verified green.

### INV-B2 — Exact Resumption

- **Formal statement**:
  For every reachable `BLOCKED` state $s$ with $s.\text{interruptedStage} = c$:
  $$s \xrightarrow{\text{resume}} s' \implies s'.\text{stage} = c \;\land\; s'.\text{interruptedStage} = \text{null} \;\land\; s'.\text{blocker} = \text{null}$$
  with `satisfiedStages`, `acceptanceChecks`, `workers`, `findings`, `repairRound`, and `planOnly` preserved identically.
- **Enforcement**:
  - `apps/server/src/orchestration-v2/ThreadWorkflowDecider.ts` (`case "resume"`, lines 504–517).
- **Proof method & bounds**:
  - Bounded BFS verifying `block -> resume` round-trip preservation from every reachable core stage (`FRAME`, `EXPLORE`, `BUILD`, `PROVE`).

---

## Domain E: TokenSaver Accounting & Isolation

### INV-T1 — At-Most-Once Savings Credit

- **Formal statement**:
  For any compression occurrence $(sessionId, occurrenceId, part)$ with original tokens $O$ and compressed tokens $C$ ($0 \le C \le O$), replaying `confirm` with the valid digest $k \ge 1$ times yields:
  $$\Delta\text{confirmedCount} = 1,\quad \Delta\text{grossSavedTokens} = O - C$$
  (replays $2..k$ are no-ops on accounting).
- **Enforcement**:
  - `apps/server/src/tokenSaver/TokenSaverService.ts` (`compressCiLogs`, `confirmDelivery`, lines 184–330).
  - `apps/server/src/tokenSaver/HeadroomProtocol2.ts` (`confirm`, lines 446–474; `omp-headroom` protocol-2 journal deduplication).
- **Proof method & bounds**:
  - All 16 ordered pairs of matching confirmation, mismatched confirmation, owner retrieval and foreign retrieval after compression, using the real service and journal.
  - Live `omp-headroom` integration test in `apps/server/src/tokenSaver/TokenSaver.test.ts`.

### INV-T2 — Digest Mismatch Zero Credit

- **Formal statement**:
  If `confirm` submits a `replacementDigest` $\neq \text{sha256}(\text{candidate.text})$ for $(sessionId, occurrenceId, part)$:
  $$\Delta\text{confirmedCount} = 0,\quad \Delta\text{grossSavedTokens} = 0,\quad \Delta\text{rejectedCount} = 1$$
  and subsequent retries for the same settled occurrence cannot retroactively credit savings.
- **Enforcement**:
  - `apps/server/src/tokenSaver/TokenSaverService.ts` (computes `sha256Hex(finalLog)` at the final delivered `checks` array boundary, lines 270–275).
  - `apps/server/src/tokenSaver/HeadroomProtocol2.ts` (`confirm` with `ignoreForeign: false`).
- **Proof method & bounds**:
  - Bounded model exploration over clean vs mutated delivered payloads + subsequent replay attempts.
  - Live `omp-headroom` digest-mismatch test in `apps/server/src/tokenSaver/TokenSaver.test.ts`.

### INV-T3 — Session-Scoped Retrieval Isolation & At-Most-Once Retrieval Debit

Compression must persist ownership before publishing or confirming a CCR
replacement. A failed write leaves that part unchanged without suppressing
other recoverable parts. Retrieval releases text only after the helper
acknowledges the debit. A failed acknowledgement returns a typed error;
retry uses the same debit identity. This avoids successful, uncharged
delivery and does not assume a failed acknowledgement means no write.

- **Formal statement**:
  1. `retrieveForSession(sessionId, hash)` validates `isValidCcrHash(hash)` (`^[0-9a-f]{24}$`) and verifies `(normalizeHeadroomSessionId(sessionId), hash) ∈ token_saver_hash_owners` **before** calling `client.retrieve(hash)`. Any session $S_B$ without an ownership row for `hash` fails with `code = "access_denied"` and zero binary calls.
  2. Repeated successful retrievals of `(sessionId, hash)` derive deterministic `occurrenceId = deterministicUuidV5("${normalizedSession}:${hash}")` and `callId = "retrieve:${hash}"`, so `retrievedTokens` is debited at most once per `(sessionId, hash)`.
  3. Boundary note: `normalizeHeadroomSessionId` checks `cleaned.length <= 128` (UTF-16 code units); ASCII thread IDs satisfy `bytes === length`, whereas multi-byte UTF-8 IDs of 43–128 characters could exceed 128 UTF-8 bytes.
- **Enforcement**:
  - `apps/server/src/tokenSaver/TokenSaverService.ts` (`token_saver_hash_owners` SQLite table with `PRIMARY KEY (session_id, hash)`, `retrieveForSession`, lines 146–182, 332–432).
  - `apps/server/src/mcp/toolkits/tokenSaver/handlers.ts` (`tokenSaverSessionIdOf`, lines 9–11).
  - `apps/server/src/tokenSaver/HeadroomProtocol2.ts` (`isValidCcrHash`, `deterministicUuidV5`, `normalizeHeadroomSessionId`).
- **Proof method & bounds**:
  - Bounded multi-session (`session-A`, `session-B`) state-space exploration verifying zero cross-session disclosure and idempotent retrieval debit.
  - Live SQLite + MCP integration test in `apps/server/src/tokenSaver/TokenSaver.test.ts`.
  - A SQLite trigger rejects all or selected ownership inserts, then a one-shot helper failure interrupts retrieval accounting. The retry and replay must produce exactly one debit and a negative net equal to minus the compressed token count.

### INV-T4 — Measured-Zero vs Unavailable Separation

- **Formal statement**:
  For every `TokenSaverAccountingSummary` $a$:
  1. $a.\text{status} = \text{"unavailable"} \implies a.\text{netSavedTokens} = \text{null} \land a.\text{complete} = \text{false}$.
  2. $a.\text{status} = \text{"available"} \implies a.\text{netSavedTokens} \in \mathbb{Z} \land a.\text{netSavedTokens} = a.\text{grossSavedTokens} - a.\text{retrievedTokens} \land a.\text{unavailableReason} = \text{null}$.
  3. `unavailableTokenSaverAccounting(reason)` and `zeroTokenSaverAccounting()` are strictly disjoint across `(status, netSavedTokens, complete)`, and UI `resolveTokenSaverDisplay` maps them to disjoint kinds (`"unavailable"` vs `"zero"`).
- **Enforcement**:
  - `packages/contracts/src/tokenSaver.ts` (`TokenSaverAccountingSummary`, `unavailableTokenSaverAccounting`, `zeroTokenSaverAccounting`, lines 8–98).
  - `apps/server/src/tokenSaver/TokenSaverService.ts` (`mapHeadroomStats`, `getThreadStats`, lines 109–133, 434–452).
  - `apps/web/src/components/chat/ThreadDetailsWorkflow.logic.ts` (`resolveTokenSaverDisplay`, lines 138–181).
- **Proof method & bounds**:
  - Exhaustive schema + factory + UI-projection classification tests across all accounting states (`unavailable`, `available+zero`, `available+positive`, `available+negative`, `null+pending`, `null+error`, `null+idle`).

---

## Domain F: Workflow Runs Snapshot Merge Invariants

### INV-S1 — Snapshot Delta Merge Order & Soundness

- **Formal statement**:
  For any `WorkflowRunsSnapshot` $S$ and `WorkflowRunsChange` $\Delta$:
  1. `runs` in `applyWorkflowRunsUpdate(S, Δ)` are sorted descending by `startedAt` (newest first) with unique `runId`s.
  2. For any `runId ∈ Δ.removed` not simultaneously re-inserted in `Δ.runs`, `runId` is absent from the resulting `runs` (and similarly for `Δ.closed` questions).
  3. `questions` are sorted ascending by `(askedAt, runId, name)` with unique `(runId, name)` keys.
  4. Applying a full `WorkflowRunsSnapshot` replaces the previous snapshot verbatim.
- **Enforcement**:
  - `packages/contracts/src/workflow.ts` (`applyWorkflowRunsUpdate`, `merged`, `workflowQuestionKey`, lines 249–303).
- **Proof method & bounds**:
  - Exhaustive delta-sequence exploration over up to 4 runs and 4 questions with inserts, updates, removals, and closures.

## Subscription token efficiency

1. **One source.** Match the environment, source, account epoch, driver and meter. Select one series per account and pool. A second meter cannot fill a gap in the first.
2. **Adjacent periods.** Each end equals the next start. The two hourly views roll back from the read time. Daily uses local midnight, including daylight saving transitions. Weekly uses the reported weekly reset when available.
3. **Observed spend.** Count changes only between readings inside the same period and reset cycle. A correction from 50 to 45 followed by 50 and 52 contributes two points. Never prorate a pair across a boundary.
4. **Token conservation.** Count each attributable record once within the union of observed half-open intervals. A boundary token belongs to the later interval. Records in reset gaps belong to neither.
5. **Attribution.** An unresolved owner, conflicting account, unknown meter scope or missing token evidence cannot produce an estimate.
6. **Early comparison.** Divide total observed tokens by total observed percentage points, including fractional readings. Compare the current rate only to the immediately preceding rate. Missing evidence cannot imply zero. Partial observations can still be compared.

The generated cases in `quotaComparison.property.test.ts` exercise SQLite history, attribution and wire round trips. `UsageLimitsRpcWiring.browser.test.tsx` checks period selection, the signed change, missing baselines and the original provider balance.
