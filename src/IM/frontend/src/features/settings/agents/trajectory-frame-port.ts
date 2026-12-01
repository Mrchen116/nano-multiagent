import {viewerFragment, viewerRequest, viewerResult} from '@nano/product-contracts/window-bridge';

/** Give the opaque viewer one read port attached to its parent-owned authenticated socket. */
export function bindViewerPort(port: MessagePort, connected: () => boolean, send: (request: typeof viewerRequest._output) => void) {
  port.onmessage = ({data}) => {
    const decoded = viewerRequest.safeParse(data);
    if (!decoded.success) return;
    if (connected()) send(decoded.data);
    else sendViewerResponse(port,{type:'error',requestId:decoded.data.requestId,code:'trajectory_disconnected',message:'更新已中断'});
  };
  port.start();
}

export function sendViewerResponse(port: MessagePort, raw: unknown) {
  const fragment = (raw as {type?:unknown} | null)?.type === 'trajectory-fragment';
  const result = fragment ? viewerFragment.safeParse(raw) : viewerResult.safeParse(raw);
  if (result.success) port.postMessage(result.data);
}
