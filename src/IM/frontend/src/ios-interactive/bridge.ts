import {wkHandler, wkStatus, wkStatusFunction, wkOperations, decodeWKReply, type WKInput, type WKReply, type WKOperation} from '@nano/product-contracts/window-bridge';
import {resourceHttp} from '@nano/product-contracts/im-service-http';

declare global {
  interface Window {
    webkit: {messageHandlers: {[wkHandler]: {postMessage(value: WKInput): Promise<unknown>}}};
    [wkStatusFunction](value: typeof wkStatus._output): void;
  }
}

/** Only native code owns authentication, persistence and conversation authority. */
export async function nativeRequest<K extends WKOperation>(request: {type:K} & WKInput<NoInfer<K>>): Promise<WKReply<K>> {
  const encoded = wkOperations[request.type].request.parse(request);
  const raw = await window.webkit.messageHandlers[wkHandler].postMessage(encoded);
  if (encoded.type === 'resource') {
    const path = new URL(encoded.path, 'http://im.invalid').pathname;
    const resource = Object.values(resourceHttp).find(op=>op.route.url===path);
    if (!resource) throw new Error('This resource is not connected');
    resource.response.parse(raw);
  }
  return decodeWKReply<K>(request,raw);
}
