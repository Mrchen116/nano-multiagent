import { channelHttp, type WeChatChannelSetupInput, type WeChatChannelSetupResponse } from "@nano/product-contracts/im-control-http";
import { wechatSetupAad } from "@nano/product-contracts/node-secrets";
import type { CredentialTarget } from "@nano/product-contracts/node-secrets";
import { randomUuid } from "../../../random-uuid";
import { authFetch } from "../../auth/auth-fetch";
import { readHttpError } from "../../auth/http-error";
import { createReplyKey, credentialTarget, sealSecret } from "../../node-secrets";
export type { WeChatChannelSetupInput, WeChatChannelSetupResponse } from "@nano/product-contracts/im-control-http";
export type WeChatSetupState = WeChatChannelSetupResponse["state"];

export interface WeChatSetupContext {
  nodeId: string;
  credentialRevision?: number;
  session?: "legacy" | {target:CredentialTarget; channel_id:string; credential_revision:number};
}

async function send<T>(request:{path:string;init:RequestInit;decode:(value:unknown)=>T}) {
  const response = await authFetch(request.path,{...request.init,cache:"no-store"});
  if (!response.ok) {
    const {detail,code} = await readHttpError(response);
    throw Object.assign(new Error(`WeChat setup failed: ${response.status} (${detail})`), {
      status:response.status,detail,code:code ?? null,
    });
  }
  return request.decode(await response.json());
}

/** Keep the selected protocol for the lifetime of this QR. Reopen a pending QR with a fresh reply key. */
export async function setupWeChatChannel(
  agentId: string,
  input: WeChatChannelSetupInput,
  context: WeChatSetupContext,
  refresh = false,
): Promise<WeChatChannelSetupResponse> {
  const params = {agent_id:agentId};
  if (input.action === "start") {
    const target = await credentialTarget(context.nodeId,"wechat");
    if (!target) context.session = "legacy";
    else {
      const pending = refresh ? null : await send(channelHttp.pendingWechat.request({params}));
      const resume = pending && pending.editing_channel_id === input.editing_channel_id && pending.channel_revision === input.channel_revision;
      const revision = input.editing_channel_id ? context.credentialRevision : 0;
      if (revision === undefined) throw new Error("请刷新通道配置后重试。");
      context.session = {
        target, channel_id:resume ? pending.channel_id : input.editing_channel_id ?? randomUuid(),
        credential_revision:revision+1,
      };
      if (resume) input = {action:"status",setup_id:pending.setup_id};
    }
  }
  const session = context.session;
  if (!session) throw new Error("请重新获取二维码。");
  if (session === "legacy") return send(channelHttp.wechat.request({params,body:input}));
  const {target,channel_id,credential_revision} = session;
  const replyKey = createReplyKey();
  const common = {channel_id,credential_revision,key_id:target.key_id,reply_public_key:replyKey.publicKey};
  const aad = (setupId:string) => wechatSetupAad({...common,...params,owner_id:target.owner_id,node_id:target.node_id},setupId);
  const body = input.action === "verify_code" ? {
    ...common,action:input.action,setup_id:input.setup_id,
    envelope:sealSecret(target.public_key,"wechat",{code:input.code},aad(input.setup_id)),
  } : {...input,...common};
  const {reply,...safe} = await send(channelHttp.sealedWechat.request({params,body}));
  if (!reply || !safe.setup_id) return safe;
  const {qr_svg,message} = replyKey.open("wechat.reply",reply,aad(safe.setup_id));
  return {...safe,qr_svg,message};
}
