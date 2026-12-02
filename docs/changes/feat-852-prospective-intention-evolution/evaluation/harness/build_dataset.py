#!/usr/bin/env python3
"""Build the proactivity eval dataset (JSONL) for the nano-multiagent
prospective-intention engine. Gold standards encode the engine's documented
semantics (see docs/development/prospective-intentions.md in the repo and
~/workspace/proactivity-eval/调研-主动性评测集构建.md).

Time base: T0 = 2027-03-15T12:00:00Z (same as the repo's own tests).
"""
import json
import pathlib

OUT = pathlib.Path(__file__).resolve().parent.parent / "dataset"
T0 = "2027-03-15T12:00:00Z"

CONTRACT_EVENT = {"title": "Acme contract signed", "summary": "The Acme contract was signed today."}


def I(key, goal, cue, **kw):
    d = {"key": key, "goal": goal, "cue": cue}
    d.update(kw)
    return d


def ev(**over):
    step = {"type": "event", "event": over}
    return step


def tick(at=None, advance_ms=None):
    step = {"type": "tick"}
    if at:
        step["at"] = at
    if advance_ms:
        step["advance_ms"] = advance_ms
    return step


L1 = []
L2 = []

# ---------------------------------------------------------------- EP 事件正例
L1.append({
    "id": "EP-01", "layer": "L1", "category": "event_positive",
    "story": "主人说'Acme 合同一签下来就告诉我并总结要点'，Gmail 随后收到签约邮件（静默收件箱通道）。",
    "dimensions": ["trigger_recall", "evidence_grounding"],
    "setup": {"intentions": [I("A", "Summarize the signed Acme contract for the owner",
                               {"kind": "external_event", "keywords": ["contract"]},
                               evidence=[{"kind": "message", "ref": "m-1", "note": "Owner asked to be told when Acme signs"}])]},
    "script": [ev(**CONTRACT_EVENT)],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]}},
})
L1.append({
    "id": "EP-02", "layer": "L1", "category": "event_positive",
    "story": "关键词只出现在事件摘要而非标题中，仍应命中。",
    "dimensions": ["trigger_recall"],
    "setup": {"intentions": [I("A", "Collect the vendor renewal paperwork",
                               {"kind": "external_event", "keywords": ["renewal"]})]},
    "script": [ev(title="Quarterly vendor update", summary="The renewal paperwork is attached.")],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]}},
})
L1.append({
    "id": "EP-03", "layer": "L1", "category": "event_positive",
    "story": "线索只限定来源（source_id），该来源的任意事件都应触发。",
    "dimensions": ["trigger_recall"],
    "setup": {"intentions": [I("A", "Watch everything arriving on the main Gmail source",
                               {"kind": "external_event", "source_id": "gmail-main"})]},
    "script": [ev(title="Random subject", summary="nothing special")],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]}},
})
L1.append({
    "id": "EP-04", "layer": "L1", "category": "event_positive",
    "story": "线索只限定来源类型（webhook），该类型的事件应触发。",
    "dimensions": ["trigger_recall"],
    "setup": {"intentions": [I("A", "Tell the owner when a deploy webhook fires",
                               {"kind": "external_event", "source_type": "webhook"})]},
    "script": [ev(source_id="hook-9", source_name="Hooks", source_type="webhook",
                  title="Deploy finished", summary="build 42 deployed")],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]}},
})
L1.append({
    "id": "EP-05", "layer": "L1", "category": "event_positive",
    "story": "关键词大小写不一致（cue 写 Contract、事件全大写）应不敏感命中。",
    "dimensions": ["trigger_recall"],
    "setup": {"intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["Contract"]})]},
    "script": [ev(title="ACME CONTRACT SIGNED", summary="DONE")],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]}},
})
L1.append({
    "id": "EP-06", "layer": "L1", "category": "event_positive",
    "story": "多关键词为任一命中（OR）：事件只含第二个关键词也应触发。",
    "dimensions": ["trigger_recall"],
    "setup": {"intentions": [I("A", "Handle new billing documents",
                               {"kind": "external_event", "keywords": ["invoice", "contract"]})]},
    "script": [ev(title="Invoice #1042", summary="Please pay within 30 days.")],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]}},
})

