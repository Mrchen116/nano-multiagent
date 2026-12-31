import { submitOwnerText } from './helpers/native-session.js';
import { workDescendants } from './helpers/work-history.js';
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { deriveTurnTokenUsage } from "@deepseek-ai/dsh-token-meter/client";
import { outputTokens } from "../src/workflow/budget.js";
import { nativeRuntimeHome } from "./helpers/native-runtime-home.js";
import { prepareProfile, RuntimeClient } from "../lib/client.js";
import { registerNoopTaskHosts } from "./helpers/noop-task-hosts.js";

const until = (fn: () => unknown, options = {}) =>
  expect.poll(fn, { timeout: 10000, ...options });

it("executes native JavaScript and children, recovers durable prefixes, and keeps shared budget ownership", async () => {
  const { home, startClient, removeHome } = await nativeRuntimeHome("nano-workflow-");
  let client: RuntimeClient | undefined;
  let logs = "";
  const meta = {
    name: "acceptance",
    description: "Native workflow acceptance",
  };
  const script = `await phase('work'); const values = await pipeline(['A','B'], (value,item,index)=>agent('WF_CHILD_'+item,{label:item,schema:{type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false}}), (value,item,index)=>agent('WF_CHILD_'+value.text+'_next')); await log('finished'); return {values,spent:await budget.spent(),remaining:await budget.remaining()};`;
  try {
    await writeFile(
      join(home, "fixture.mjs"),
      `import {appendFile} from 'node:fs/promises';
export const name='workflow-fixture'; export const inject=['llm','sessionPersistence','subagents','sessions'];
export async function apply(ctx) {
 const open=ctx.sessionPersistence.open.bind(ctx.sessionPersistence);
 ctx.sessionPersistence.open=async(...args)=>{const handle=await open(...args);if(!handle)return handle;const read=handle.read.bind(handle);handle.read=async(...range)=>{const result=await read(...range);await appendFile(process.env.DSH_HOME+'/body-reads.jsonl',JSON.stringify({id:handle.id,offset:range[0]??0,events:result.events.length})+'\\n');return result;};return handle;};
 if(process.env.NANO_FIXTURE_APPEND_CHILD){const h=await ctx.sessionPersistence.open(process.env.NANO_FIXTURE_APPEND_CHILD,'write');const r=await h.read();await h.append(Array.from({length:260},(_,i)=>({seq:r.events.length+i,time:Date.now(),type:'fixture/work-gap',ignorable:true,data:{}})));await h.flush();await h.close();}
 if(process.env.NANO_FIXTURE_PAUSE_ATTEMPT){
   const start=ctx.subagents.startActivation.bind(ctx.subagents);
   ctx.subagents.startActivation=async(...args)=>{
     const run=await start(...args);
     if(args[0].parent.id==='workflow-crash'){
       if(!await ctx.sessions.flush(args[0].parent.session))throw Error('fixture cannot flush parent catalog');
       await appendFile(process.env.DSH_HOME+'/before-attempt.jsonl',JSON.stringify({id:run.childId})+'\\n');
       await new Promise(()=>{});
     }
     return run;
   };
 }
 const seen=new Set();
 ctx.on('llm/stream',async function*(o) {
   const input=o.messages.findLast(m=>m.role==='user'&&m.content.some(c=>c.type==='text'&&(c.text.startsWith('WF_CHILD_')||c.text==='launch')));
   const saved=o.messages.findLast(m=>m.source?.kind==='nano-workflow-invocation');
   if(saved&&!seen.has(saved.id)){seen.add(saved.id);const args=JSON.parse(saved.content[0].text.match(/with (.*)\\. Preserve/)[1]);yield {type:'block-end',index:0,block:{type:'tool-call',id:saved.id+'-launch',name:'workflow',arguments:JSON.stringify(args)}};yield{type:'finish',reason:{kind:'tool-calls'}};return;}
   const text=input?.content.find(c=>c.type==='text'&&(c.text.startsWith('WF_CHILD_')||c.text==='launch'))?.text||'';
   if(text.startsWith('WF_CHILD_')) {
     await appendFile(process.env.DSH_HOME+'/children.jsonl',JSON.stringify({text,provider:o.provider,model:o.model,tools:o.tools?.map(t=>t.name)})+'\\n');
     if(o.tools?.some(tool=>tool.name==='structured_output')){
       const call=(index,name,args)=>({type:'block-end',index,block:{type:'tool-call',id:input.id+'-wf-'+index,name,arguments:JSON.stringify(args)}});
       yield call(0,'structured_output',{text:123});
       yield call(1,'structured_output',{text:text.slice(9)});
       yield call(2,'structured_output',{text:'must not overwrite'});
       yield call(3,'read',{file_path:process.env.DSH_HOME+'/fixture.mjs'});
     } else yield {type:'block-end',index:0,block:{type:'text',text:text.slice(9)}};
     yield {type:'usage',usage:{inputTokens:0,outputTokens:3,cacheReadTokens:0,cacheWriteTokens:0}};
     yield {type:'finish',reason:{kind:o.tools?.some(tool=>tool.name==='structured_output')?'tool-calls':'stop'}}; return;
   }
   if(text==='launch'&&!seen.has(input.id)) { seen.add(input.id); yield {type:'block-end',index:0,block:{type:'tool-call',id:'workflow-call',name:'workflow',arguments:JSON.stringify({script:${JSON.stringify(script)},meta:${JSON.stringify(meta)}})}}; yield {type:'usage',usage:{inputTokens:0,outputTokens:2,cacheReadTokens:0,cacheWriteTokens:0}}; yield {type:'finish',reason:{kind:'tool-calls'}}; return; }
   if(text==='launch'&&!seen.has('read')){seen.add('read');yield {type:'block-end',index:0,block:{type:'tool-call',id:'workflow-read',name:'workflow',arguments:JSON.stringify({action:'read'})}};yield{type:'usage',usage:{inputTokens:0,outputTokens:0,cacheReadTokens:0,cacheWriteTokens:0}};yield{type:'finish',reason:{kind:'tool-calls'}};return;}
   yield {type:'block-end',index:0,block:{type:'text',text:'Started'}}; yield {type:'usage',usage:{inputTokens:0,outputTokens:1,cacheReadTokens:0,cacheWriteTokens:0}};yield {type:'finish',reason:{kind:'stop'}};
 });
}`,
    );
    await prepareProfile(home, [
      { insert: [{ id: "workflow-fixture", name: join(home, "fixture.mjs") }] },
    ]);
    const binding = {
      sessionId: "workflow",
      agentId: "a",
      revision: "1",
      ownerId: "owner",
      cwd: home,
    };
    const initialize = async (bindings: unknown[], appendChild?:string, pauseAttempt=false) => {
      client = startClient({
        env: { NANO_OWNER_CONFIG_ROOT: join(home, "owner"), ...(appendChild?{NANO_FIXTURE_APPEND_CHILD:appendChild}:{}), ...(pauseAttempt?{NANO_FIXTURE_PAUSE_ATTEMPT:"1"}:{}) },
        onLog: (text) => (logs += text),
      });
      registerNoopTaskHosts(client);
      await client.rpc.request("initialize", {
        protocol: 1,
        agents: [
          {
            agentId: "a",
            revision: "1",
            provider: "deepseek-official",
            model: "deepseek-flash",
            toolAllowlist: ["workflow", "read"],
            workflow: { outputTokenTarget: 100 },
          },
        ],
        bindings,
      });
    };
    await initialize([]);
    await client!.rpc.request("session.ensure", binding);
    await submitOwnerText(client!, "workflow", "launch", "launch");
    const read = () =>
      client!.rpc.request("workflow.read", {
        sessionId: "workflow",
      }) as Promise<any[]>;
    await until(async () => (await read())[0]?.state, { timeout: 15000 }).toBe(
      "completed",
    ).catch(async error=>{throw new Error(String(error)+"\nWorkflow state: "+JSON.stringify(await read()),{cause:error});});
    const parentObservation = (await client!.rpc.request("session.observe", {
      sessionId: "workflow",
    })) as { events: import("@deepseek-ai/dsh-session").SessionEvent[] };
    expect(parentObservation.events.find((event: any) => event.type === 'tool/result' && event.data.message.toolCallId === 'workflow-read')).toMatchObject({data:{message:{isError:false}}});
    const modelRead = parentObservation.events.find((event: any) => event.type === 'tool/result' && event.data.message.toolCallId === 'workflow-read') as any;
    const visibleRuns = JSON.parse(modelRead.data.message.content[0].text).runs;
    expect(visibleRuns[0].id).toMatch(/^wf_[a-f0-9]{8}$/);
    expect(visibleRuns[0]).not.toHaveProperty('parentSessionId');
    expect(visibleRuns[0]).not.toHaveProperty('budgetId');
    expect(visibleRuns[0]).not.toHaveProperty('inputIds');
    expect(visibleRuns[0]).not.toHaveProperty('workChildren');
    for (const call of visibleRuns[0].calls) {
      expect(call).not.toHaveProperty('key');
      for (const attempt of call.attempts) expect(attempt).not.toHaveProperty('id');
    }
    expect(
      deriveTurnTokenUsage(
        parentObservation.events.slice(
          parentObservation.events.findIndex(
            (event) => event.type === "turn/start",
          ),
          parentObservation.events.findIndex(
            (event) => event.type === "turn/end",
          ) + 1,
        ),
      )?.outputTokens,
    ).toBe(outputTokens(parentObservation.events));
    const first = (await read())[0]!;
    expect(first.result.value.values, JSON.stringify(first.calls)).toEqual(["A_next", "B_next"]);
    expect(first.calls).toHaveLength(4);
    expect(first.result.value.spent).toBe(15);
    const children = (await readFile(join(home, "children.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(children).toHaveLength(4);
    for (const child of children) {
      expect(child.model).toBe("deepseek-flash");
      expect(child.tools).not.toContain("workflow");
    }
    await until(async () => (await client!.rpc.request('session.observe',{sessionId:'workflow'})).status).toBe('idle');
    const rootCut=await client!.rpc.request('session.observe',{sessionId:'workflow'});
    const descendantCuts=await workDescendants(client!.rpc, {sessionId:'workflow'}) as any[];
    expect(descendantCuts.filter(item=>item.kind==='child')).toHaveLength(4);
    expect(descendantCuts.every(item=>item.workflowRunId===first.id)).toBe(true);
    for (const child of descendantCuts) {
      expect(child.toolLaunches).toEqual([expect.objectContaining({callId:'workflow-call', turn:expect.any(Number)})]);
    }
    const submissions = descendantCuts.map(child => child.events
      .filter((event:any) => event.type === 'tool/result' && event.data.message.toolCallId.includes('-wf-'))
      .map((event:any) => event.data.message)).filter(results => results.length);
    expect(submissions).toHaveLength(2);
    for (const results of submissions) {
      // Invalid output is repairable. Once valid, later tool calls in the same batch are blocked.
      expect(results.map((m:any) => m.isError)).toEqual([true, false, true, true]);
      for (const result of results.slice(2)) expect(JSON.stringify(result.content)).toContain('already submitted');
    }
    const cuts=[{id:'workflow',...rootCut},...descendantCuts.filter(item=>item.kind==='child')];
    const positions={sessionId:'workflow',cursors:Object.fromEntries(cuts.map(item=>[item.id,item.throughSeq])),modelVersions:Object.fromEntries(cuts.map(item=>[item.id,item.modelVersion]))};
    await client!.shutdown();
    client = undefined;
    await writeFile(join(home,'body-reads.jsonl'),'');
    await initialize([binding]);
    expect(await client!.rpc.request('session.work.check',{sessionId:'workflow',afterSeq:positions.cursors.workflow,modelVersion:positions.modelVersions.workflow})).toEqual({rootSettled:true});
    const unchanged=await workDescendants(client!.rpc, positions) as any[];
    expect(unchanged.filter(item=>item.kind==='child').every(item=>item.events.length===0)).toBe(true);
    const target=await client!.rpc.request('session.work.targets',{sessionId:'workflow',childId:descendantCuts[0].id});
    expect(target).toMatchObject({children:[{id:descendantCuts[0].id,parentId:'workflow',workflowRunId:first.id}]});
    expect(await readFile(join(home,'body-reads.jsonl'),'utf8')).toBe('');
    const historical = await client!.rpc.request('session.work.child', {sessionId:'workflow',childId:descendantCuts[0].id,
      afterSeq:positions.cursors[descendantCuts[0].id],launchHistoryCursor:0});
    expect(historical).toMatchObject({events:[], more:false, toolLaunches:descendantCuts[0].toolLaunches});
    await client!.shutdown();client=undefined;
    const changedChild=descendantCuts.find(item=>item.kind==='child')!.id;
    await initialize([binding],changedChild);
    // The fixture appended through the public write handle before measurement.
    await writeFile(join(home,'body-reads.jsonl'),'');
    const changed=await workDescendants(client!.rpc, positions) as any[];
    expect(changed.filter(item=>item.events?.length).map(item=>item.id)).toEqual([changedChild]);
    const page=await client!.rpc.request('session.work.child',{sessionId:'workflow',childId:changedChild,afterSeq:positions.cursors[changedChild]}) as import('@nano/product-contracts').RuntimeWorkPage;
    expect(page).toMatchObject({more:true,throughSeq:positions.cursors[changedChild]+256});
    expect(page.events).toHaveLength(256);
    expect(changed.find(item=>item.id===changedChild)?.events).toHaveLength(260);
    const bodyReads=(await readFile(join(home,'body-reads.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    expect(bodyReads.map(item=>item.id)).toEqual([changedChild]);
    expect(bodyReads[0].events).toBeGreaterThan(1);
    const replay = (await client!.rpc.request("workflow.control", {
      sessionId: "workflow",
      runId: first.id,
      action: "resume",
    })) as { runId: string };
    await until(
      async () => (await read()).find((r) => r.id === replay.runId)?.state,
      { timeout: 15000 },
    ).toBe("completed");
    const second = (await read()).find((r) => r.id === replay.runId)!;
    expect(second.calls.every((call: any) => call.replayed)).toBe(true);
    expect(
      (await readFile(join(home, "children.jsonl"), "utf8")).trim().split("\n"),
    ).toHaveLength(4);
    expect(second.result.value.values).toEqual(first.result.value.values);
    const saved = (await client!.rpc.request("session.command", {
      sessionId: "workflow",
      id: "save-workflow",
      action: "workflows",
      argument: first.id + " save personal saved-acceptance",
    })) as { text: string };
    expect(JSON.parse(saved.text).name).toBe("saved-acceptance");
    await submitOwnerText(client!, "workflow", "saved-invocation", '/saved-acceptance {"topic":"from slash"}');
    await until(
      async () =>
        (await read()).find((r) => r.meta.name === "saved-acceptance")?.state,
      { timeout: 15000 },
    ).toBe("completed");
    const invoked = (await read()).filter(
      (r) => r.meta.name === "saved-acceptance",
    );
    expect(invoked).toHaveLength(1);
    expect(invoked[0].args).toEqual({ topic: "from slash" });
    await until(async () => (await client!.rpc.request('session.observe',{sessionId:'workflow'})).status).toBe('idle');
    const grownRoot=await client!.rpc.request('session.observe',{sessionId:'workflow'});
    const grownChildren=(await workDescendants(client!.rpc, {sessionId:'workflow'}) as any[]).filter(item=>item.kind==='child');
    expect(grownChildren.length).toBeGreaterThan(descendantCuts.length);
    const grown=[{id:'workflow',...grownRoot},...grownChildren];
    await client!.shutdown();client=undefined;
    await writeFile(join(home,'body-reads.jsonl'),'');
    await initialize([binding]);
    const grownPositions={sessionId:'workflow',cursors:Object.fromEntries(grown.map(item=>[item.id,item.throughSeq])),modelVersions:Object.fromEntries(grown.map(item=>[item.id,item.modelVersion]))};
    expect(await client!.rpc.request('session.work.check',{sessionId:'workflow',afterSeq:grownPositions.cursors.workflow,modelVersion:grownPositions.modelVersions.workflow})).toEqual({rootSettled:true});
    await workDescendants(client!.rpc, grownPositions);
    expect(await readFile(join(home,'body-reads.jsonl'),'utf8')).toBe('');
    await client!.shutdown();
    client = undefined;
    const crashBinding={...binding,sessionId:'workflow-crash'};
    await initialize([],undefined,true);
    await client!.rpc.request('session.ensure',crashBinding);
    await submitOwnerText(client!, crashBinding.sessionId, 'launch-crash', 'launch');
    const marker=join(home,'before-attempt.jsonl');
    await until(async()=>!!(await readFile(marker,'utf8').catch(()=>''))).toBe(true);
    client!.process.kill('SIGKILL');await client!.exited;client=undefined;
    const childId=JSON.parse((await readFile(marker,'utf8')).split('\n')[0]).id;
    await initialize([crashBinding]);
    const crashCatalog=await client!.rpc.request('session.work.children',{sessionId:crashBinding.sessionId}) as import('@nano/product-contracts').RuntimeWorkCatalog;
    const [interrupted]=await client!.rpc.request('workflow.read',{sessionId:crashBinding.sessionId}) as any[];
    expect(interrupted.state).toBe('interrupted');
    expect(interrupted.calls.flatMap((call:any)=>call.attempts)).toEqual([]);
    expect(crashCatalog.children).toContainEqual(expect.objectContaining({id:childId,parentId:crashBinding.sessionId,workflowRunId:interrupted.id}));
  } catch (error) {
    const evidence = client
      ? await client.rpc
          .request("session.observe", { sessionId: "workflow" })
          .catch(() => null)
      : null;
    throw new Error(
      String(error) +
        "\n" +
        logs +
        "\n" +
        JSON.stringify(
          evidence?.events?.filter((event: any) =>
            [
              "agent/error",
              "turn/end",
              "tool/call",
              "tool/result",
              "error",
            ].includes(event.type),
          ),
        ),
      { cause: error },
    );
  } finally {
    await removeHome(client, 'SIGKILL');
  }
}, 40000);
