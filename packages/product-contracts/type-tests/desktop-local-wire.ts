import type {LocalAdminCommand, LocalAdminInput, LocalAdminOutput, LocalBridgeRequest, DesktopBootPayload} from '../src/desktop-local-wire.js';

({action:'restart', preserve_user_stopped:true}) satisfies LocalAdminInput<'lifecycle'>;
// @ts-expect-error the Node echo must carry the verified resolved path
({ok:true,is_directory:false}) satisfies LocalAdminOutput<'resolve-workspace'>;
// @ts-expect-error commands are not free-form strings
const unknown: LocalAdminCommand = 'disconnect-all';
// @ts-expect-error prepare needs the owner identity
({method:'local.trajectory.prepare',observerId:'o',agentId:'a',sessionId:'s'}) satisfies LocalBridgeRequest;
// @ts-expect-error a call has its own required id
({method:'local.trajectory.request',observerId:'o',request:{type:'call',method:'session/page'}}) satisfies LocalBridgeRequest;
// @ts-expect-error a boot context cannot omit the active origin
({contextEpoch:1,platform:'win32-x64'}) satisfies DesktopBootPayload;

({method:'local.runtime_settings.update', ownerId:'owner', worker_runtimes:['codex'], tool_approval_model:null}) satisfies LocalBridgeRequest;
// @ts-expect-error a worker refresh result carries the catalog as well as the legacy projection
({workers:[], delegated_to_daemon:true}) satisfies LocalAdminOutput<'refresh-workers'>;
// @ts-expect-error the daemon accepts known worker runtime ids
({method:'local.runtime_settings.update', ownerId:'owner', worker_runtimes:['new-runtime']}) satisfies LocalBridgeRequest;