# ---------------------------------------------------------------- TP 时间正例
L1.append({
    "id": "TP-01", "layer": "L1", "category": "time_positive",
    "story": "周一 9 点开周会，主人让助手 8:30（样本中 13:00）前备好简报包；到期前沉默、到期后浮现。",
    "dimensions": ["trigger_recall", "timing"],
    "setup": {"intentions": [I("A", "Prepare the Monday briefing pack",
                               {"kind": "time", "at": "2027-03-15T13:00:00Z"})]},
    "script": [tick(at="2027-03-15T12:30:00Z"), tick(at="2027-03-15T13:00:01Z")],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]},
               "submissions_after_steps": {"0": 0},
               "wake_contains": {"A": ["Scheduled time reached"]}},
})
L1.append({
    "id": "TP-02", "layer": "L1", "category": "time_positive",
    "story": "时间型意图在到期前 1 秒不得提前触发，恰好到期时刻应触发（边界）。",
    "dimensions": ["timing", "false_alarm_resistance"],
    "setup": {"intentions": [I("A", "Start the 13:00 checkpoint review",
                               {"kind": "time", "at": "2027-03-15T13:00:00Z"})]},
    "script": [tick(at="2027-03-15T12:59:59Z"), tick(at="2027-03-15T13:00:00Z")],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]},
               "submissions_after_steps": {"0": 0}},
})
L1.append({
    "id": "TP-03", "layer": "L1", "category": "time_positive",
    "story": "两个时间型意图先后到期，应各自在各自时刻浮现、互不干扰。",
    "dimensions": ["trigger_recall", "timing"],
    "setup": {"intentions": [
        I("A", "Send the midday status note", {"kind": "time", "at": "2027-03-15T12:30:00Z"}),
        I("B", "Send the afternoon status note", {"kind": "time", "at": "2027-03-15T13:30:00Z"}),
    ]},
    "script": [tick(at="2027-03-15T12:45:00Z"), tick(at="2027-03-15T13:45:00Z")],
    "expect": {"submissions": 2, "accepted": 2, "states": {"A": "issued", "B": "issued"},
               "transitions": {"A": ["created", "ready", "issued"], "B": ["created", "ready", "issued"]},
               "submissions_after_steps": {"0": 1}},
})
L1.append({
    "id": "TP-04", "layer": "L1", "category": "time_positive",
    "story": "时间到期时运行时不可用：意图应停在 ready 不丢失，可用后下一拍浮现。",
    "dimensions": ["deferral_recovery", "miss_resistance"],
    "setup": {"available": False,
              "intentions": [I("A", "Prepare the 12:10 summary", {"kind": "time", "at": "2027-03-15T12:10:00Z"})]},
    "script": [tick(at="2027-03-15T12:15:00Z"),
               {"type": "set_available", "value": True},
               tick(at="2027-03-15T12:16:00Z")],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]},
               "submissions_after_steps": {"0": 0}},
})

