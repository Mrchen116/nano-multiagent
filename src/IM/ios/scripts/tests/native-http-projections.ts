import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { identityHttp } from '../../../../../packages/product-contracts/src/im-identity-http.js';
import { chatRelayHttp } from '../../../../../packages/product-contracts/src/im-chat-http.js';

const client = resolve(import.meta.dirname, '../../NanoIM/Client');
const user = identityHttp.me.response.parse({
  id:'person', username:'reader', display_name:'Reader', owner_id:'person', locale:'en',
  default_entry_node_id:null, owned_node_ids:[], created_at:'2026-01-01', membership_status:'active', is_company_admin:false,
});
const program = identityHttp.login.session.program.parse({ access_token:'a',refresh_token:'r',user });
const browser = identityHttp.login.session.browser.parse({ access_token:'a',user });
const permission = chatRelayHttp.permission.response.parse({status:'submitted', request_id:'fixture',decision:'allow'});
const directory = mkdtempSync(join(tmpdir(), 'nano-ios-projections-'));
try {
  const binary = join(directory, 'check');
  const sources = ['GeneratedContracts.swift','IMHTTPRoute.swift','IMNativePacket.swift','IMAuthModels.swift'].map(f => join(client, f));
  if (process.platform === 'darwin') execFileSync('xcrun',['--sdk','macosx','swiftc',...sources,join(import.meta.dirname,'NativeHTTPFixture.swift'),'-o',binary], {stdio:'inherit'});
  else execFileSync('swiftc',[...sources,join(import.meta.dirname,'NativeHTTPFixture.swift'),'-o',binary], {stdio:'inherit'});
  const output = JSON.parse(execFileSync(binary,[],{input:JSON.stringify({program,browser,permission}),encoding:'utf8'}));
  identityHttp.login.body.parse(output.login);
  identityHttp.register.body.parse(output.register);
  identityHttp.refresh.programBody.parse(output.refresh);
  console.log('Swift HTTP projection, program session and credential fixtures passed');
} finally { rmSync(directory, {recursive:true,force:true}); }
