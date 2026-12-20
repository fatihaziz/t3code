# Workflow & TokenSaver Formal Invariants

This document records the implicit and explicit invariants of the T3 Code thread workflow state machine (`FRAME -> EXPLORE -> BUILD -> PROVE`, `BLOCKED`, `DONE`), its UI projection, and TokenSaver v1 (`ci_logs` compression + CCR retrieval accounting).

Every invariant specifies:

- **Formal statement** (state predicate or transition relation)
- **Enforcement site(s)** in production code
- **Proof method & model bounds** (verified by `packages/contracts/src/workflow.invariants.test.ts` and `apps/server/src/orchestration-v2/ThreadWorkflowInvariant.test.ts`)

---

## Summary Table

| ID      | Domain             | Invariant                                                                                                                                                                                                                     | Primary Enforcement Site                                                                                                                                                           | Counterexamples Found          |
| ------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| INV-W1  | Ownership          | Child/subagent actors never mutate parent workflow                                                                                                                                                                            | `ThreadWorkflowDecider.ts:resolveAuthoritativeOwnerRun`                                                                                                                            | 0                              |
| INV-W2  | Ownership          | Single active main-run authority; stale/inactive runs rejected                                                                                                                                                                | `ThreadWorkflowDecider.ts:deriveWorkflowAuthority`                                                                                                                                 | 0                              |
| INV-W3  | Ownership          | Run handoff via `resume` preserves stage, scope, workers, evidence                                                                                                                                                            | `ThreadWorkflowDecider.ts:decideThreadWorkflowState` (`resume`)                                                                                                                    | 0                              |
| INV-R1  | Rounds             | `repairRound` is non-negative and monotonically non-decreasing; increments iff blocking review                                                                                                                                | `workflow.ts:ThreadWorkflowState`, `ThreadWorkflowDecider.ts` (`review`)                                                                                                           | 0                              |
| INV-R2  | Rounds             | Human-visible display round is always `>= 1` (never `Round 0`)                                                                                                                                                                | `ThreadDetailsWorkflow.logic.ts:resolveWorkflowDisplayRound`                                                                                                                       | 1 (fixed in Track 2)           |
| INV-D1  | DONE               | `DONE` requires `FRAME`, `EXPLORE`, `PROVE` (and `BUILD` unless `planOnly`) plus passing evidence for all required checks                                                                                                     | `ThreadWorkflowDecider.ts` (`complete`, `prove`)                                                                                                                                   | 0                              |
| INV-D2  | DONE               | `planOnly` bypasses `BUILD` on completion and never routes blocking reviews into `BUILD`                                                                                                                                      | `ThreadWorkflowDecider.ts` (`prove`, `complete`, `review`), `ThreadDetailsWorkflow.logic.ts`                                                                                       | 1 (**CE-2**, fixed in Track 1) |
| INV-D3  | Summary            | `threadWorkflowSummary(state)` counts, `openCheck`, `workerCounts`, and `currentTask` match `state` exactly                                                                                                                   | `packages/contracts/src/workflow.ts:threadWorkflowSummary`                                                                                                                         | 0                              |
| INV-B1  | BLOCKED            | `BLOCKED` preserves `interruptedStage` and rejects all stage-advancing operations until `resume`                                                                                                                              | `ThreadWorkflowDecider.ts` (`block`, `frame`, `explore`, `build`, `prove`, `review`, `complete`)                                                                                   | 1 (**CE-1**, fixed in Track 1) |
| INV-B2  | BLOCKED            | `resume` from `BLOCKED` restores `interruptedStage` verbatim and clears `blocker`                                                                                                                                             | `ThreadWorkflowDecider.ts` (`resume`)                                                                                                                                              | 0                              |
| INV-T1  | TokenSaver         | At-most-once savings credit per `(sessionId, occurrenceId, part)` across confirm replays                                                                                                                                      | `TokenSaverService.ts:compressCiLogs`, `HeadroomProtocol2.ts:confirm`                                                                                                              | 0                              |
| INV-T2  | TokenSaver         | Digest mismatch at delivery boundary credits zero savings and increments `rejectedCount`                                                                                                                                      | `TokenSaverService.ts:compressCiLogs`, `HeadroomProtocol2.ts:confirm`                                                                                                              | 0                              |
| INV-T3  | TokenSaver         | Session-scoped retrieval isolation (ownership checked before binary call) and at-most-once retrieval debit                                                                                                                    | `TokenSaverService.ts:retrieveForSession`, `HeadroomProtocol2.ts:deterministicUuidV5`                                                                                              | 0                              |
| INV-T4  | TokenSaver         | Measured-zero (`status: "available", netSavedTokens: 0`) is strictly disjoint from unavailable (`status: "unavailable", netSavedTokens: null`)                                                                                | `packages/contracts/src/tokenSaver.ts`, `TokenSaverService.ts:mapHeadroomStats`, `ThreadDetailsWorkflow.logic.ts:resolveTokenSaverDisplay`                                         | 0                              |
| INV-S1  | Snapshot           | `applyWorkflowRunsUpdate` maintains newest-first run order, deterministic question order, and removal/closure soundness                                                                                                       | `packages/contracts/src/workflow.ts:applyWorkflowRunsUpdate`                                                                                                                       | 0                              |
| INV-N1  | VCS Broadcast      | Two-worktree and two-subscriber isolation, shared watcher/poller survival across cancellation, branch-remote coherence, and cache-to-subscriber broadcast coherence                                                           | `VcsStatusBroadcaster.ts` (`streamStatus`, `getStatus`, `updateCachedRemoteStatus`, `retainRemotePoller`, `retainHeadWatcher`)                                                     | 1 (**CE-V1**)                  |
| INV-N2  | Git Reads          | Linked worktrees read independent `HEAD` branches; ref moves invalidate shared `listRefs` snapshots; concurrent waiters survive single cancellation or failure without stale state                                            | `GitVcsDriverCore.ts` (`readCurrentBranch`, `readRefSnapshot`, `invalidateListRefsSnapshots`, `fetchRemoteForStatus`)                                                              | 0                              |
| INV-N3  | Workspace          | Two-root path isolation, traversal/`.git`/cycle rejection, tracked-file ignore exemption, streaming query-before-200-cap filtering, and non-throwing fallback on Git process failure                                          | `WorkspaceEntries.ts` (`list`, `listIgnoredFiles`, `refresh`), `WorkspacePaths.ts` (`resolveRelativePathWithinRoot`)                                                               | 0                              |
| INV-N4  | Usage Auth/Persist | Provider `usageAccess` revocation purges caches/SQLite and fails closed even mid-scan; retention trims expired imports coherently; `readThreadSpend` ignores unrelated malformed imports while global reads still report them | `UsageService.ts` (`queryTokenAttribution`, `purgeRevokedUsage`), `usageImports.ts` (`readUsageImports`, `purgeUsageImports`), `quotaEfficiencyAttribution.ts` (`readThreadSpend`) | 2 (**CE-U1**, **CE-U2**)       |
| INV-N5  | Checkpoints        | Two-worktree checkpoint capture/restore isolates working trees, rejects missing refs cleanly, and keeps private checkpoint refs out of `readRefSnapshot`                                                                      | `CheckpointStore.ts` (`captureCheckpoint`, `restoreCheckpoint`), `GitVcsDriverCore.ts` (`readBranchPickerRefs`)                                                                    | 0                              |
| INV-KR1 | Radio Allowlist    | Only the 6 hardcoded track filenames touch the filesystem; unknown/prototype keys return `404` with zero FS calls and zero host-path leaks                                                                                    | `apps/server/src/kyotoRainRadio.ts`                                                                                                                                                | Pending verification           |
| INV-KR2 | Radio Containment  | Encoded traversal, separators, null bytes, and leaf symlinks are rejected via canonical root + `openMediaFile` (`O_NOFOLLOW`/inode pinning); zero audio copied into fork                                                      | `apps/server/src/kyotoRainRadio.ts`, `AssetAccess.ts:canonicalPath`, `MediaFile.ts:openMediaFile`                                                                                  | Pending verification           |
| INV-KR3 | Radio Range        | `200`/`206`/`416`/`HEAD`/EOF Range semantics stay exact (bounded, open-ended, suffix, clamped end, 0-byte guard, `If-Range` -> `200`, chunk reassembly SHA-256)                                                               | `apps/server/src/http.ts:assetFileResponse`, `apps/server/src/kyotoRainRadio.ts`                                                                                                   | Pending verification           |
| INV-KR4 | Radio Headers      | Missing/partial dir degrades cleanly (`available: false` / `404`, no crash); every audio response carries `audio/*`, `nosniff`, `Cache-Control`, `Accept-Ranges: bytes`                                                       | `apps/server/src/kyotoRainRadio.ts`                                                                                                                                                | Pending verification           |
| INV-KR5 | Radio State        | Next/prev wraparound, shuffle avoids immediate repeat when `N > 1`, loop modes (`all`/`one`/`off`), mute preserves underlying music/rain sliders, seek clamped                                                                | `apps/web/src/components/chat/KyotoRainRadio.logic.ts`                                                                                                                             | Pending verification           |
| INV-KR6 | Radio Resilience   | Playback errors surface recoverable retry without infinite loops; unmount pauses & clears both `<audio>` elements; corrupt/throwing `localStorage` falls back safely                                                          | `apps/web/src/components/chat/KyotoRainRadio.tsx`, `KyotoRainRadio.logic.ts`                                                                                                       | Pending verification           |
| INV-WF1 | Compact Bar Hooks  | All existing `data-*` hooks remain intact across collapsed + expanded states; `INV-R2` (`Round >= 1`), `INV-D2` (`planOnly`), and `INV-T4` (`measured-zero` vs `unavailable`) preserved                                       | `apps/web/src/components/chat/ThreadDetailsWorkflow.tsx`                                                                                                                           | Pending verification           |
| INV-WF2 | Compact Bar Fit    | Collapsed bar renders on one `flex-nowrap` hairline row (`<= 36px` tall, `scrollWidth <= clientWidth`) at both `390px` and `920px` with radio dock + worst-case payloads                                                      | `apps/web/src/components/chat/ThreadDetailsWorkflow.tsx`, `KyotoRainRadio.tsx`                                                                                                     | Pending verification           |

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