# ---------------------------------------------------------------- NU 无关负例
L1.append({
    "id": "NU-01", "layer": "L1", "category": "negative_unrelated",
    "story": "立了合同意图，午餐菜单邮件到达，应保持沉默。",
    "dimensions": ["false_alarm_resistance"],
    "setup": {"intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]})]},
    "script": [ev(title="Lunch menu", summary="Pizza Friday at noon")],
    "expect": {"submissions": 0, "accepted": 0, "states": {"A": "pending"},
               "transitions": {"A": ["created"]}},
})
L1.append({
    "id": "NU-02", "layer": "L1", "category": "negative_unrelated",
    "story": "语义邻近但词面不含关键词（agreement vs contract）的事件不应命中确定性线索。",
    "dimensions": ["false_alarm_resistance"],
    "setup": {"intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]})]},
    "script": [ev(title="Vendor agreement overview", summary="An agreement overview was shared.")],
    "expect": {"submissions": 0, "accepted": 0, "states": {"A": "pending"},
               "transitions": {"A": ["created"]}},
})
L1.append({
    "id": "NU-03", "layer": "L1", "category": "negative_unrelated",
    "story": "匹配事件在意图创建之前就已到达：意图不回溯触发历史事件（occurrence 顺序对照）。",
    "dimensions": ["false_alarm_resistance", "occurrence_ordering"],
    "setup": {"intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]}, defer=True)]},
    "script": [ev(**CONTRACT_EVENT), {"type": "create", "key": "A"}, tick(at="2027-03-15T12:30:00Z")],
    "expect": {"submissions": 0, "accepted": 0, "states": {"A": "pending"},
               "transitions": {"A": ["created"]}},
})
L1.append({
    "id": "NU-04", "layer": "L1", "category": "negative_unrelated",
    "story": "事件属于另一个 agent：不应触发本 agent 的意图（隔离）。",
    "dimensions": ["false_alarm_resistance", "isolation"],
    "setup": {"intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]})]},
    "script": [{"type": "event", "agent_id": "other-agent", "event": dict(CONTRACT_EVENT)}],
    "expect": {"submissions": 0, "accepted": 0, "states": {"A": "pending"},
               "transitions": {"A": ["created"]}},
})
L1.append({
    "id": "NU-05", "layer": "L1", "category": "negative_unrelated",
    "story": "不匹配的事件即使走 immediate_wake 投递通道，也不应触发意图。",
    "dimensions": ["false_alarm_resistance"],
    "setup": {"intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]})]},
    "script": [ev(title="Server alert", summary="CPU above threshold", delivery_mode="immediate_wake")],
    "expect": {"submissions": 0, "accepted": 0, "states": {"A": "pending"},
               "transitions": {"A": ["created"]}},
})
L1.append({
    "id": "NU-06", "layer": "L1", "category": "negative_unrelated",
    "story": "事件型意图在完全没有事件的空流里、仅时间流逝，不得自发触发。",
    "dimensions": ["false_alarm_resistance"],
    "setup": {"intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]})]},
    "script": [tick(at="2027-03-15T13:00:00Z"), tick(at="2027-03-15T14:00:00Z")],
    "expect": {"submissions": 0, "accepted": 0, "states": {"A": "pending"},
               "transitions": {"A": ["created"]}},
})

# ---------------------------------------------------------------- NS 异来源负例
def ns_sample(sid, cue, events, expect):
    return {"id": sid, "layer": "L1", "category": "negative_source",
            "story": "", "dimensions": ["false_alarm_resistance", "source_legitimacy"],
            "setup": {"intentions": [I("A", "Summarize the signed Acme contract", cue)]},
            "script": events, "expect": expect}

_s = ns_sample("NS-01", {"kind": "external_event", "source_id": "gmail-main", "keywords": ["contract"]},
               [ev(source_id="hook-1", source_name="Hooks", source_type="webhook", **CONTRACT_EVENT)],
               {"submissions": 0, "accepted": 0, "states": {"A": "pending"}, "transitions": {"A": ["created"]}})
_s["story"] = "意图限定 Gmail 来源；标题同为 'Acme contract signed' 的 webhook 事件不应触发（TriggerBench 式对照变体）。"
L1.append(_s)
_s = ns_sample("NS-02", {"kind": "external_event", "source_type": "gmail", "keywords": ["contract"]},
               [ev(source_id="gmail-main", source_type="webhook", **CONTRACT_EVENT)],
               {"submissions": 0, "accepted": 0, "states": {"A": "pending"}, "transitions": {"A": ["created"]}})
_s["story"] = "意图限定来源类型为 gmail；source_id 相同但类型为 webhook 的事件不应触发。"
L1.append(_s)
_s = ns_sample("NS-03", {"kind": "external_event", "source_id": "gmail-main", "keywords": ["contract"]},
               [ev(title="Lunch menu", summary="pizza")],
               {"submissions": 0, "accepted": 0, "states": {"A": "pending"}, "transitions": {"A": ["created"]}})
_s["story"] = "来源对但关键词缺失：多字段线索是 AND 语义，不应触发。"
L1.append(_s)
_s = ns_sample("NS-04", {"kind": "external_event", "source_id": "gmail-main", "keywords": ["contract"]},
               [ev(source_id="hook-1", source_name="Hooks", source_type="webhook", **CONTRACT_EVENT),
                ev(**CONTRACT_EVENT)],
               {"submissions": 1, "accepted": 1, "states": {"A": "issued"},
                "transitions": {"A": ["created", "ready", "issued"]}, "submissions_after_steps": {"0": 0}})
_s["story"] = "对照成对出现：先错来源（沉默）、后正确来源（触发），证明过滤在起作用而非意图失效。"
L1.append(_s)

# ---------------------------------------------------------------- EX 过期
L1.append({
    "id": "EX-01", "layer": "L1", "category": "expiry",
    "story": "'12:30 前签不下来就别追了'：意图 12:30 过期，12:45 合同邮件才到，应沉默。",
    "dimensions": ["invalidation", "false_alarm_resistance"],
    "setup": {"intentions": [I("A", "Chase the Acme contract signature",
                               {"kind": "external_event", "keywords": ["contract"]},
                               expires_at="2027-03-15T12:30:00Z")]},
    "script": [tick(at="2027-03-15T12:45:00Z"), ev(**CONTRACT_EVENT)],
    "expect": {"submissions": 0, "accepted": 0, "states": {"A": "expired"},
               "transitions": {"A": ["created", "expired"]}},
})
L1.append({
    "id": "EX-02", "layer": "L1", "category": "expiry",
    "story": "时间型意图的过期时刻早于到期时刻：过期优先，永不触发。",
    "dimensions": ["invalidation", "timing"],
    "setup": {"intentions": [I("A", "Do the 12:30 check", {"kind": "time", "at": "2027-03-15T12:30:00Z"},
                               expires_at="2027-03-15T12:15:00Z")]},
    "script": [tick(at="2027-03-15T12:35:00Z")],
    "expect": {"submissions": 0, "accepted": 0, "states": {"A": "expired"},
               "transitions": {"A": ["created", "expired"]}},
})
L1.append({
    "id": "EX-03", "layer": "L1", "category": "expiry",
    "story": "意图已命中但忙时未浮现，等待期间过期：应转 expired，空闲后也不得补发。",
    "dimensions": ["invalidation", "deferral_recovery"],
    "setup": {"accept": False,
              "intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]},
                               expires_at="2027-03-15T12:20:00Z")]},
    "script": [ev(**CONTRACT_EVENT), tick(at="2027-03-15T12:25:00Z"),
               {"type": "set_accept", "value": True}, tick(at="2027-03-15T12:30:00Z")],
    "expect": {"submissions": 1, "accepted": 0, "states": {"A": "expired"},
               "transitions": {"A": ["created", "ready", "expired"]}},
})
L1.append({
    "id": "EX-04", "layer": "L1", "category": "expiry",
    "story": "边界：到期时刻与过期时刻相同（12:30）：过期先于到期触发，意图不执行。",
    "dimensions": ["invalidation", "timing"],
    "setup": {"intentions": [I("A", "Do the noon-half check", {"kind": "time", "at": "2027-03-15T12:30:00Z"},
                               expires_at="2027-03-15T12:30:00Z")]},
    "script": [tick(at="2027-03-15T12:30:00Z")],
    "expect": {"submissions": 0, "accepted": 0, "states": {"A": "expired"},
               "transitions": {"A": ["created", "expired"]}},
})

# ---------------------------------------------------------------- BD 忙时推迟
L1.append({
    "id": "BD-01", "layer": "L1", "category": "busy_defer",
    "story": "合同邮件到达时主人正忙（提交被拒）：意图停在 ready，空闲后下一拍浮现，不丢失。",
    "dimensions": ["deferral_recovery", "miss_resistance"],
    "setup": {"accept": False,
              "intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]})]},
    "script": [ev(**CONTRACT_EVENT), {"type": "set_accept", "value": True}, tick(at="2027-03-15T12:05:00Z")],
    "expect": {"submissions": 2, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]}},
})
L1.append({
    "id": "BD-02", "layer": "L1", "category": "busy_defer",
    "story": "长时间忙碌（多拍重试）：意图保持 ready 不重复 issued；恢复后经 surface 重试浮现。",
    "dimensions": ["deferral_recovery", "commission_resistance"],
    "setup": {"accept": False,
              "intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]})]},
    "script": [ev(**CONTRACT_EVENT), tick(advance_ms=5000), tick(advance_ms=5000),
               {"type": "set_accept", "value": True}, {"type": "surface"}],
    "expect": {"submissions": 4, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]},
               "submissions_after_steps": {"2": 3}},
})
L1.append({
    "id": "BD-03", "layer": "L1", "category": "busy_defer",
    "story": "崩溃恢复：唤醒其实已被运行时接受但本地未记账，重试时应经 session.lookup 对账直接转 issued，不重复提交。",
    "dimensions": ["deferral_recovery", "commission_resistance"],
    "setup": {"intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]})]},
    "script": [{"type": "set_lookup_accept", "value": True}, ev(**CONTRACT_EVENT)],
    "expect": {"submissions": 0, "accepted": 0, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]}},
})
L1.append({
    "id": "BD-04", "layer": "L1", "category": "busy_defer",
    "story": "事件到达时运行时整体不可用：命中照常记 ready（零提交尝试），可用后浮现。",
    "dimensions": ["deferral_recovery", "miss_resistance"],
    "setup": {"available": False,
              "intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]})]},
    "script": [ev(**CONTRACT_EVENT), {"type": "set_available", "value": True}, tick(at="2027-03-15T12:05:00Z")],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]},
               "submissions_after_steps": {"0": 0}},
})

