import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { controlHttp } from '../../../../../packages/product-contracts/src/im-control-http.js';
import { identityHttp } from '../../../../../packages/product-contracts/src/im-identity-http.js';
import { chatRelayHttp } from '../../../../../packages/product-contracts/src/im-chat-http.js';

const client = resolve(import.meta.dirname, '../../NanoIM/Client');
const user = identityHttp.me.response.parse({
  id:'person', username:'reader', display_name:'Reader', owner_id:'person', locale:'en',
  default_entry_node_id:null, owned_node_ids:[], created_at:'2026-01-01', membership_status:'active', team_role:'member', is_company_admin:false,
});
const program = identityHttp.login.session.program.parse({ access_token:'a',refresh_token:'r',user });
const browser = identityHttp.login.session.browser.parse({ access_token:'a',user });
const permission = chatRelayHttp.permission.response.parse({status:'submitted', request_id:'fixture',decision:'allow'});
const workers = controlHttp.refreshWorkers.response.parse({node_id:'node1',worker_runtimes:[{
  runtime:'dsh',enabled:true,available:true,resolved_path:null,detail:'Ready',model_probe_status:'unprobed',
  default_model:null,models:[],checked_at:null,
}]});
const settings = controlHttp.updateRuntimeSettings.response.parse({...workers,tool_approval_model:null});
const unread = chatRelayHttp.unreadThreads.response.parse({unread_threads:[{
  root_message_id:'root-thread', unread_count:2,
  root_created_at:'2026-12-01T10:00:00Z', latest_reply_at:'2026-12-01T10:01:00Z',
}]});
const directory = mkdtempSync(join(tmpdir(), 'nano-ios-projections-'));
try {
  const binary = join(directory, 'check');
  copyFileSync(resolve(client, '../Resources/NativeHTTPValidation.js'), join(directory, 'NativeHTTPValidation.js'));
  const sources = ['GeneratedContracts.swift','IMHTTPRoute.swift','IMNativeValidator.swift','JSONValue.swift','IMAuthModels.swift'].map(f => join(client, f));
  sources.push(resolve(client, '../Features/Chat/UnreadThreadsResponse.swift'));
  sources.push(resolve(client, '../Features/Agents/WorkerRuntimeCatalog.swift'));
  if (process.platform === 'darwin') execFileSync('xcrun',['--sdk','macosx','swiftc',...sources,join(import.meta.dirname,'NativeHTTPFixture.swift'),'-o',binary], {stdio:'inherit'});
  else execFileSync('swiftc',[...sources,join(import.meta.dirname,'NativeHTTPFixture.swift'),'-o',binary], {stdio:'inherit'});
  const output = JSON.parse(execFileSync(binary,[],{input:JSON.stringify({program,browser,permission,workers,settings,unread}),encoding:'utf8'}));
  identityHttp.login.body.parse(output.login);
  identityHttp.register.body.parse(output.register);
  identityHttp.refresh.programBody.parse(output.refresh);
  console.log('Swift HTTP projection, program session and credential fixtures passed');
} finally { rmSync(directory, {recursive:true,force:true}); }