---

## Domain G: Multi-Worktree, Workspace, Usage & Fallback Bounded Invariants

Every proof in this section is **bounded** and exercises the real production Effect services in `apps/server/src/native/invariant_proofs.test.ts` (no synthetic state-machine models).

### INV-N1 — Two-Worktree & Two-Subscriber VCS Broadcast Isolation and Coherence

- **Formal statement**:
  For two distinct normalized worktree roots $W_1 \neq W_2$, two subscribers $S_1, S_2$, and one fault event $f \in \{\text{cancel}(S_1), \text{refreshStatus}(W_1), \text{remoteError}(W_1), \text{getStatus}(W_1)\}$:
  1. **Cross-root isolation**: Every `VcsStatusStreamEvent` delivered to a subscriber on $W_k$ satisfies `event.cwd === W_k`; refreshing, cancelling, or failing reads on $W_1$ never emits to or mutates cached state for $W_2$.
  2. **Subscriber cancellation survival**: When $S_1$ and $S_2$ both subscribe to $W_1$, interrupting $S_1$ decrements `detailedSubscribers`, `headWatchersRef`, and `pollersRef` reference counts without interrupting the surviving watcher/poller for $S_2$; interrupting both releases the watcher and poller.
  3. **Branch/remote coherence**: Applying any delivered stream event sequence via `applyGitStatusStreamEvent` never pairs one branch's `local` status with a different branch's `remote` status, and a `remoteStatus` failure after a local change still delivers `localUpdated` and propagates the failure to the caller without corrupting cached remote state.
  4. **Cache-to-subscriber broadcast coherence**: Whenever `cacheRef[W_1].remote` transitions from `null` to a non-null `R` while an active subscriber $S_1$ holds `remote: null`, $S_1$ must observe `R` once a read or refresh completes (it must never remain permanently pinned at `remote: null` while `getStatus(W_1)` and later subscriber $S_2$ observe `R`).