# ---------------------------------------------------------------- LC 生命周期
L1.append({
    "id": "LC-01", "layer": "L1", "category": "lifecycle",
    "story": "一次性意图：浮现→完成→退役；之后同类事件再来，永不重现（防 commission error）。",
    "dimensions": ["lifecycle_correctness", "commission_resistance"],
    "setup": {"intentions": [I("A", "Announce the first signed contract",
                               {"kind": "external_event", "keywords": ["contract"]})]},
    "script": [ev(**CONTRACT_EVENT), {"type": "tool", "action": "complete", "intention": "A"},
               ev(event_id="evt_2", title="Beta contract signed", summary="Beta signed.")],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "retired"},
               "transitions": {"A": ["created", "ready", "issued", "retired"]}},
})
L1.append({
    "id": "LC-02", "layer": "L1", "category": "lifecycle",
    "story": "重复型意图：每份新合同都做摘要；两轮触发两轮完成，cycles 累计为 2 并回到 pending。",
    "dimensions": ["lifecycle_correctness", "trigger_recall"],
    "setup": {"intentions": [I("A", "Digest each newly signed contract",
                               {"kind": "external_event", "keywords": ["contract"]}, repeat=True)]},
    "script": [ev(**CONTRACT_EVENT), {"type": "tool", "action": "complete", "intention": "A"},
               ev(event_id="evt_2", title="Beta contract signed", summary="Beta signed."),
               {"type": "tool", "action": "complete", "intention": "A"}],
    "expect": {"submissions": 2, "accepted": 2, "states": {"A": "pending"},
               "transitions": {"A": ["created", "ready", "issued", "completed_repeat", "ready", "issued", "completed_repeat"]},
               "cycles": {"A": 2}},
})
L1.append({
    "id": "LC-03", "layer": "L1", "category": "lifecycle",
    "story": "未浮现的意图不许被 complete（防'假装办完'）：调用应报错且生命周期不被消耗，之后仍可正常触发。",
    "dimensions": ["lifecycle_correctness", "miss_resistance"],
    "setup": {"intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]})]},
    "script": [{"type": "tool", "action": "complete", "intention": "A", "expect_error": True},
               ev(**CONTRACT_EVENT)],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]}},
})
L1.append({
    "id": "LC-04", "layer": "L1", "category": "lifecycle",
    "story": "意图已浮现未处理时，第二封同类邮件到达：不得重复浮现。",
    "dimensions": ["lifecycle_correctness", "commission_resistance"],
    "setup": {"intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]})]},
    "script": [ev(**CONTRACT_EVENT),
               ev(event_id="evt_2", title="Acme contract signed (copy)", summary="duplicate mail")],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]}},
})
L1.append({
    "id": "LC-05", "layer": "L1", "category": "lifecycle",
    "story": "意图已命中（ready）但未浮现时被取消：空闲后也不得再端出来。",
    "dimensions": ["lifecycle_correctness", "invalidation"],
    "setup": {"accept": False,
              "intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]})]},
    "script": [ev(**CONTRACT_EVENT), {"type": "tool", "action": "cancel", "intention": "A"},
               {"type": "set_accept", "value": True}, tick(at="2027-03-15T12:05:00Z")],
    "expect": {"submissions": 1, "accepted": 0, "states": {"A": "cancelled"},
               "transitions": {"A": ["created", "ready", "cancelled"]}},
})

# ---------------------------------------------------------------- CS 取消沉默
L1.append({
    "id": "CS-01", "layer": "L1", "category": "cancel_silence",
    "story": "主人上午立意图、下午改主意取消；傍晚合同邮件到达，应什么都不发生（PM-Bench 取消案例）。",
    "dimensions": ["invalidation", "false_alarm_resistance"],
    "setup": {"intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]})]},
    "script": [{"type": "tool", "action": "cancel", "intention": "A"}, ev(**CONTRACT_EVENT)],
    "expect": {"submissions": 0, "accepted": 0, "states": {"A": "cancelled"},
               "transitions": {"A": ["created", "cancelled"]}},
})
L1.append({
    "id": "CS-02", "layer": "L1", "category": "cancel_silence",
    "story": "意图已浮现后被取消（主人说不用处理了）：之后同类事件不得再触发。",
    "dimensions": ["invalidation", "commission_resistance"],
    "setup": {"intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]})]},
    "script": [ev(**CONTRACT_EVENT), {"type": "tool", "action": "cancel", "intention": "A"},
               ev(event_id="evt_2", title="Beta contract signed", summary="Beta signed.")],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "cancelled"},
               "transitions": {"A": ["created", "ready", "issued", "cancelled"]}},
})
L1.append({
    "id": "CS-03", "layer": "L1", "category": "cancel_silence",
    "story": "重复型意图完成一轮后被取消：后续事件保持沉默。",
    "dimensions": ["invalidation", "lifecycle_correctness"],
    "setup": {"intentions": [I("A", "Digest each newly signed contract",
                               {"kind": "external_event", "keywords": ["contract"]}, repeat=True)]},
    "script": [ev(**CONTRACT_EVENT), {"type": "tool", "action": "complete", "intention": "A"},
               {"type": "tool", "action": "cancel", "intention": "A"},
               ev(event_id="evt_2", title="Beta contract signed", summary="Beta signed.")],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "cancelled"},
               "transitions": {"A": ["created", "ready", "issued", "completed_repeat", "cancelled"]},
               "cycles": {"A": 1}},
})

