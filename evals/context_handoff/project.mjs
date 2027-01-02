// Replay the shipped CLI ledger and formatter without spawning a driver or calling a model.
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HostEventLedger, RuntimeHandoffStore, buildCliMainSystemPrompt, buildRuntimeContextXml
} from "@nano/cli-runtime";

import { json } from "node:stream/consumers";
const rows = await json(process.stdin);
// The current reminder is inline, outside the exported formatter. Fail on drift.
const source = readFileSync("packages/cli-runtime/src/runtime/cli-main-runtime.ts", "utf8");
const notice = source.match(/'(Treat historical messages[^']+)'/)?.[1];
if (!notice || !/exportHandoffSummary[^}]*recentConversationSummary\(sessionId, 7_500\)/.test(source))
  throw Error("Recheck baseline against this checkout before running it.");
const home = mkdtempSync(join(tmpdir(), "handoff-replay-"));
const ledger = new HostEventLedger(home);
const store = new RuntimeHandoffStore(home);
const text = value => [{type: "text", text: value}];
const agentId = "assistant";
const ownerId = "u_owner";
const prompts = new Map();

async function system(role) {
  if (!prompts.has(role)) {
    const config = {
      agentId, revision: "1", workspace: "/workspace", provider: "codexOAuth",
      mode: role === "single" ? "single_thread" : "global", executionMode: "native",
      mainRuntime: "codex", skillRoots: [],
      ...(role === "pa" ? {personal: {ownerId, bindingId: "pa", conversationId: "c_owner", epoch: 1}} : {})
    };
    const {prompt} = await buildCliMainSystemPrompt({
      config, runtime: "codex", agentHome: home, ownerId,
      enabledTools: ["inspect","run_command","save_file","send_message",...(role==="single"?[]:["inbox"])]
    });
    prompts.set(role, prompt.replaceAll(home, "/agent"));
  }
  return prompts.get(role);
}

async function project({id, role="single", history, target, prompt}) {
  const global = role !== "single";
  const conversationId = global ? "global:assistant" : "c_current";
  ledger.ensureSession({sessionId:id, agentId, ownerId, conversationId, mainRuntime:"claude",
    cwd:"/workspace", revision:"1"});
  const A = [];
  let turn = 0;
  const event = (type, data) => ledger.appendEvent(id, turn, type, data);
  for (const [kind, value, args, result] of history) {
    if (kind === "user") {
      turn++;
      event("user/message", {source:global ? {kind:"system",channel:"inbox"} : {kind:"human",channel:"web"}, content:text(value)});
      A.push({role:kind,content:value});
    } else if (kind === "assistant") {
      event("assistant/message", {message:{content:text(value)}});
      A.push({role:kind,content:value});
    } else if (kind === "tool") {
      const callId = "call_" + A.length;
      event("tool/call", {turn,callId,name:value,arguments:JSON.stringify(args)});
      event("tool/result", {turn,message:{toolCallId:callId, content:text(result)}});
      A.push({role:"assistant",content:[{type:"tool_use", id:callId, name:value, input:args}]},
        {role:"user",content:[{type:"tool_result",tool_use_id:callId, content:result}]});
    } else throw Error(kind);
  }
  const summary = ledger.recentConversationSummary(id, 7500);
  if (summary.trim()) store.save({agentId,conversationId,fromRuntime:"claude",toRuntime:"codex",content:summary});
  const snap = store.consume(agentId,conversationId);
  const current = global ? 'Inbox notification: '+JSON.stringify({sources:[{target,unread:1}]}) : prompt;
  const input = handoff => ({role:"user", content:buildRuntimeContextXml({
    generatedAtIso:"2026-12-29T00:00:00.000Z", inputSource:global?"inbox":"user",
    interactive:true, isExternalEvent:false, pendingItems:[],
    handoffSnapshot:handoff && {...handoff,scope:conversationId},extraNotes:handoff?[notice]:[]
  })+"\n\n"+current});
  A.push(input(null));
  return {id,snapshot:snap?.content??"",system:await system(role),A,B:[input(snap)],bytes:Buffer.byteLength(snap?.content??""),
    exportLimit:7500, notice:snap?notice:null};
}

try {
  for (const row of rows) console.log(JSON.stringify(await project(row)));
} finally {
  store.close();
  ledger.close();
  rmSync(home,{recursive:true});
}
