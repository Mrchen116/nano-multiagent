import {settingsHttp, nodeUpdateHttp} from '../src/im-settings-http.js';

nodeUpdateHttp.report.request({body:{node_id:'node',operation_id:'update',action:'poll'}});
nodeUpdateHttp.report.request({body:{node_id:'node',operation_id:'update',action:'progress',state:'downloading'}});
// @ts-expect-error A progress report must identify its new phase.
nodeUpdateHttp.report.request({body:{node_id:'node',operation_id:'update',action:'progress'}});
// @ts-expect-error Requesting installation requires the selected release hash.
nodeUpdateHttp.report.request({body:{node_id:'node',action:'request_install',request_id:'click',version:'1.2.3'}});
// @ts-expect-error An Agent change needs the reviewed lifecycle revision.
settingsHttp.changeLifecycle.request({params:{agent_id:'agent'},body:{enabled:false,request_id:'disable'}});
// @ts-expect-error Agent deletion must also pin the profile revision.
settingsHttp.deleteAgent.request({params:{agent_id:'agent'},body:{expected_revision:1,request_id:'delete'}});
// @ts-expect-error Skill migration needs its previously read profile version.
settingsHttp.migrateSkills.request({params:{agent_id:'agent'},body:{}});