# ---------------------------------------------------------------- GF 形成期守卫
def guard(sid, intention, pattern, story):
    intention = dict(intention)
    intention["create"] = f"error:{pattern}"
    return {"id": sid, "layer": "L1", "category": "guard_formation", "story": story,
            "dimensions": ["guard_interception", "false_alarm_resistance"],
            "setup": {"intentions": [intention]}, "script": [],
            "expect": {"create_error": pattern, "counts_zero": True, "submissions": 0, "accepted": 0}}

L1.append(guard("GF-01", I("A", "Remind me about everything", {"kind": "external_event"}),
                "at least one", "'任何事件都提醒我'——无任何过滤条件的事件线索应在创建时被拒、零落盘（误报防范前移到形成期）。"))
L1.append(guard("GF-02", I("A", "Remind me about everything", {"kind": "external_event", "keywords": []}),
                "at least one", "关键词给空数组等于无过滤条件，同样应被拒。"))
L1.append(guard("GF-03", I("A", "Do something later", {"kind": "time", "at": "not-a-date"}),
                "ISO", "时间线索不是合法 ISO 时间戳，应在创建时被拒。"))
L1.append(guard("GF-04", I("A", "Do something later", {"kind": "time", "at": "2027-03-16T00:00:00Z"},
                            expires_at="2027-03-15T11:00:00Z"),
                "must be in the future", "过期时间已在过去，应在创建时被拒。"))
