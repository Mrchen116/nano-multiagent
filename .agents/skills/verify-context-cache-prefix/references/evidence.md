# Cache prefix replay evidence

## Ordinary subagents

| Trigger | Ordinary L1 | Ordinary L2 | Evidence |
|---|---|---|---|
| Tool returns, parent followup and same-config DSH restart | Prefix kept | Prefix kept for the replayed followup/restart | Child wire replay groups requests by durable child ID. |
| Root Persona edit and root-only `write` withdrawal | Prefix kept | Prefix kept | Ordinary children do not mount the root Persona and retain independent native work tools. [ConfigurationScopes](../../../../packages/dsh-integration/src/agent-config.ts), [ToolSelection](../../../../packages/dsh-integration/src/capabilities.ts), child wire replay. |
| Rename the owning Agent | Owner display name changes in the system prompt, exempt | Prefix kept | L1 renders the owner's display name in its identity section. L2 filters Nano identity sections. [ConfigurationScopes](../../../../packages/dsh-integration/src/agent-config.ts), child wire replay. |
| Turn off shared Intelligent UI | UI guidance removed from the system prompt, exempt | Prefix kept | L1 loses its UI guidance. L2 already filters that Nano section. [ConfigurationScopes](../../../../packages/dsh-integration/src/agent-config.ts), child wire replay. |
| Change selected Skills or edit workspace `AGENTS.md` | Prefix kept | Prefix kept | The tested changes were appended as fresh catalog/runtime context in the same child session. Child wire replay. |
| Disable the workspace's `dsh-agent-context` plugin | Plugin guidance and tools removed, exempt | Plugin guidance and tools removed, exempt | The workspace contribution supplies context guidance and context tools. [WorkspaceExtensions](../../../../packages/dsh-integration/src/workspace-tools.ts), child wire replay. |
| Change the parent's model | Prefix kept | Prefix kept | Ordinary children inherit their live parent's route. The replay changed model ID on the same adapter and retained the prior system prompt, tools, and message prefix. [ModelPolicy](../../../../packages/dsh-integration/src/model-policy.ts), child wire replay. |
| Roll the active window or commit a legacy summary | Message history rebuilt, exempt within the committed range | Message history rebuilt, exempt within the committed range | TLC models the shared native compaction operations. These child pressure paths were not separately replayed on the wire. |
| Prune an already-sent tool result under context budget pressure | Selected tool-result text changes, exempt | Selected tool-result text changes, exempt | The native pruner rewrites eligible active tool results under context pressure. This child pressure path was not separately replayed on the wire. |

## Code and replay

Last checked against `unit/feat-787-dsh-022-upgrade` and its lockfile: DSH `0.2.2-rc.5`, dsh-agent-context `0.3.0-rc.12`, pi-ai `0.87.1`. Inspect the owning code and replay relevant requests before advancing this reference.

| Path | Implementation and evidence |
|---|---|
| User and environment input, tools, errors and retries | [ContextOrder](../../../../packages/dsh-integration/src/context-order.ts) orders new inputs; DSH `dsh-agent-loop` prepares calls, commits ready results in assistant order, synthesizes results for skipped calls and waits for the batch before building the next request. Native `dsh-llm-retry` retries the current step. The [wire replay](../../../../packages/dsh-integration/tests/context-cache-prefix-provider.test.ts) checks a real HTTP 529 retry, two concurrent tools (one fails), their serialized result order, and the next turn for both identities. |
| PA source policy, membership and security notices | [GlobalAgent](../../../../packages/personal-assistant/src/global-agent.ts) refreshes memory source eligibility and submits surfaced policy/membership/security notices as `personal-state` followups; the [personal_sources tool](../../../../packages/dsh-integration/src/personal-security.ts) stops later access without erasing previously read context. The wire replay exercises admission of a PA followup, not the upstream IM event producers. |
| Configuration, route, plugin publication | [Configuration apply](../../../../packages/dsh-integration/src/index.ts) restricts choices before waiting for idle; [ConfigurationScopes](../../../../packages/dsh-integration/src/agent-config.ts), [model policy](../../../../packages/dsh-integration/src/model-policy.ts), [fallback](../../../../packages/dsh-integration/src/model-fallback.ts) and [workspace plugins](../../../../packages/dsh-integration/src/workspace-tools.ts) publish individual changes. [Context order wire replay](../../../../packages/dsh-integration/tests/context-order-provider.test.ts) checks persona update with history retained. The plugin action stands for an authorized catalog change; plugin code can own other writers, which need their own audit. |
| Same-configuration restart | [Root fork replay](../../../../packages/dsh-integration/tests/fork-prefix-provider.test.ts) shuts down and reopens the runtime and compares consecutive root requests. |
| Prune, reset and summary | Native dsh-agent-context `prunePressure()` and `commitRollover()` select the exact surface edit; [short IDs](../../../../packages/dsh-integration/tests/context-short-ids.test.ts) and [native reset](../../../../packages/dsh-integration/tests/context-revalidation-provider.test.ts) exercise those boundaries. [NanoCompaction](../../../../packages/dsh-integration/src/compaction.ts) delegates legacy summary replacement to DSH BasicCompactionEngine. |
| Image bytes | DSH `dsh-llm-pi-ai` uses a 20 MiB default budget for all Base64 image data in a request. The [wire replay](../../../../packages/dsh-integration/tests/context-cache-prefix-provider.test.ts) sends two images on consecutive turns and compares the complete previous request prefix, including the first image. |

## Results

- The original model passed at 9,032 distinct states. The expanded text/recovery state space exhausted 4,528,782 states (`baseline`) and 2,869,740 (`mixed`), with no invariant violations. Scratch fault modes independently rewrote an old message during a parallel batch or PA event, changed the system prompt at restart, and published the wrong tool list during config apply. All were rejected by TLC.
- The earlier over-budget replay observed DSH replacing an already sent image with a text reference. The current property excludes this recovery case. The `image` case exhausted 525,033 distinct states with no invariant violations. In a scratch copy, rewriting the first image when a second one arrived caused TLC to reject the next request.
