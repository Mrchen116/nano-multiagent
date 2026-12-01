import type { RuntimePort } from '@nano/product-contracts';
import { SingleThread } from '../src/single-thread.js';

type Options = ConstructorParameters<typeof SingleThread>[0];
type Ports = Pick<Options, 'nodeId' | 'ownerId' | 'image' | 'onError' | 'runtime'>;
export type AgentFixtureOptions<T extends Ports> = Omit<T, keyof Ports>
  & Partial<Omit<Ports, 'runtime'>> & { runtime: RuntimePort | Pick<RuntimePort, 'request'> };

/** Both product modes accept the same identity, image and notification ports. */
export function testAgentPorts<T extends { runtime: RuntimePort | Pick<RuntimePort, 'request'> }>({runtime, ...options}: T) {
  return {
    nodeId: 'node', ownerId: 'owner',
    image: async () => '',
    onError: (error: unknown) => { throw error; },
    ...options,
    runtime: 'onNotification' in runtime ? runtime : { onNotification: () => () => {}, ...runtime },
  };
}

export function createSingleThread(options: AgentFixtureOptions<Omit<Options, 'relay'>> & Partial<Pick<Options, 'relay'>>) {
  return new SingleThread({
    relay: { request: async () => ({ type: 'ack', payload: {} }) },
    ...testAgentPorts(options),
  });
}
