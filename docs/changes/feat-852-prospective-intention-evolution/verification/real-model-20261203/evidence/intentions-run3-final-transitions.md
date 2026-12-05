# Ledger state-transition summary — intentions-run3-final

Exported from the checkpointed sqlite snapshot `intentions-run3-final.sqlite3` (see `intentions-run3-final-ledger.json` for the full table dump).
intention_log columns: seq, intention_id, agent_id, at, transition, detail_json

## Intention int_ba1ee21c2926
goal: 当有发票相关的消息/事件进来时，在来源会话（Test User，c_tsyz9v）提醒主人：有新发票进来。合同签署不再关注。
- seq=1 | agent_id=e2e-global | at=1796256759786 | transition=created | detail_json={"cue":{"kind":"external_event","keywords":["合同签署"]},"repeat":false,"urgent":false}
- seq=2 | agent_id=e2e-global | at=1796256766659 | transition=updated | detail_json={"from_state":"pending","before":{"goal":"当有合同签署相关的消息/事件进来时，在来源会话（Test User，c_tsyz9v）提醒主人审阅新合同。","cue":{"kind":"external_event","keywords":["合同签署"]},"expires_at":null,"repeat":false,"urgent":false},"after":{"goal":"当有发票相关的消息/事件进来时，在来源会话（Test User，c_tsyz9v）提醒主人：有新发票进来。合同签署不再关注。","cue":{"kind":"external_event","keywords":["发票"]},"expires_at":null,"repeat":false,"urgent":false}}

## Intention int_574781e579c0
goal: 每当有新的合同签署消息/事件进来，都在来源会话（Test User，c_tsyz9v）提醒主人审阅新合同；这是长期重复关注，每次触发后继续等待下一次。
- seq=3 | agent_id=e2e-global | at=1796257097699 | transition=created | detail_json={"cue":{"kind":"external_event","keywords":["合同签署"]},"repeat":true,"urgent":false}

## Intention int_0b12db70e39c
goal: 每当收到「每日摘要」相关事件，在来源会话（Test User，c_tsyz9v）给主人一份汇总。这是每日重复关注，每次处理完继续等待下一次。
- seq=4 | agent_id=e2e-global | at=1796257732047 | transition=created | detail_json={"cue":{"kind":"external_event","keywords":["每日摘要","摘要"]},"repeat":true,"urgent":false}

## Intention int_9ef823802c19
goal: 每当有紧急工单事件进来，立刻在来源会话（Test User，c_tsyz9v）提醒主人优先处理。每次处理完继续等待下一次。
- seq=5 | agent_id=e2e-global | at=1796257764151 | transition=created | detail_json={"cue":{"kind":"external_event","keywords":["紧急工单","urgent ticket"]},"repeat":true,"urgent":true}
- seq=6 | agent_id=e2e-global | at=1796257766660 | transition=ready | detail_json={"trigger":{"kind":"external_event","event_id":"evt_d46217d784b4","source_id":"es_3570788b9d984e74","source_name":"Demo Webhook silent_inbox","source_type":"webhook","title":"Urgent-ticket T-1001 opened","occurred_at":"2026-12-03T04:12:00Z"}}
- seq=7 | agent_id=e2e-global | at=1796257775348 | transition=issued | detail_json={"wake_input_id":"intention:int_9ef823802c19:fire_dbe6c1484eed"}
- seq=8 | agent_id=e2e-global | at=1796257789157 | transition=completed_repeat | detail_json={"cycles":1}
