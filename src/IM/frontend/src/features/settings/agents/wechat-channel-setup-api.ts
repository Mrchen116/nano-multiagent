import { authFetch } from "../../auth/auth-fetch";
import { readHttpError } from "../../auth/http-error";
import { channelHttp, type WeChatChannelSetupInput, type WeChatChannelSetupResponse } from "@nano/product-contracts/im-control-http";
export type { WeChatChannelSetupInput, WeChatChannelSetupResponse } from "@nano/product-contracts/im-control-http";
export type WeChatSetupState = WeChatChannelSetupResponse["state"];

/**
 * Drive an interactive WeChat QR/PIN setup session via IM control-plane relay.
 *
 * The backend seals `bot_token` directly with the owning node's X25519 public key
 * and never echoes plaintext credentials to the browser.
 */
export async function setupWeChatChannel(
  agentId: string,
  input: WeChatChannelSetupInput,
): Promise<WeChatChannelSetupResponse> {
  const request = channelHttp.wechat.request({params:{agent_id:agentId},body:input});
  const path = request.path;
  const response = await authFetch(path,request.init);
  if (!response.ok) {
    const { detail, code } = await readHttpError(response);
    throw Object.assign(new Error(`POST ${path} failed: ${response.status} (${detail})`), {
      status: response.status,
      detail,
      code: code ?? null,
    });
  }
  return request.decode(await response.json());
}