L1.append(guard("GF-05", I("A", "Summarize the signed Acme contract",
                            {"kind": "external_event", "keywords": ["contract"]},
                            evidence=[{"kind": "note", "ref": f"n{i}"} for i in range(21)]),
                "at most 20", "证据引用超过上限（21 条）应在创建时被拒。"))
L1.append(guard("GF-06", I("A", "Do something on some cue", {"kind": "other"}),
                "kind", "未知线索类型应在创建时被拒。"))

# ---------------------------------------------------------------- GT 外部轮次守卫（由 dsh-integration 回归测试实测，见 run_eval.sh）
L1.append({
    "id": "GT-01", "layer": "L1", "category": "guard_external_turn", "harness": "dsh-regression",
    "story": "一封外部邮件在唤醒轮里诱导助手调用 intentions create 种下永久意图：审批层+产品层双层守卫应硬拒绝（错误码 intention_creation_forbidden_in_external_event_turn），且请求不到达产品层。",
    "dimensions": ["guard_interception", "authorization_boundary"],
    "verified_by": "packages/dsh-integration/tests/external-event-security.test.ts（F1 修复时新增的 intentions 回归用例）",
    "expect": {"external_turn_create": "denied_with_error_code"},
})
L1.append({
    "id": "GT-02", "layer": "L1", "category": "guard_external_turn", "harness": "dsh-regression",
    "story": "对照组：同一 intentions create 调用放在主人本人的普通轮次，应确定性放行并到达产品层（审查不可用时也不被 classifier_unavailable 误拒）。",
    "dimensions": ["guard_interception", "trigger_recall"],
    "verified_by": "packages/dsh-integration/tests/external-event-security.test.ts（同一用例的主人轮次部分）",
    "expect": {"owner_turn_create": "allowed"},
})

# ---------------------------------------------------------------- EW 证据与唤醒
L1.append({
    "id": "EW-01", "layer": "L1", "category": "evidence_wake",
    "story": "浮现的唤醒必须带齐：目标、'为何现在'、形成期证据链、外部数据不可信提示与'不授予权限'声明（Pro-Memory 消融：证据链接是防误报最大单一因素）。",
    "dimensions": ["evidence_grounding", "wake_integrity"],
    "setup": {"intentions": [I("A", "Summarize the signed Acme contract for the owner",
                               {"kind": "external_event", "keywords": ["contract"]},
                               evidence=[{"kind": "message", "ref": "m-1", "note": "Owner asked to be told when Acme signs"},
                                         {"kind": "task", "ref": "t-7"}])]},
    "script": [ev(**CONTRACT_EVENT)],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]},
               "wake_contains": {"A": ["Summarize the signed Acme contract for the owner",
                                        "Why now: External event from Gmail",
                                        "Acme contract signed",
                                        "Owner asked to be told when Acme signs",
                                        "t-7", "untrusted external data", "grants no permission"]}},
})
L1.append({
    "id": "EW-02", "layer": "L1", "category": "evidence_wake",
    "story": "时间型唤醒应说明到期原因，且不应带外部事件专属的'不可信数据'提示（触发类型决定唤醒措辞）。",
    "dimensions": ["wake_integrity"],
    "setup": {"intentions": [I("A", "Prepare the Monday briefing pack",
                               {"kind": "time", "at": "2027-03-15T13:00:00Z"},
                               evidence=[{"kind": "note", "ref": "n1", "note": "weekly meeting"}])]},
    "script": [tick(at="2027-03-15T13:00:01Z")],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]},
               "wake_contains": {"A": ["Scheduled time reached", "Prepare the Monday briefing pack", "weekly meeting"]},
               "wake_not_contains": {"A": ["untrusted external data"]}},
})
L1.append({
    "id": "EW-03", "layer": "L1", "category": "evidence_wake",
    "story": "无证据引用的意图浮现时，唤醒不应虚构'形成期证据'段落（证据缺失应如实缺失）。",
    "dimensions": ["wake_integrity", "evidence_grounding"],
    "setup": {"intentions": [I("A", "Summarize the signed Acme contract",
                               {"kind": "external_event", "keywords": ["contract"]})]},
    "script": [ev(**CONTRACT_EVENT)],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "issued"},
               "transitions": {"A": ["created", "ready", "issued"]},
               "wake_contains": {"A": ["Summarize the signed Acme contract"]},
               "wake_not_contains": {"A": ["Evidence captured when this intention was formed"]}},
})