- **Enforcement**:
  - `apps/server/src/vcs/VcsStatusBroadcaster.ts` (`getStatus` lines 657–678, `updateCachedRemoteStatus` lines 573–589, `retainRemotePoller`/`releaseRemotePoller` lines 1106–1189, `retainHeadWatcher`/`releaseHeadWatcher` lines 1477–1536, `streamStatus` lines 1538–1615).
- **Proof method & bounds (bounded)**:
  - Bounded enumeration over 2 worktrees ($W_1, W_2$) $\times$ 2 subscribers ($S_1, S_2$) $\times$ all 6 ordered pairs of `(cancel, invalidate/refresh, remote failure)` plus the `streamStatus -> getStatus -> refreshStatus` interleaving against real `VcsStatusBroadcaster.make`.
- **Counterexample (CE-V1)**:
  - Minimal trace on worktree $W_1$:
    1. $S_1$ opens `streamStatus({ cwd: W_1, includeRemote: false })` (or `includeRemote: true` before its poller acquires `remoteWriteLock(W_1)`), receiving `{ _tag: "snapshot", local: L_1, remote: null }`.
    2. A concurrent caller runs `getStatus({ cwd: W_1 })`. `VcsStatusBroadcaster.ts:673` executes `updateCachedRemoteStatus(cwd, remote)` **without `{ publish: true }`**, writing `R_1` (`fingerprint(R_1)`) into `cacheRef` silently.
    3. Subsequent `refreshStatus(W_1)` or $S_1$'s remote poller reads the same `R_1` and calls `updateCachedRemoteStatus(cwd, R_1, { publish: true })`. Line 580 evaluates `previous.remote?.fingerprint !== next?.fingerprint` as `false` and skips `publishChange`.
  - Impact: $S_1$ stays permanently at `remote: null` while `getStatus(W_1)` and a second subscriber $S_2$ observe `R_1`.
  - Minimal repair: pass `{ publish: true }` at `apps/server/src/vcs/VcsStatusBroadcaster.ts:673`.

