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
    __ModuleLoader__:{load:(plugin:{id:string;factory:Factory})=>factories.set(plugin.id,plugin.factory)},
  });
  const context = {window,document:window.document, navigator:window.navigator, URL, TextEncoder, TextDecoder};
  const load = (name:string):unknown => {
    if (!name.endsWith('/client') || name === 'react-dom/client') return require(name);
    const key = name.slice(0,-7);
    if (!factories.has(key)) runInNewContext(readFileSync(require.resolve(name),'utf8'),context);
    const factory = factories.get(key);
    if (!factory) throw new Error('Missing browser module registration: ' + key);
    return factory(load);
  };
  const styles = registerHooks({load(url,context,next) {
    if (url.endsWith('.css')) return {format:'commonjs',shortCircuit:true,source:''};
    return next(url,context);
  }});
  try {
    runInNewContext(readFileSync(file,'utf8'),context);
    const factory = factories.get(id);
    if (!factory) throw new Error('Missing browser module registration: ' + id);
    return new Set(Object.keys(factory(load)));
  } finally { styles.deregister(); window.close(); }
}
