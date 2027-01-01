import {it,expect} from 'vitest';
import {paCoverage,paCoverageErrors} from '../../../scripts/contract-inventory/pa-coverage.js';

it('detects new, removed, repeated and unexplained operations',()=>{
 const entry={domain:'chat',operations:'post',permission:'D',test:'pa-operations',rationale:'Requested publication'};
 expect(paCoverageErrors([entry],{chat:{post:1}})).toEqual([]);
 for(const test of ['','missing-operation-test'])
   expect(paCoverageErrors([{...entry,test}],{chat:{post:1}})).toEqual(['missing PA verification chat.post']);
 expect(paCoverageErrors([entry],{chat:{create:1}})).toEqual(['duplicate or stale PA operation chat.post','unclassified PA operation chat.create']);
 expect(paCoverageErrors([entry,entry],{chat:{post:1}})).toHaveLength(1);
 expect(paCoverageErrors([{...entry,rationale:''}],{chat:{post:1}})).toHaveLength(1);
});

import {paBusinessCoverageErrors} from '../../../scripts/contract-inventory/pa-coverage.js';
import {z} from 'zod';

it('detects new fields or permission branches on an existing shared action',()=>{
 expect(paBusinessCoverageErrors()).toEqual([]);
 const schema=z.object({title:z.string(),is_muted:z.boolean(),is_pinned:z.boolean(),
   visibility:z.enum(['private','public','shared']),grant_history:z.boolean()});
 expect(paBusinessCoverageErrors({'chat.updateConversation':schema})).toEqual(expect.arrayContaining([
  'unclassified PA field chat.updateConversation.grant_history',
  'unclassified PA choice chat.updateConversation.visibility.shared',
 ]));
});

import {crewdenTool} from '../src/crewden-tool.js';
import {crewdenInput} from '../src/pa-operation.js';

it('exposes the same atomic operations on both engine catalogs and IM',()=>{
 const actions=crewdenTool.inputSchema.properties.action.enum;
 expect(actions).toEqual(crewdenInput.shape.action.options);
 expect(actions).not.toContain('resume');
});

it('keeps local UI preferences, the app updater and downloads on the client, without excluding shared operations',()=>{
 const permissions=new Map(paCoverage.flatMap(s=>s.operations.split(' ').map(name=>[s.domain+'.'+name,s.permission] as const)));
 for(const name of ['displayUpdatePrefs','sidebarUpdatePrefs','updaterCheck','updaterApply','updaterCancel',
   'updateNetworkProxy','attachmentCancel','sidebarRecentDelete','sidebarBrowserDownloadAction']){
   expect(permissions.get('desktop.'+name),name).toBe('H');
 }
 expect(permissions.get('media.transcribeAudio')).toBe('H');
 expect(permissions.get('media.capacity')).toBe('A');
 expect(permissions.get('media.readFile')).toBe('A');
 for(const key of ['chat.updateConversation','nodeUpdate.begin','media.uploadFile','desktop.localCloneSoloAgent','control.configure']){
   expect(permissions.get(key),key).toMatch(/[DC]/);
 }
});