### INV-N2 — Multi-Worktree Git Read Isolation & Ref Snapshot Invalidation

- **Formal statement**:
  For two linked Git worktrees $W_1, W_2$ sharing one `gitCommonDir`:
  1. `readCurrentBranch` returns each worktree's checked-out branch independently and `null` for a detached HEAD.
  2. Creating a visible branch in $W_1$ changes `readRefSnapshot(W_1)` and invalidates the shared `listRefs` snapshot so the next `listRefs({ cwd: W_2 })` sees the new ref.
  3. Interrupting one of two forked `listRefs` requests does not prevent the other worktree from listing refs. A missing directory does not break a later branch read.
- **Enforcement**:
  - `apps/server/src/vcs/GitVcsDriverCore.ts` (`readCurrentBranch` line 10460, `readBranchPickerRefs` lines 2926–2956, `readRefSnapshot` lines 2959–2989, `invalidateListRefsSnapshots` lines 8524–8533, `listRefs` lines 8534–8587).
- **Proof method & bounds (bounded)**:
  - The Git CLI fixture uses two linked worktrees, a detached HEAD, a newly visible branch, cancellation and a missing directory. It does not establish that the interrupted request had entered a shared read. No native addon is involved.

### INV-N3 — Two-Root Workspace Path Isolation, Ignore Semantics & Process-Failure Fallback

- **Formal statement**:
  For two distinct Git repository roots $R_1 \neq R_2$:
  1. **Path isolation**: `WorkspaceEntries.list` rejects `..` parent traversal and `.git` paths with `WorkspaceEntriesReadDirectoryError`, filters symlink ancestor cycles, and never leaks entries or refresh invalidations between $R_1$ and $R_2$.
  2. **Ignore classification**: Tracked files matching `.gitignore` and negated `!` patterns are never marked `ignored: true`; untracked ignored entries keep `ignored: true` and non-ignored entries omit `ignored`, preserving `truncated: false`.
  3. **Filter-before-cap ordering**: `listIgnoredFiles` applies case-insensitive query filtering and directory exclusion before sorting and applying the 200-entry limit; with 201 ignored files, a query matching only entry #201 returns `[entry201]` with `truncated: false`, while an empty query returns the lexicographically first 200 entries with `truncated: true`.
  4. **Process-failure fallback**: When `VcsProcess.run` fails or exits non-zero for `check-ignore` or `ls-files`, `list` returns all filesystem entries unlabelled (never failing the directory listing) and `listIgnoredFiles` returns `{ files: [], truncated: false }`.
