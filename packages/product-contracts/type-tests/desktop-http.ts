import {desktopRequest} from '../src/desktop-http.js';

desktopRequest('internalReload');
desktopRequest('updaterCheck');
desktopRequest('updaterCheck', {manual:true});
desktopRequest('workspaceOpen', {agent_id:'a', path:'.', action:'reveal'});
// @ts-expect-error lifecycle requires a JSON command
desktopRequest('localLifecycle');
// @ts-expect-error an unrecognized lifecycle action is not a wire operation
desktopRequest('localLifecycle', {action:'reveal'});
// @ts-expect-error bodyless reload sends its reload token in the headers
desktopRequest('internalReload', {});
// @ts-expect-error the proxy forwards the requested URL and method dynamically
desktopRequest('imHttpProxy');
