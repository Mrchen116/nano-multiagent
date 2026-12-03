import {realpath} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {claimGateway} from './lifecycle.js';

// One foreground process owns one config. Both the scheduled CLI and its runtime use this module instance.
const {values} = parseArgs({allowPositionals: true, strict: false, options: {config: {type: 'string'}}});
if (typeof values.config !== 'string' || !values.config) throw new Error('Foreground Gateway requires --config');
export const lifecycle = await claimGateway(await realpath(values.config));