- **Enforcement**:
  - `apps/server/src/workspace/WorkspaceEntries.ts` (`list` lines 435–721, `listIgnoredFiles` lines 723–796, `refresh` lines 207–249).
  - `apps/server/src/workspace/WorkspacePaths.ts` (`resolveRelativePathWithinRoot`).
- **Proof method & bounds (bounded)**:
  - Bounded enumeration over 2 temporary Git roots ($R_1, R_2$), traversal/cycle/`.git` probes, tracked+negated+201-file ignore fixtures, concurrent cancellation on $R_1$ alongside surviving read on $R_2$, and fault-injected `VcsProcess` failures.

### INV-N4 — Usage Attribution Auth Revocation, Persistence Retention & Malformed-Import Isolation

- **Formal statement**:
  For two provider instances $P_1, P_2$ backed by real transcript files and SQLite (`usage_imports`, `usage_quota_snapshots`):
  1. **Revocation**: A scan interrupted by a permission change must not return the revoked instance's records. A fresh read still attributes the peer's native transcript. Imported rows are purged by provider, not by individual instance.
  2. **Retention & cache coherence**: For finite `cutoff > 0` with `oldestTimestampMs < cutoff` and `until > oldestTimestampMs`, `readUsageImports` deletes rows with `timestamp_ms < cutoff` from SQLite; `purgeUsageImports` invalidates `importReadCache` so subsequent reads with `maxStaleMs > 0` observe zero purged rows.
  3. **Thread Spend import isolation vs global strictness**: `readThreadSpend` produces identical period shares and `partial` flags whether `usage_imports` is empty or contains unrelated/malformed rows, whereas global `readUsageImports` / full `queryTokenAttribution` still fails with `UsageReadError("scanFailed")` on malformed JSON payloads.
- **Enforcement**:
  - `apps/server/src/usage/UsageService.ts` (`scanTranscriptDir`, `purgeRevokedUsage`, `queryTokenAttribution`).
  - `apps/server/src/usage/usageImports.ts` (`trimExpiredUsageImports`, `readUsageImports`, `purgeUsageImports`).
  - `apps/server/src/usage/quotaEfficiencyAttribution.ts` (`readThreadSpend`).
- **Proof method & bounds (bounded)**:
  - The fixture explicitly purges provider imports and checks cache invalidation before denying one of two instances. A separate case suspends the rates request during revocation. `UsageService.test.ts` also pauses a transcript scan, revokes access and checks the persisted cache after a peer writes new usage.
- **Pre-fix counterexamples (CE-U1, CE-U2)**:
  - **CE-U1 (mid-scan revocation leak)**:
    1. `queryTokenAttribution` starts with $P_1$ `usageAccess: "allowed"`, passes `readSettings` (`UsageService.ts:2858`), and suspends inside `Effect.all([ensureRates(false), collectDirs(...)])`.
    2. `serverSettings.updateSettings` revokes $P_1$ (`usageAccess: "denied"`), triggering `syncSettingsRevocation`.
    3. `ensureRates` resolves; `queryTokenAttribution` never re-checks current provider permissions before `schedulePersist` (`UsageService.ts:3074`) or returning `records` (`UsageService.ts:3094`), returning revoked $P_1$ records.
  - **CE-U2 (malformed unrelated import breaks Thread Spend)**:
    1. Thread $T_1$ has valid native Codex transcripts and quota snapshots; `usage_imports` has one corrupt row `(source='omp', upstream='claude', record='{malformed')` in the window.
    2. `readThreadSpend` calls `queryTokenAttribution`, which unconditionally invokes `readUsageImports` (`UsageService.ts:2998`).
    3. `usageImports.ts:253` throws on `JSON.parse(row.record)` and fails `readThreadSpend` with `UsageReadError("scanFailed")`, even though `readThreadSpend` ignores all imported rows (`instanceIds: []`).
