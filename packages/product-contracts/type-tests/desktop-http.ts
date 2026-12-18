import {desktopRequest} from '../src/desktop-http.js';

desktopRequest('internalReload');
desktopRequest('updaterCheck');
desktopRequest('updaterCheck', {manual:true});
desktopRequest('workspaceOpen', {agent_id:'a', path:'.', action:'reveal'});
desktopRequest('attachmentSave', {context_epoch: 1, request_id: 'r', path: '/im/v1/conversations/c/images/i', file_name: 'a.jpg'});
desktopRequest('attachmentAction', {context_epoch: 1, download_id: 'd', action: 'open'});
// @ts-expect-error an arbitrary path cannot be opened by the attachment API
desktopRequest('attachmentAction', {context_epoch: 1, path: '/file', action: 'open'});
// @ts-expect-error cancellation must identify the active workspace generation
desktopRequest('attachmentCancel', {request_id: 'r'});
// @ts-expect-error lifecycle requires a JSON command
desktopRequest('localLifecycle');
// @ts-expect-error an unrecognized lifecycle action is not a wire operation
desktopRequest('localLifecycle', {action:'reveal'});
// @ts-expect-error bodyless reload sends its reload token in the headers
desktopRequest('internalReload', {});
// @ts-expect-error the proxy forwards the requested URL and method dynamically
desktopRequest('imHttpProxy');

const snapshot = desktopRequest('updater').response.parse({});
snapshot.current_version;
// @ts-expect-error the host context's fields cannot be promised by the updater
snapshot.im_origin;
const prepared = desktopRequest('trajectoryPrepare', {agent_id:'a', session_id:'s'}).response.parse({});
if (prepared.mode === 'local') prepared.ticket;
// @ts-expect-error a remote fallback has no local ticket
if (prepared.mode === 'remote') prepared.ticket;
