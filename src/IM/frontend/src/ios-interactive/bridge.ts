import {wkHandler, wkStatus, wkStatusFunction, wkOperations, decodeWKReply, type WKInput, type WKReply, type WKOperation} from '@nano/product-contracts/window-bridge';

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
  return decodeWKReply<K>(request,raw);
}
