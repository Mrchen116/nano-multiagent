import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';

/** DSH's browser /client export registers a factory on the window. Read names from that factory's actual result. */
export function browserModuleExports(file:string, id:string): Set<string> {
  const require = createRequire(file);
  type Factory = (resolve:(name:string)=>unknown) => Record<string,unknown>;
  const factories = new Map<string,Factory>();
  const dom = new JSDOM();
  const window = Object.assign(dom.window, {
    // A bundle can register several named chunks alongside its main entry.
    __ModuleLoader__:{load:({id,chunk,factory}:{id:string;chunk?:string;factory:Factory})=>
      factories.set(chunk ? id + '/' + chunk : id, factory)},
  });
  const context = {window,document:window.document, navigator:window.navigator, URL, TextEncoder, TextDecoder, setTimeout:window.setTimeout, clearTimeout:window.clearTimeout};
  const instantiate = (owner:string, key:string):Record<string,unknown> => {
    const factory = factories.get(key);
    if (!factory) throw new Error('Missing browser module registration: ' + key);
    return factory(name => name.startsWith('./') ? instantiate(owner, owner + '/' + name.slice(2)) : load(name));
  };
  const load = (name:string):unknown => {
    if (!name.endsWith('/client') || name === 'react-dom/client') return require(name);
    const key = name.slice(0,-7);
    if (!factories.has(key)) runInNewContext(readFileSync(require.resolve(name),'utf8'),context);
    return instantiate(key,key);
  };
  const styles = registerHooks({load(url,context,next) {
    if (url.endsWith('.css')) return {format:'commonjs',shortCircuit:true,source:''};
    return next(url,context);
  }});
  try {
    runInNewContext(readFileSync(file,'utf8'),context);
    return new Set(Object.keys(instantiate(id,id)));
  } finally { styles.deregister(); window.close(); }
}
