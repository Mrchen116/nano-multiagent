import type {RuntimePort} from '@nano/product-contracts';
import type {ControlInput, NotificationListener, ProductCallMethod, RuntimeNotificationFrame} from '@nano/product-contracts/runtime-rpc';

function runtimeContracts(port:RuntimePort, notify:NotificationListener) {
  const notice:RuntimeNotificationFrame={jsonrpc:'2.0',method:'runtime.workers.models.observed',params:{runtime:'codex',models:[{id:'m'}],defaultModel:'m'}};
  // @ts-expect-error A misspelled model discovery notice cannot be sent.
  notify('runtime.workers.models.observeed',notice.params);
  // @ts-expect-error Model discovery may only report CLI runtimes.
  notify('runtime.workers.models.observed',{runtime:'dsh',models:[],defaultModel:null});
  // @ts-expect-error A workerCatalog row must describe enabled state, model discovery and availability.
  port.request('runtime.workers.catalog.updated',{workerCatalog:[{runtime:'codex'}]});
  // @ts-expect-error Non-product initialization uses the same typed worker catalog.
  const initialize:ControlInput<'initialize'>={protocol:1,agents:[],bindings:[],workerCatalog:[{runtime:'codex',available:'yes'}]};
  // @ts-expect-error Nested product call spelling is part of the private protocol.
  const tool:ProductCallMethod='computer.cliam';
  return {notice,initialize,tool};
}
void runtimeContracts;
