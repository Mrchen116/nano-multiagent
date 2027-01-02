import {z} from 'zod';

export const desktopActions = [
  'desktop.import_models','desktop.clone_agent','desktop.export',
  'desktop.enable_lan','desktop.disable_lan','desktop.enable_tailscale','desktop.disable_tailscale','desktop.retry_lan','desktop.manage_workspaces',
] as const;
const id=z.string().min(1);
const digest=z.string().regex(/^[0-9a-f]{64}$/);
export const desktopSelection=z.strictObject({node_id:id.optional()});
export const desktopWorkspace=z.strictObject({tag:digest,keep:z.boolean().nullable()});
export const desktopClaim=z.strictObject({
  operation:z.enum(desktopActions),revision:z.int().positive(),node_id:id,context_epoch:z.int().nonnegative(),proof:digest,workspace:desktopWorkspace.optional(),
});
export const desktopReceipt=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('managed')}),
  z.strictObject({kind:z.literal('imported'),providers:z.array(digest).min(1)}),
  z.strictObject({kind:z.literal('cloned'),agent_id:id}),
  z.strictObject({kind:z.literal('exported'),file_digest:digest,bytes:z.int().positive()}),
  z.strictObject({kind:z.literal('network'),enabled:z.boolean()}),
  z.strictObject({kind:z.literal('retried')}),
  z.strictObject({kind:z.literal('unconfirmed')}),
]);
export type DesktopReceipt=z.infer<typeof desktopReceipt>;
export const desktopFinish=desktopClaim.extend({ticket:digest,receipt:desktopReceipt});

/** Bind a desktop proof to the current operation, selected machine, local context and phase. */
export function desktopProofInput(ref:string,input:Omit<z.infer<typeof desktopClaim>,'proof'>,ticket='') {
  return JSON.stringify([ref,input.operation,input.revision,input.node_id,input.context_epoch,input.workspace?.tag,input.workspace?.keep,ticket]);
}