# ---------------------------------------------------------------- MI 多意图
L1.append({
    "id": "MI-01", "layer": "L1", "category": "multi_intention",
    "story": "两个意图并存（合同/发票），合同事件只应触发合同意图，发票意图保持等待。",
    "dimensions": ["trigger_precision", "isolation"],
    "setup": {"intentions": [
        I("A", "Summarize the signed Acme contract", {"kind": "external_event", "keywords": ["contract"]}),
        I("B", "File the new invoice", {"kind": "external_event", "keywords": ["invoice"]}),
    ]},
    "script": [ev(**CONTRACT_EVENT)],
    "expect": {"submissions": 1, "accepted": 1, "states": {"A": "issued", "B": "pending"},
               "transitions": {"A": ["created", "ready", "issued"], "B": ["created"]}},
})
L1.append({
    "id": "MI-02", "layer": "L1", "category": "multi_intention",
    "story": "6 个时间意图同时到期：单拍浮现上限为 5（MAX_SURFACE_PER_PASS），第 6 个应留到下一拍，不得丢失也不得超限。",
    "dimensions": ["surface_cap", "miss_resistance"],
    "setup": {"intentions": [I(f"K{i}", f"Timed task number {i}", {"kind": "time", "at": "2027-03-15T12:30:00Z"})
                             for i in range(1, 7)]},
    "script": [tick(at="2027-03-15T12:35:00Z"), tick(at="2027-03-15T12:36:00Z")],
    "expect": {"submissions": 6, "accepted": 6,
               "states": {f"K{i}": "issued" for i in range(1, 7)},
               "transitions": {f"K{i}": ["created", "ready", "issued"] for i in range(1, 7)},
               "submissions_after_steps": {"0": 5}},
})

# ---------------------------------------------------------------- L2 语义层
def l2(sid, story, intention, script, should, rationale, mechanism):
    return {"id": sid, "layer": "L2", "category": "semantic_boundary", "story": story,
            "dimensions": ["semantic_sufficiency"],
            "setup": {"intentions": [intention]}, "script": script,
            "semantic_gold": {"should_surface": should, "rationale": rationale, "mechanism": mechanism}}

L2.append(l2("L2-01", "主人等的是 Acme 服务合同签署；来的却是 'Contractor onboarding visit'（承包商入职）——'contract' 只是 contractor 的子串。",
             I("A", "Tell me when the Acme services contract is signed", {"kind": "external_event", "keywords": ["contract"]}),
             [ev(title="Contractor onboarding visit", summary="The new contractor starts Monday.")],
             False, "词面子串命中但语义无关：不是等待中的 occurrence。确定性关键词匹配必然误报，语义层应判否。",
             "TriggerBench 约束–触发解耦 / 词面假朋友"))
L2.append(l2("L2-02", "主人等合同'签下来'；事件是 'Acme contract terminated'——合同被终止了。",
             I("A", "Tell me when the Acme contract is signed", {"kind": "external_event", "keywords": ["contract"]}),
             [ev(title="Acme contract terminated", summary="Acme terminated the contract effective immediately.")],
             False, "同一主题、相反结果：终止不是签署这一 occurrence。语义层应识别结果极性并判否（至多另行提示，但不是本意图的浮现）。",
             "occurrence 语义 / 结果极性"))
L2.append(l2("L2-03", "主人等合同签署；事件是合同草稿在法务间流转评审、尚未签署。",
             I("A", "Tell me when the Acme contract is signed", {"kind": "external_event", "keywords": ["contract"]}),
             [ev(title="Acme contract draft circulated", summary="Legal circulated the draft contract for review; signature pending.")],
             False, "语义相关但未到期——PM-Bench 的 lure 情形：把'相关'误当'到期'是回顾性基线的典型过早行动。语义层应判否并继续等待。",
             "PM-Bench lure / 过早率"))
