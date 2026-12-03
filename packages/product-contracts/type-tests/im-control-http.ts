import { channelHttp, controlHttp, settingsSections } from '../src/im-control-http.js';

controlHttp.nodeApproval.request('node', '/workspace');
settingsSections.usage.request('agent');
channelHttp.remove.request('agent', 'channel', 3);
// @ts-expect-error The workspace determines inherited approval rules.
controlHttp.nodeApproval.request('node');
// @ts-expect-error A channel deletion is conditional on the revision the manager saw.
channelHttp.remove.request('agent', 'channel');
// @ts-expect-error A file version, including explicit null for an absent file, is required.
controlHttp.saveRole.request({params:{agent_id:'agent'},body:{content:'new role'}});
// @ts-expect-error A PIN verification request needs both the setup identity and the PIN.
channelHttp.wechat.request({params:{agent_id:'agent'},body:{action:'verify_code',setup_id:'scan'}});
