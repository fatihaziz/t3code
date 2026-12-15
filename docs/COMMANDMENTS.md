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
```
