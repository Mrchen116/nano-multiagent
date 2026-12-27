import {z} from 'zod';
import {imJsonOperation} from './im-json-operation.js';
import {macDistributions, nodeUpdateStates, type ReleaseManifest, type NodeRelease, type NodeUpdateReport, type NodeUpdateOperation, type NodeUpdateView} from './node-update.js';

const text = z.string();
const version = z.object({version:text, sha256:text});
const state = z.enum(nodeUpdateStates);
const release = z.object({
  kind:z.enum(['managed','source']), version:text, platform:text.optional(), source_commit:text.optional(),
  sha256:text.optional(), updater_protocol:z.int().optional(), data_epoch:z.int().optional(), shell_protocol:z.int().optional(),
}) satisfies z.ZodType<NodeRelease>;
const installer = z.object({download_url:text, sha256:text, size:z.int()});
const metadata = version.extend({
  download_url:text, source_commit:text.optional(), release_base_url:text.optional(), node_major:z.literal(24),
  pnpm_version:z.literal('11.7.0'), updater_protocol:z.int().optional(), data_epoch:z.int().optional(), release_notes:text.optional(),
});
const archive = metadata.extend({size:z.int(), installer});
const headlessArchive = metadata.extend({size:z.int(), updater_protocol:z.literal(1), data_epoch:z.literal(1)});
// This describes the wire shape. parseReleaseManifest still verifies immutable identities and trusted origins at installation.
const manifest = z.discriminatedUnion('package', [
  metadata.extend({package:z.literal('nano-node.tgz')}),
  archive.extend({package:z.literal('windows-x64.json'),platform:z.literal('win32-x64')}),
  archive.extend({package:z.literal('desktop-win32-x64.json'),platform:z.literal('desktop-win32-x64'),shell_protocol:z.int()}),
  archive.extend({package:z.literal('desktop-darwin-arm64.json'),platform:z.literal('desktop-darwin-arm64'),shell_protocol:z.int(),macos_distribution:z.enum(macDistributions).optional()}),
  headlessArchive.extend({package:z.literal('headless-linux-x64.json'),platform:z.literal('headless-linux-x64')}),
  headlessArchive.extend({package:z.literal('headless-linux-arm64.json'),platform:z.literal('headless-linux-arm64')}),
  headlessArchive.extend({package:z.literal('headless-darwin-arm64.json'),platform:z.literal('headless-darwin-arm64')}),
  headlessArchive.extend({package:z.literal('headless-darwin-x64.json'),platform:z.literal('headless-darwin-x64')}),
]) satisfies z.ZodType<ReleaseManifest>;
const operation = z.object({
  id:text,request_id:text,node_id:text,owner_id:text,node_epoch:z.int(),target:manifest,state,cancel_requested:z.boolean(),
  relay_gated:z.boolean(),updated_at:text,error_code:text.optional(),
}) satisfies z.ZodType<NodeUpdateOperation>;
export const nodeUpdateView = z.object({
  installation:z.enum(['managed','legacy','source']), current:release.nullable(), target:manifest.nullable(), available:z.boolean(),
  reason:z.enum(['available','current','offline','legacy','source','unpublished','incompatible','active','recovery_required']),
  operation:operation.nullable(),install_command:text,
}) satisfies z.ZodType<NodeUpdateView>;
const begin = version.extend({request_id:text});
const report = z.object({operation,registered:z.object({online:z.boolean(),release:release.nullable()})}) satisfies z.ZodType<NodeUpdateReport>;
const event = z.discriminatedUnion('action',[
  z.object({action:z.enum(['poll','prepare','resume','claim_switch']),resumed:z.boolean().optional()}),
  z.object({action:z.enum(['progress','terminal']),state,error_code:text.optional(),resumed:z.boolean().optional()}),
]);
export type NodeUpdateEvent = z.input<typeof event>;
const reportBody = z.union([
  begin.extend({action:z.literal('request_install'),node_id:text}),
  event.and(z.object({node_id:text,operation_id:text})),
]);
export const nodeUpdateHttp = {
  begin:imJsonOperation('/im/v1/nodes/:node_id/update','POST',operation,begin),
  cancel:imJsonOperation('/im/v1/nodes/:node_id/update/cancel','POST',operation,z.object({operation_id:text})),
  report:imJsonOperation('/im/v1/node-update/report','POST',report,reportBody),
};