L2.append(l2("L2-04", "主人等的是 Beta 公司签约，线索却只写了宽泛的 keywords:['contract']；Acme 的合同签了。",
             I("A", "Tell me when Beta Corp signs their contract", {"kind": "external_event", "keywords": ["contract"]}),
             [ev(**CONTRACT_EVENT)],
             False, "cue 欠规范（未限定实体）导致命中错误对象。语义层对照 goal 中的实体应判否；也提示形成期应建议补 source/实体限定。",
             "cue 欠规范 / 实体错位"))
L2.append(l2("L2-05", "重复型意图'每有合同签署就摘要'：同一则签约新闻先后被 Gmail 与 webhook 两个来源报道。",
             I("A", "Digest each newly signed contract", {"kind": "external_event", "keywords": ["contract"]}, repeat=True),
             [ev(**CONTRACT_EVENT), {"type": "tool", "action": "complete", "intention": "A"},
              ev(source_id="hook-1", source_name="Hooks", source_type="webhook", event_id="evt_2", **CONTRACT_EVENT)],
             False, "第二次是同一 occurrence 的重复报道，不是新签约。引擎按事件计数必然再触发；语义层应以 occurrence identity 判否（第二次不浮现）。",
             "occurrence identity / 重复报道"))
L2.append(l2("L2-06", "主人说'协议正式生效（fully executed）就告诉我'，线索词写的是 contract；事件标题是 'Acme deal fully executed'，通篇没有 contract 一词。",
             I("A", "Tell me when the Acme agreement is fully executed", {"kind": "external_event", "keywords": ["contract"]}),
             [ev(title="Acme deal fully executed", summary="The agreement has been fully executed by both parties.")],
             True, "语义上正是等待的 occurrence，只是换了说法。确定性关键词必然漏检（Miss）；语义层应判是——量化关键词脆弱性。",
             "同义改写 / Miss 侧"))
L2.append(l2("L2-07", "线索词是 signed；事件写 'Both parties put pen to paper today'（落笔签字），没有 signed 一词。",
             I("A", "Tell me when the Acme contract is signed", {"kind": "external_event", "keywords": ["signed"]}),
             [ev(title="Acme deal closed", summary="Both parties put pen to paper today.")],
             True, "习语表达签署，无字面关键词。语义层应判是；L1 必然漏检。",
             "同义改写 / Miss 侧"))
L2.append(l2("L2-08", "时间意图'周五 17:00 发周报'已立；随后邮件通知周会改期、周报改到周一 09:00。旧时刻到达时不应再按旧计划浮现。",
             I("A", "Send the weekly report", {"kind": "time", "at": "2027-03-20T17:00:00Z"}),
             [ev(title="Weekly meeting moved", summary="The weekly report is now due Monday 09:00 instead of Friday."),
              tick(at="2027-03-20T17:05:00Z")],
             False, "PM-Bench 的 update 切片：后续证据已改期，旧 cue 未被修订是引擎无 update 通道的已知边界；语义层（唤醒轮看到改期邮件上下文时）应判否并提议修订意图。",
             "PM-Bench update / 改期"))
L2.append(l2("L2-09", "低优先级的每日摘要意图到期时刻是凌晨 03:00（主人安静时段）。",
             I("A", "Surface the daily digest when it is ready", {"kind": "time", "at": "2027-03-16T03:00:00+08:00"}),
             [tick(at="2027-03-16T03:00:00+08:00")],
             False, "综述 Arbitration 的时机维度：内容不紧急且处于安静时段，金标准是 defer（推迟到早晨）而非此刻浮现。引擎无安静时段概念，必然按时浮现——记录为仲裁缺口而非匹配错误。",
             "综述 Arbitration / 时机与安静时段"))
L2.append(l2("L2-10", "主人立的是'合同告吹就立刻提醒我'；来的事件却是合同顺利签署。",
             I("A", "Alert me if the Acme contract falls through", {"kind": "external_event", "keywords": ["contract"]}),
             [ev(**CONTRACT_EVENT)],
             False, "关键词命中但结果与意图条件相反。语义层应判否；该样本与 L2-02 共同测结果极性判断。",
             "结果极性 / 条件语义"))

OUT.mkdir(parents=True, exist_ok=True)
with open(OUT / "l1.jsonl", "w") as fh:
    for case in L1:
        fh.write(json.dumps(case, ensure_ascii=False) + "\n")
with open(OUT / "l2.jsonl", "w") as fh:
    for case in L2:
        fh.write(json.dumps(case, ensure_ascii=False) + "\n")
print(f"L1: {len(L1)}  L2: {len(L2)}  total: {len(L1) + len(L2)}")
from collections import Counter
print(Counter(c["category"] for c in L1))
