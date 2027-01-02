import type { SetupError } from '../../onboarding/onboarding-api';

type Text = (zh: string, en: string) => string;

export function isProxyRecoverableError(error: SetupError | null | undefined): boolean {
  if (!error) return false;
  if (error.code === 'network_unreachable' || error.code === 'proxy_auth_required') return true;
  if (error.http_status === 407) return true;
  if (error.http_status === 502 && /proxy|407|auth/i.test(error.message ?? '')) return true;
  return false;
}

/** Map redacted setup and discovery error codes into actionable localized text. */
export function formatSetupError(error: SetupError | null | undefined, text: Text): string | undefined {
  if (!error) return undefined;
  const message = setupErrorMessage(error, text);
  return error.failed_model
    ? text(`模型「${error.failed_model}」：${message}`, `Model "${error.failed_model}": ${message}`)
    : message;
}

function localizeInvalidSetupMessage(message: string, text: Text): string {
  switch (message) {
    case 'The new model does not support a saved reasoning effort. Choose a compatible model.':
      return text('新模型不支持已选的推理等级。请换一个兼容的模型。', message);
    case 'The new model has lower input or token limits. Choose a compatible model.':
      return text('新模型的输入能力、上下文窗口或输出上限低于原模型。请换一个兼容的模型。', message);
    case 'Primary and fallback models must be different.':
      return text('主模型和备用模型不能重复，请重新选择。', message);
    case 'The worker default must be in its allowed models.':
      return text('后台默认模型必须在允许范围内，请重新选择。', message);
    case 'Each removed model must have one distinct, retained target.':
      return text('请为移除的每个在用模型选择一个保留项。', message);
    case 'Check this model against the current service.':
    case 'The same model cannot be edited twice.':
    case 'Model names must be unique.':
      return text('模型已变更或重复，请核对当前服务的模型列表。', message);
    case 'Enter a valid API base URL':
      return text('请输入有效的 API 地址。', message);
    case 'Use an HTTP or HTTPS base URL without embedded credentials':
      return text('请使用不含内嵌凭据的 HTTP 或 HTTPS 地址。', message);
    case 'Enter an API base URL':
      return text('请输入 API 地址。', message);
    case 'Choose an API protocol':
      return text('请选择 API 协议。', message);
    case 'Enter an API key for Gemini API':
      return text('Gemini API 协议必须填写 API Key。', message);
    case 'Enter an API key for this service':
      return text('请为此服务填写 API Key。', message);
    case 'Enter an API key for the new address. The previous key cannot be sent to a different origin.':
      return text('服务地址已更换，请输入新地址的 API Key。', message);
    case 'Add at least one model':
      return text('请至少添加一个模型。', message);
    case 'Model IDs must be nonempty and unique within this service':
      return text('模型 ID 不能为空，且同一服务内不能重复。', message);
    case 'Token limits must be positive whole numbers':
      return text('上下文窗口和最大输出 token 必须为正整数。', message);
    case 'Choose text or image model input':
      return text('模型输入能力仅支持文本或图片。', message);
    case 'This service is already configured. Edit its connection or add a custom service.':
      return text('此服务商已配置，请编辑现有连接或添加自定义服务。', message);
    case 'Choose an installed API service':
      return text('请选择可用的内置 API 服务商。', message);
    case 'Choose an available ChatGPT model':
      return text('请选择可用的 ChatGPT 模型。', message);
    case 'Choose an unconfigured subscription service':
      return text('请选择尚未配置的订阅服务。', message);
    case 'Subscription services use the login flow':
      return text('订阅服务请使用登录授权流程。', message);
    case 'This service uses subscription authorization':
      return text('此服务使用订阅授权，不能直接替换为 API Key。', message);
    case 'This model service no longer exists':
      return text('该模型服务已不存在，请刷新后重试。', message);
    case 'Choose a model service to remove':
      return text('请选择要移除的模型服务。', message);
    case 'Unsupported model setup action':
      return text('不支持的模型配置操作，请刷新后重试。', message);
    case 'Gemini API supports only minimal, low, medium, and high reasoning levels with fixed level values':
      return text('Gemini API 仅支持 minimal、low、medium、high 四个固定推理档位。', message);
    case 'Add at least one reasoning level besides off, or turn reasoning levels off':
      return text('请至少保留一个除 off 以外的推理档位，或关闭推理等级配置。', message);
    default: {
      const unsupportedLevel = /^Unsupported reasoning level: (.+)$/.exec(message);
      if (unsupportedLevel) return text(`不支持的推理档位：${unsupportedLevel[1]}。`, message);
      const emptyLevel = /^Reasoning level "(.+)" requires a non-empty API value$/.exec(message);
      if (emptyLevel) return text(`推理档位「${emptyLevel[1]}」需要填写非空的 API 参数值。`, message);
      return message;
    }
  }
}