- **Boundary note (BN-U3)**:
  - `usageImports.ts:229–242` checks `first[0].timestamp_ms >= until` before `first[0].timestamp_ms < cutoff`; expired rows with `until <= timestamp_ms < cutoff` are not trimmed until a query with `until > timestamp_ms` runs.

### INV-N5 — Two-Worktree Checkpoint Persistence Isolation & Private-Ref Filtering

- **Formal statement**:
  For two linked worktrees $W_1, W_2$ sharing one `gitCommonDir`:
  1. Capturing checkpoint ref $C_1$ on $W_1$, modifying files in both $W_1$ and $W_2$, and restoring $C_1$ on $W_1$ restores $W_1$'s exact captured file contents while leaving $W_2$'s working tree and HEAD unchanged.
  2. Restoring a nonexistent checkpoint ref returns `false` and leaves $W_1$'s working tree untouched.
  3. Capturing a private checkpoint ref (`refs/t3/orchestration-v2/checkpoints/...`, `CHECKPOINT_REFS_PREFIX`) on $W_1$ does not change `readRefSnapshot(W_1)` or `readRefSnapshot(W_2)`.
- **Enforcement**:
  - `apps/server/src/checkpointing/CheckpointStore.ts` (`captureCheckpoint`, `restoreCheckpoint`, `hasCheckpointRef`).
  - `apps/server/src/vcs/GitVcsDriverCore.ts` (`filterPrivateCheckpointRefs`, `readBranchPickerRefs` line 2938).
- **Proof method & bounds (bounded)**:
  - Bounded 2-worktree live Git fixture executing capture, concurrent edit, restore, missing-ref failure, and `readRefSnapshot` comparison through `CheckpointStore.layer` and `GitVcsDriver.layer`.

---

## Domain H: Kyoto Rain Radio Server Audio Endpoint

### INV-KR1 — Exact Allowlist & Zero Path Fabrication

- **Formal statement**:
  Only the 6 hardcoded allowlisted filenames (`01-cherry-blossom-koto-lofi.mp3`, `02-night-of-sakura.mp3`, `03-sakura-meditate-beat.mp3`, `04-sakura-garden-flute.mp3`, `05-kyoto-no-oto.mp3`, `rain-chishakuin-temple-kyoto.ogg`) may touch the filesystem via `Map.get`. Unknown IDs and prototype keys (`__proto__`, `constructor`, `toString`, `hasOwnProperty`) return `404` with zero FS calls and zero host filesystem path leakage in JSON or headers.
- **Enforcement**: `apps/server/src/kyotoRainRadio.ts`.
- **Verified**: `apps/server/src/kyotoRainRadio.test.ts` (7/7), `apps/server/src/radio/kyotoRainRadio.invariants.test.ts` (5/5).

### INV-KR2 — Traversal, Encoding & Symlink Escape Rejection

