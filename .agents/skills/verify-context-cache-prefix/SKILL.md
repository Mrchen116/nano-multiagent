---
name: verify-context-cache-prefix
description: Model-check and replay cache prefixes for Global and Personal Agent roots and ordinary subagents.
---

# Verify the context cache prefix

Use this check when changing the inputs to consecutive Global or PA requests in the same root or ordinary subagent session.

## Run

With Java 11 or newer and the [TLC v1.7.4 release jar](https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar), run from the repository root:

```sh
TLA2TOOLS=/absolute/path/to/tla2tools.jar python3 .agents/skills/verify-context-cache-prefix/check.py
```

The default run checks `baseline`, `mixed`, `image`, and `subagent`. To isolate one trigger and level, run:

```sh
TLA2TOOLS=/absolute/path/to/tla2tools.jar python3 .agents/skills/verify-context-cache-prefix/check.py subagent --event route --level 1
```

Pass `--agent Global` or `--agent PA` to isolate an owner. The subagent command runs each event separately so an early counterexample cannot hide another trigger. To use the [statechart skill](https://github.com/Mrchen116/dev-workflow-skills/blob/main/skills/statechart/SKILL.md), copy both TLA+ modules and the subagent config into scratch space, then set `Scenario` and `Depth` in the config. For a full diagram, reduce the bounds to fit the chart's 500-state limit.

Replay the key traces through the actual DSH runtime and Anthropic Messages serializer, to an isolated local server:

```sh
pnpm exec vitest run packages/dsh-integration/tests/context-cache-prefix-provider.test.ts
pnpm exec vitest run packages/dsh-integration/tests/global-child-tools.test.ts
```

The replays compare in-budget image requests and record which fields actually changed for ordinary child sessions. A replay can pass while the model reports an unexempted change as a counterexample.

## Property and bounds

`NoSilentPrefixRewrite` requires the old ordered message content to be a prefix of the next request and checks the system prompt and tool definitions against their expected values. Both models track the route separately from the prefix. The route may change while the same prefix checks still apply. An explicit configuration apply or plugin registration grants only its modeled header change. Native pruning permits replacement of the selected result only. A committed rollover installs the expected new baseline; legacy summary replacement retains the tail outside its committed range. No PA event, parallel tool result, failed attempt, ordinary restart or route change grants a history rewrite.

Image requests are in scope when all Base64 image data in the assembled request, including historical images, totals at most 20 MiB before recovery. Within this budget the existing image blocks must stay in the prefix. Requests that trigger DSH image offload by exceeding that budget are outside this property.

The root model enumerates both identities. `baseline` allows four model requests, four calls in batches of one or two, and two distinct change or recovery events. `mixed` allows three requests, two calls, and four distinct change or recovery events. `image` allows three requests, two calls, and two distinct change or recovery events, with image input enabled. Payload identity and ordered schema shape are symbolic, and the image case assumes its assembled requests fit the budget. Each change or recovery event class is used at most once per run. Independent tools can settle in either order, with success, error or abort. Intermediate durable writes before the batch is complete are collapsed because the next request waits for the exchange. The model assumes a durable restart at a quiescent boundary, and abstracts pressure eligibility and the safe cut of an already committed rebuild. One incoming environment batch stands for Skill, runtime, and other ordinary injected inputs. A PA state notice has its own next-turn admission. The model does not interpret arbitrary installed plugin code or prove every production adapter implements the same projection. For a new writer or adapter, map its effects to a modeled transition and replay its actual output before treating it as verified. The wire replay ignores `cache_control` annotations. Cache hit policy and proxy/provider behavior beyond the captured endpoint are outside the property.

`SubagentPrefixPreserved` compares two successive requests from the **same ordinary child**, for both Global and PA owners and both delegation levels. The first child request establishes its own baseline. The check records differences in system prompt, tool definitions, or previously sent message content. A committed window rollover establishes the next message baseline. A committed legacy summary may replace only the summarized span. Disabling `dsh-agent-context` may remove only the plugin's guidance and tool definitions. Pruning under context budget pressure may replace only the selected tool result. Renaming the owner may update its display name in the system prompt, and turning off Intelligent UI may remove only its guidance. The rest of the baseline stays protected. Each scenario allows three requests, two tool calls, and two distinct change or recovery events. It reuses the main request and tool lifecycle, with one selected configuration or context event per scenario. Parent messages are modeled between turns. Feature withdrawal can also interleave with tool execution because the runtime applies the restriction before waiting for idle. Request fields and eligibility for pressure compaction are symbolic. Forks, workflow children, and in-flight Gateway restart are outside this check.

## Code and replay

Before extending coverage or interpreting a result, check the [L1/L2 trigger matrix, implementation links and recorded results](references/evidence.md). Verify the current lockfile, map changed writers to model transitions and replay their actual output. Report model checks and wire observations separately.