function setupErrorMessage(error: SetupError, text: Text): string {
  const statusTag = error.http_status ? ` (HTTP ${error.http_status})` : '';
  switch (error.code) {
    case 'anthropic_base_url_v1':
      return text(
        `Anthropic Messages 协议会自动拼接 /v1/messages${statusTag}，当前 API 地址末尾包含 /v1。请去掉末尾 /v1 后重试，未保存修改。`,
        `Anthropic Messages appends /v1/messages automatically${statusTag}. Remove the trailing /v1 from the API URL and retry.`,
      );
    case 'access_denied':
      return text(
        `服务拒绝了请求${statusTag}。请检查模型权限和服务访问策略。草稿已保留，原配置未更改。`,
        `The service denied access${statusTag}. Check model permissions and service access policies. Your draft and settings are preserved.`,
      );
    case 'auth_failed':
      return text(
        `API 密钥鉴权失败${statusTag}。请检查 API Key 或权限后重试，未保存修改。`,
        `Authentication failed${statusTag}. Check the API key and permissions, then retry.`,
      );
    case 'endpoint_not_found':
      return text(
        `接口地址路径不可用${statusTag}。请检查 API 地址和协议是否匹配后重试，未保存修改。`,
        `The API endpoint path was not found${statusTag}. Check the API URL and protocol, then retry.`,
      );
    case 'model_not_found':
      return text(
        `上游服务不支持模型或无权访问${statusTag}。请检查模型 ID 后重试，未保存修改。`,
        `Model was not found or is not accessible${statusTag}. Check the model ID and retry.`,
      );
    case 'quota_or_rate_limited':
      return text(
        `上游服务触发限流或额度不足${statusTag}。请检查额度或稍后重试，未保存修改。`,
        `The service rate-limited or rejected the request due to quota${statusTag}. Check quota or retry shortly.`,
      );
    case 'invalid_request':
      return text(
        `上游服务拒绝了测试请求${statusTag}。请检查协议、模型 ID 与推理等级配置是否匹配后重试，未保存修改。`,
        `The upstream service rejected the request${statusTag}. Check the protocol, model ID, and reasoning levels, then retry.`,
      );
    case 'upstream_server_error':
      return text(
        `上游模型服务暂时异常${statusTag}。请稍后重试，未保存修改。`,
        `The upstream model service returned a server error${statusTag}. Retry shortly.`,
      );
    case 'network_unreachable':
      return text(
        '该节点无法连接到模型服务地址。请检查域名、网络或代理设置后重试，未保存修改。',
        'Could not reach the model service from this computer. Check the URL, network, or proxy settings and retry.',
      );
    case 'empty_response':
      return text(
        `模型未返回有效文本回复。请确认该模型支持文本对话后重试，未保存修改。`,
        `Model returned no text response. Check that it supports text replies and retry.`,
      );
    case 'discovery_unsupported':
      return text(
        '当前协议或接口不支持自动获取模型列表，请手动填写模型 ID。',
        'Automatic model listing is not supported for this protocol. Enter model IDs manually.',
      );
    case 'connection_failed':
      return text(
        `连接验证失败${statusTag}。请检查 API 地址、模型和密钥后重试，未保存修改。`,
        `Connection verification failed${statusTag}. Check the API URL, models and credentials and retry.`,
      );
    case 'verifier_unavailable':
      return text('本机模型验证器未能启动或已退出。请重试或检查本机节点的运行环境。', error.message);
    case 'verifier_prepare_timeout':
      return text('准备模型服务超时。请检查该节点的运行环境后重试。', error.message);
    case 'verification_timeout':
      return text(`模型验证超时${statusTag}。请确认该节点可以访问模型服务后重试。`, `Verification timed out${statusTag}. Check that this node can reach the service and retry.`);
    case 'reasoning_effort_in_use':
      return text('此推理强度仍在使用。请先在助手设置中选择其他推理强度，再移除该档位。', 'This reasoning effort is still in use. Select another effort in assistant settings before removing this level.');
    case 'in_use':
      return text('此模型仍被助手或安全审核模型使用，请先更换对应模型，再移除。', error.message);
    case 'busy':
      if (error.message.startsWith('An assistant is working')) return text('助手正在工作或更新配置，请在空闲后重试。',error.message);
      return text('该节点正在处理另一项模型修改，请等待完成。', error.message);
    case 'conflict':
      return text('模型配置已在另一页面更新，请核对最新配置后再保存。', error.message);
    case 'invalid':
      return localizeInvalidSetupMessage(error.message, text);
    default:
      return error.message;
  }
}
