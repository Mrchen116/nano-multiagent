import { z } from 'zod';
import { publicInstall } from './im-bootstrap.js';
import { imJsonOperation } from './im-json-operation.js';
import { nodeCommands, type GuardrailStatus } from './node-rpc.js';
export type { GuardrailStatus };
import { workerRuntimeSchema } from './worker-runtimes.js';

const text = z.string();
const modelProtocol = z.enum(['openai-completions', 'anthropic-messages', 'openai-responses', 'google-generative-ai']);
const input = z.array(z.enum(['text','image']));
const setup = nodeCommands['node.setup.request'];
const statusFields = setup.result.shape;
const model = statusFields.services.unwrap().element.shape.models.element;
const discoveredModel = statusFields.discovered_models.unwrap().element;
const service = statusFields.services.unwrap().element.extend({
  native: z.boolean(), source: text, display_name: text, credential_stored: z.boolean(), protocol: modelProtocol.optional(),
});
const catalog = statusFields.catalog.unwrap().element.extend({
  display_name: text,
  models: z.array(statusFields.catalog.unwrap().element.shape.models.element.extend({inputModalities: input.optional()})),
});
const status = z.object({
  usage_revision: statusFields.usage_revision, mirror_pending: z.boolean().optional(),
  protected_login:statusFields.protected_login,reply_envelope:statusFields.reply_envelope,
  supports_reply_limit:statusFields.supports_reply_limit,
  revision: text, services: z.array(service), models: statusFields.models.unwrap(), catalog: z.array(catalog),
  discovered_models: z.array(discoveredModel).optional(),
  main_runtimes: statusFields.main_runtimes,
  guardrail: statusFields.guardrail,
  default_model: text, workspace_base: text, catalog_error: statusFields.catalog_error,
  operation: statusFields.operation.unwrap().omit({changed_agents:true}).optional(), error: statusFields.error,
});
const node = z.object({node_id: text, node_name: text, alias: text.nullable(), status: text});
const agent = z.object({
  agent_id: text, display_name: text, node_id: text.nullable(), default_model: text.nullable(),
  workspace_root: text.nullable(), work_mode: text, main_runtime: workerRuntimeSchema.optional(),
});
const browser = nodeCommands['node.browser.request'];
const fields = browser.result.shape;
import {targetResponseSchema} from './node-secrets.js';
export const onboardingHttp = {
  credentialTarget: imJsonOperation('/im/v1/nodes/:node_id/credential-target','GET',targetResponseSchema),
  sealedSetup: imJsonOperation('/im/v1/nodes/:node_id/setup/sealed','POST',status,nodeCommands['node.setup.sealed'].input.strict()),
  sealedBrowser: imJsonOperation('/im/v1/nodes/:node_id/browser/sealed','POST',
    z.object({browser:fields.browser.unwrap(),opened:fields.opened}),nodeCommands['node.browser.sealed'].input.strict()),
  onboarding: imJsonOperation('/im/v1/onboarding', 'GET', z.object({nodes:z.array(node), agents:z.array(agent), install:publicInstall.schema})),
  setup: imJsonOperation('/im/v1/nodes/:node_id/setup', 'POST', status, setup.input),
  browser: imJsonOperation('/im/v1/nodes/:node_id/browser', 'POST',
    z.object({browser:fields.browser.unwrap(), opened:fields.opened}), browser.input),
  install: imJsonOperation('/im/v1/public/install', 'GET', publicInstall.schema),
};
export type ModelProtocol = z.output<typeof modelProtocol>;
export type ServiceModel = z.output<typeof model>;
export type DiscoveredModel = z.output<typeof discoveredModel>;
export type ModelService = z.output<typeof service>;
export type CatalogProvider = z.output<typeof catalog>;
export type SetupError = z.output<typeof statusFields.error> & {};
export type SetupStatus = z.output<typeof status>;
export type SetupInput = z.input<typeof setup.input>;
export type OnboardingNode = z.output<typeof node>;
export type OnboardingAgent = z.output<typeof agent>;
export type OnboardingState = z.output<typeof onboardingHttp.onboarding.response>;
