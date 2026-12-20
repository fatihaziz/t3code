# Windows performance and fork maintenance

```text
001. When evaluating T3 responsiveness, include six simultaneous threads. Check: compare one and six with the same inputs. Source: 01a27981-0efa-72e4-b690-97e2a799eacc:10.
002. When investigating a slowdown across the laptop, measure outside the T3 process too. Check: record a desktop latency probe alongside server timings. Source: 01a27981-0efa-72e4-b690-97e2a799eacc:10.
003. When adopting OMP acceleration, isolate Rust from the application shell. Check: identify the native entry points and their upstream callers. Source: 01a27981-0efa-72e4-b690-97e2a799eacc:10.
004. When extending T3, keep upstream sync practical. Check: list the fork-specific hooks that must survive a merge. Source: 01a27981-0efa-72e4-b690-97e2a799eacc:10.
005. When applying a local performance patch, leave upstream untouched. Check: no upstream ref or remote changes. Source: 019ff3f9-357d-7000-aae4-0d34533d9d8b:3098.
006. When comparing versions, distinguish the local revision from the upstream base. Check: report both object IDs. Source: 019ff3f9-357d-7000-aae4-0d34533d9d8b:6795.
007. When upstream changes the implementation, update the local adaptation. Check: exercise the current contract rather than restoring an obsolete patch verbatim. Source: 01a066f1-59de-7000-959b-53a4d9a03134:1412.
008. When integrating upstream changes, resolve conflicts in the fork. Check: no separate unified patch is needed. Source: 01a09b9e-83b6-7000-a34a-31795d45e386:750.
009. When diagnosing intermittent stalls, compare several traces. Check: include non-stall periods. Source: 01a09b9e-83b6-7000-a34a-31795d45e386:1424.
010. When claiming a speed improvement, supply comparative measurements. Check: include baseline, candidate, unit and workload. Source: 01a085b6-b81a-7000-857c-53ce0c73c183:2943.
011. When choosing concurrency, measure processor and memory use. Check: compare resource use at the candidate limit with the original. Source: 019ff056-2b6d-7000-bdeb-f7071e232371:4314.
012. When optimizing repeated calls, identify work that can be skipped. Check: count avoided operations as well as elapsed time. Source: 019ff056-2b6d-7000-bdeb-f7071e232371:6308.
013. When preserving a working installation, keep a recovery path. Check: identify the previous payload and its backup before activation. Source: 01a19893-3f06-73da-94ab-c5de86480ac0:7010.
014. When preparing builds, account for free space. Check: measure remaining capacity before staging. Source: 01a15ed0-887e-7232-866b-7966a8f66b66:5873.
015. When adapting a feature from OMP, test it in T3. Check: run through the T3 caller, not just the library. Source: 01a2776f-547d-710d-bddf-611de3e8af2c:323.
016. When packaging T3, preserve portable settings separately from the executable. Check: compare configuration before and after staging. Source: 01a23bee-fd78-772d-95c4-b90128fb3a05:9.
017. When dispatching Gemini planning, research, invariants, or verification subagents/delegates, use Gemini Helium instead of Hydrogen. Check: every spawned Gemini delegate reports `gemini-helium`. Source: ee55a0d1-d451-48b2-a247-2117d5d850c0:918, 6c8f1658-c1bc-4416-83fe-9e9ebbb2fc50:1086, 42a69bd0-9fd8-4de1-be20-8549da881248:46.
018. When running DeepSeek V4.1 Flash code writers, keep thinking effort at max (never lower unless explicitly overridden). Check: delegate options contain `{"id":"thinking","value":"max"}`. Source: a25346ba-7f74-4550-bb4d-c4ab676a5ac7:1679.
019. When choosing JS/TS package or task tooling in this repo, use Bun or `vp` before `pnpm` or `npm`. Check: commands invoke `vp` (or repo packageManager) rather than raw `npm`. Source: ee55a0d1-d451-48b2-a247-2117d5d850c0:363.
020. When writing new helper scripts or automation, use Rust (`cargo`/`rust-script`) or Go (`go run`, stdlib-first); never write new Python or JS automation scripts. Check: no new `.py`/`.mjs`/`.js` helper scripts added. Source: ee55a0d1-d451-48b2-a247-2117d5d850c0:352, ee55a0d1-d451-48b2-a247-2117d5d850c0:253.
021. When applying a Windows T3 desktop release, use `t3_release.rs apply <pin>` (direct build/install/swap/start), never `queue`. Check: release script invocation uses `apply`, preserving previous rollback payload. Source: 6c8f1658-c1bc-4416-83fe-9e9ebbb2fc50:879.
022. When referencing Kyoto Rain Radio audio assets in T3, serve directly from the canonical vault tracks directory without copying/duplicating the 20.53 MiB media files into the fork or installer. Check: zero `.mp3`/`.ogg` copies exist inside `D:/__CODING/open-source/forks/t3code`. Source: 1c08f7a7-cbbc-49b0-b044-d1fdc0bdbcf1:56.
023. When shipping a promised UI change, deliver the actual rendered UI surface and inspect captured screenshots before calling the task done. Check: rendered capture inspected for collapsed and expanded states at 390px and 920px. Source: a25346ba-7f74-4550-bb4d-c4ab676a5ac7:1829.
024. When referencing tech stack rules or UI docs, do not treat Go/Wails as the golden default stack or embed a floating Wails window when T3 can host the surface natively. Check: radio player renders natively inside `ComposerSurface.Shell` via React, zero Wails dependency added. Source: ee55a0d1-d451-48b2-a247-2117d5d850c0:325.
025. When designing the T3 composer workflow strip, keep the collapsed bar to one dense hairline row and dock the Kyoto Rain Radio mini-player on the right beside `Hive` / `3/3 >`, revealing full details inside the expand drawer and tooltips without dropping `data-*` attributes. Check: collapsed bar height is single-row, all `data-*` hooks remain present when expanded. Source: ee55a0d1-d451-48b2-a247-2117d5d850c0:current-request.
026. When a model pin is exhausted or unavailable (e.g., `codex/gpt-6.3-astra` hitting usage limit), report it plainly and follow the Swarm Auto Helium/DeepSeek rule rather than silently substituting Neon or Hydrogen. Check: final report names exhausted pins and actual executed models. Source: swarm/SKILL.md:19.
027. When calling All Hands, give it a dedicated conversation. Check: the parent chat does not carry peer chatter. Source: de0a03f7-e456-479f-9f9c-90baa493475b:49,52.
028. When selecting participants, retain each provider and full model. Check: compare requested and assigned identities. Source: de0a03f7-e456-479f-9f9c-90baa493475b:49.
029. When configuring reasoning, respect per-participant effort. Check: different supported levels survive a round trip. Source: de0a03f7-e456-479f-9f9c-90baa493475b:49.
030. When models disagree, allow peer replies. Check: members can respond to a specific finding. Source: de0a03f7-e456-479f-9f9c-90baa493475b:49.
031. When work overlaps, avoid round barriers. Check: two peers can speak while a third is busy. Source: de0a03f7-e456-479f-9f9c-90baa493475b:49.
032. When messages arrive during research, preserve the active operation. Check: no peer-triggered cancel or steer. Source: de0a03f7-e456-479f-9f9c-90baa493475b:49.
033. When agents need a discussion, let them initiate it autonomously. Check: no routine user question. Source: de0a03f7-e456-479f-9f9c-90baa493475b:50.
034. When a model opens a discussion, use the allowed roster. Check: an unlisted participant cannot join itself. Source: de0a03f7-e456-479f-9f9c-90baa493475b:50.
035. When assessing progress, use an advisory decision model. Check: changing evidence changes the assessment input. Source: de0a03f7-e456-479f-9f9c-90baa493475b:50.
036. When investigation remains productive, avoid arbitrary round cutoffs. Check: a live objection can outlast agreement. Source: de0a03f7-e456-479f-9f9c-90baa493475b:50.
037. When concluding, appoint one decision maker. Check: peers cannot issue a final decision. Source: de0a03f7-e456-479f-9f9c-90baa493475b:50.
038. When choosing roles, avoid hardcoded models. Check: the chair can be reassigned. Source: de0a03f7-e456-479f-9f9c-90baa493475b:51.
039. When saving defaults, persist across sessions. Check: a fresh session recovers the same selection. Source: de0a03f7-e456-479f-9f9c-90baa493475b:51.
040. When applying once, leave defaults intact. Check: a second discussion uses the saved roster. Source: de0a03f7-e456-479f-9f9c-90baa493475b:51.
041. When discussing conflicting findings, retain dissent. Check: the verdict can name objections. Source: de0a03f7-e456-479f-9f9c-90baa493475b:50.
042. When deciding routine matters, do not make the human relay the result. Check: the parent receives the outcome. Source: de0a03f7-e456-479f-9f9c-90baa493475b:50.
043. When limiting discussion, respect the configured budget. Check: exhausted rooms launch no further paid work. Source: de0a03f7-e456-479f-9f9c-90baa493475b:50.
044. When reporting worker findings, preserve attribution. Check: the reader can distinguish authors. Source: de0a03f7-e456-479f-9f9c-90baa493475b:50.
045. Keep All Hands settings in the Team menu and give the discussion the full thread width. Check: no permanent roster column. Source: de0a03f7-e456-479f-9f9c-90baa493475b:52.
046. Show the context handoff with participant icons and the appointed chair. Check: long model names wrap, and the chair stays identifiable. Source: de0a03f7-e456-479f-9f9c-90baa493475b:52.
047. Carry the original discussion into All Hands. Check: both a member and the chair receive an earlier fact not repeated in the new topic. Source: de0a03f7-e456-479f-9f9c-90baa493475b:52.
048. When showing thread activity, distinguish Idle from Waiting. Check: a quiet idle thread has no wait indicator; a thread blocked on another thread does. Source: e467f999-ec9d-4afd-b2a5-5e555c931025:13899.
049. When implementing Sidebar Profiles, ship project filtering independently. Check: the profile switcher works without adding another workspace view or changing Home. Source: de0a03f7-e456-479f-9f9c-90baa493475b:2898.
050. When changing a profile's look, use the existing Appearance editor. Check: selecting a theme there restores its background with that profile, without a second editor. Source: mcp:launch:bf0cbe17785f6a51ff2bafbf86c648a66a1cfabc3349787ed3f74c28e81207ba:469,517.
```
