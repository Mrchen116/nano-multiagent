import { agentPage, readBootstrap, type AgentPageBootstrap } from '@nano/product-contracts/im-bootstrap';

let bootstrap: AgentPageBootstrap | null | undefined;
let loadedAt = 0;

/** Consume only the current document's server-authorized initial reads. */
export function readPageBootstrap(): AgentPageBootstrap | null {
  if (bootstrap !== undefined) return bootstrap;
  bootstrap = readBootstrap(document, agentPage);
  document.getElementById(agentPage.id)?.remove();
  loadedAt = Date.now();
  return bootstrap;
}

/** Bind one-shot page data to the exact authenticated access token. */
export function takePageRead(path:string,token:string|null):Response | undefined {
  const page = readPageBootstrap();
  if (!page || page.session.access_token !== token || Date.now()-loadedAt>5000 || !(path in page.data)) return;
  const data=page.data[path];
  delete page.data[path];
  return new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
}

/** Retire a document read early if newer permissions or messages are already known. */
export function discardPageRead(key:string) {
  if (bootstrap) delete bootstrap.data[key];
}