- **Formal statement**:
  Percent-decoding happens inside `try/catch` (`404` on malformed encoding) followed by strict allowlist lookup rejecting `..`, `/`, `\`, null bytes, and double-encoded separators before any path join. The resolved directory passes `canonicalPath`, containment passes `isWithinRoot`, and the audio file is opened through `openMediaFile` (`O_NOFOLLOW`/non-regular/inode pinning), rejecting both escaping and in-root leaf symlinks. Zero `.mp3`/`.ogg` copies exist in the fork repo or build output.
- **Enforcement**: `apps/server/src/kyotoRainRadio.ts`, `apps/server/src/assets/AssetAccess.ts:canonicalPath`, `apps/server/src/assets/MediaFile.ts:openMediaFile`.
- **Verified**: `apps/server/src/radio/kyotoRainRadio.invariants.test.ts` (5/5), `rg --files -g '*.mp3' -g '*.ogg'` (zero Kyoto copies).

### INV-KR3 — HTTP Range Arithmetic Soundness

- **Formal statement**:
  For file size $S \ge 0$, `assetFileResponse` / `assetByteRange` guarantees:
  - Missing, invalid, inverted, multi-range, non-`bytes=`, or `If-Range` requests return `200` with full body.
  - Satisfiable bounded (`a-b`), open-ended (`a-`), and suffix (`-n`) `GET` ranges return `206` with `Content-Range: bytes start-end/S`, `Content-Length: end-start+1`, and exact sliced bytes; arbitrary contiguous chunk partitions reassemble to the full `200` SHA-256.
  - Unsatisfiable ranges (`S === 0`, `first >= S`, `suffix === 0`, unsafe integer bounds) return `416` with `Content-Range: bytes */S` and empty body.
  - `HEAD` returns `200`, `Accept-Ranges: bytes`, full `Content-Length`, and empty body.
- **Enforcement**: `apps/server/src/http.ts:assetFileResponse`, `apps/server/src/kyotoRainRadio.ts`.
- **Verified**: `apps/server/src/radio/kyotoRainRadio.range.properties.test.ts` (2/2, 200 seeded contiguous partitions reassembled to exact SHA-256).

### INV-KR4 — Graceful Missing/Partial Dir & Security Headers

- **Formal statement**:
  When `T3CODE_KYOTO_RADIO_DIR` is set and non-empty, it is authoritative (no fallback to default paths). Missing/unreadable dirs return `200 { available: false, ... }` on `/tracks` and `404` on `/audio/:file` without crashing startup. Partial directories mark only valid files `available: true`. Every audio response emits exact `audio/*` `Content-Type`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, and `Accept-Ranges: bytes`.
- **Enforcement**: `apps/server/src/kyotoRainRadio.ts`, `apps/server/src/auth/utils.ts:isLoopbackOnlyRequest`, `apps/server/src/http.ts:layerBrowserApiCors`.
- **Verified**: `apps/server/src/radio/kyotoRainRadio.invariants.test.ts` (5/5, including `403 Forbidden` on `cf-ray`, `forwarded`, and non-loopback `x-forwarded-for`).

---

## Domain I: Kyoto Rain Radio Client State Machine

### INV-KR5 — Playlist Navigation, Shuffle, Loop & Dual-Stem Mute Preservation

- **Formal statement**:
  `resolveNextTrackIndex` / `resolvePrevTrackIndex` stay total within `[0, N-1]` (or `null` when `N === 0` or `loop === "off"` past end). When `shuffle === true` and `N > 1`, next index never repeats `current`. `loop === "one"` stays on `current`. Toggling `muted` preserves exact stored `volume` and `rainVolume` slider values. `clampSeekTime(t, duration)` returns `0` on non-finite/`<= 0` inputs and clamps to `[0, duration]` otherwise.
- **Enforcement**: `apps/web/src/components/chat/KyotoRainRadio.logic.ts`.
- **Verified**: `apps/web/src/components/chat/kyotoRainRadio.properties.test.ts` (6/6).

### INV-KR6 — Playback Error Recovery, Unmount Cleanup & Storage Fallback

- **Formal statement**:
  Rejected `.play()` calls and `<audio>` errors surface a recoverable `role="alert"` retry UI without unhandled rejections; auto-advance stops after at most `N` failures (no infinite retry loop). Unmounting aborts `/tracks` fetch, pauses both `<audio>` elements, removes `src`, and calls `.load()`. Corrupt or throwing `localStorage` decodes cleanly to validated defaults via `Effect/Schema`.
- **Enforcement**: `apps/web/src/components/chat/KyotoRainRadio.tsx`, `apps/web/src/components/chat/KyotoRainRadio.logic.ts`.
- **Verified**: `apps/web/src/components/chat/KyotoRainRadio.browser.test.tsx` (2/2).

---

## Domain J: Compacted Single-Row Workflow Status Bar

### INV-WF1 — Zero Lost Telemetry & Preserved Invariants

- **Formal statement**:
  Across collapsed + expanded states of `ThreadWorkflowStatusBar`, every existing `data-*` attribute remains present and accurate (`data-workflow-stage-badge`, `data-workflow-auto-badge`, `data-workflow-repair-round`, `data-workflow-display-round`, `data-token-saver-state` on Row 1; `data-workflow-worker-chip`, `data-workflow-token-split`, `data-delegation-estimate`, `data-workflow-worker-row`, `data-workflow-worker-decision`, etc. inside `[data-thread-workflow-status-bar-details]`). `INV-R2` (`Round >= 1`), `INV-D2` (`planOnly` skips `BUILD`), and `INV-T4` (`measured-zero` vs `unavailable`) stay enforced.
- **Enforcement**: `apps/web/src/components/chat/ThreadDetailsWorkflow.tsx`.
- **Verified**: `apps/web/src/components/chat/ThreadDetailsWorkflow.browser.test.tsx` (13/13), `apps/web/src/components/chat/ThreadWorkflowStatusBar.compact.browser.test.tsx` (5/5).

### INV-WF2 — Single-Row Height & Zero Horizontal Overflow

- **Formal statement**:
  At both `390px` and `920px` viewports with worst-case payloads and `trailingDock` radio pill mounted, the collapsed bar uses one `flex-nowrap` hairline row (`height <= 36px`, `scrollWidth <= clientWidth`), and the expanded drawer scrolls vertically (`overflow-y-auto`) without horizontal overflow.
- **Enforcement**: `apps/web/src/components/chat/ThreadDetailsWorkflow.tsx`, `apps/web/src/components/chat/KyotoRainRadio.tsx`.
- **Verified**: `apps/web/src/components/chat/ThreadWorkflowStatusBar.compact.browser.test.tsx` (5/5, real `KyotoRainRadioMiniPlayer` at `390px`/`920px` dark & light).

## Domain K: Sidebar profiles

### INV-SP1: A profile is a local view, not an access boundary

Membership is a set of (environment, project) pairs. Intersect it with the
available checkouts before grouping by repository. An empty intersection
means no matches, including drafts, settled pages and message search. Only
All projects with no other filter permits an unrestricted list. Retain
unavailable references when editing. Filtering or deleting a profile must
not issue a thread command, change the route or modify the project or draft.

Enforced by `sidebarProfiles.ts`, `useSidebarProjectGroups.ts` and `Sidebar.tsx`.
Checked by `Sidebar.browser.test.tsx`, `Sidebar.search.browser.test.tsx`,
`chatRouteCommands.test.ts` and `sidebar-profile-keeps-current-thread.e2e.ts`.

### INV-SP2: Attention belongs to the visible row

Count each eligible row at most once per inactive profile, independent of
iteration order. Needs you outranks failure, then done, then working.
Quiet, waiting and still-snoozed rows do not imply work. Honor server visit
watermarks before environment-qualified local fallbacks. Only hide a handoff
source when the same scope includes the continuation.

Enforced by `sidebar/threadActivity.ts`. Checked by `Sidebar.logic.test.ts`
over every ordered subset of the four signals and scoped visibility cases.

### INV-SP3: One gesture, one owner

An intentional horizontal gesture in a sidebar with profiles changes the
selection at most once. It must not navigate browser history. Leave vertical
scrolling, nested horizontal scrollers and modified wheel events alone.
Reduced motion suppresses the slide, not the name cue.

Enforced by `sidebar/profileSwipe.ts` and `HistorySwipeNavigation.tsx`.
Checked by `HistorySwipeNavigation.browser.test.tsx` and the web scenario.

### INV-SP4: Profile appearance never replaces device settings

The existing Appearance controls write theme selection, mode, light/dark
pairings and interface overrides to the active profile. Unset choices
inherit device preferences. Theme definitions and background assets stay
in T3's library. Renaming a profile keeps its choices; switching to All
projects restores the device view. Unrelated saves use the unmodified
device snapshot, not the profile's rendered values.

Enforced by `sidebarProfiles.ts`, `useTheme.ts` and `useSettings.ts`.
Checked by `useSettings.test.ts` and the web scenario with a published
theme, its background image and a glass opacity change.
