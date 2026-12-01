import { useState } from "react";

export interface WebhookTokenModalProps {
  displayName: string;
  endpoint: string;
  token: string;
  rotated?: boolean;
  onClose: () => void;
}

/** Shared one-time Webhook token reveal dialog used in both Agent Settings and Chat confirmation. */
export function WebhookTokenModal({
  displayName,
  endpoint,
  token,
  rotated = false,
  onClose,
}: WebhookTokenModalProps) {
  const [copiedField, setCopiedField] = useState<"url" | "token" | "curl" | null>(null);

  const curlSnippet = `curl -X POST "${endpoint}" \\\n  -H "Authorization: Bearer ${token}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"title":"测试事件","summary":"来自外部系统的推送测试","delivery":"immediate_wake"}'`;

  const copyText = async (field: "url" | "token" | "curl", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(prev => (prev === field ? null : prev)), 2000);
    } catch {
      /* clipboard may be unavailable in non-secure test contexts */
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={rotated ? "新的 Webhook 令牌" : "Webhook 推送凭据"}
      data-testid="webhook-token-modal"
    >
      <div className="w-full max-w-[540px] rounded-2xl border border-[var(--im-border)] bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="m-0 text-[16px] font-semibold text-slate-900">
              {rotated ? "已生成新的 Webhook 令牌" : "Webhook 事件源已创建"}
            </h3>
            <p className="mt-1 mb-0 text-[13px] text-slate-500">
              {displayName}
            </p>
          </div>
          <button
            type="button"
            className="text-[13px] font-medium text-[var(--im-accent)] hover:underline"
            onClick={onClose}
          >
            关闭
          </button>
        </div>

        <div
          role="note"
          className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[12px] text-amber-900"
        >
          该令牌仅完整展示这一次，关闭弹窗后无法再次查看。请立即复制到你的快捷指令或外部服务中；如果遗失，可随时使用「轮换令牌」生成新令牌。
        </div>

        <div className="mt-4 space-y-3">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[12px] font-semibold text-slate-700">专属推送地址</span>
              <button
                type="button"
                className="text-[12px] font-medium text-[var(--im-accent)] hover:underline"
                onClick={() => void copyText("url", endpoint)}
              >
                {copiedField === "url" ? "已复制" : "复制地址"}
              </button>
            </div>
            <code
              data-testid="webhook-modal-endpoint"
              className="block break-all rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[12px] text-slate-800"
            >
              {endpoint}
            </code>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[12px] font-semibold text-slate-700">Bearer 令牌（仅显示一次）</span>
              <button
                type="button"
                className="text-[12px] font-medium text-[var(--im-accent)] hover:underline"
                onClick={() => void copyText("token", token)}
              >
                {copiedField === "token" ? "已复制" : "复制令牌"}
              </button>
            </div>
            <code
              data-testid="webhook-modal-token"
              className="block break-all rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[12px] text-slate-900"
            >
              {token}
            </code>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[12px] font-semibold text-slate-700">快速测试示例 (curl)</span>
              <button
                type="button"
                className="text-[12px] font-medium text-[var(--im-accent)] hover:underline"
                onClick={() => void copyText("curl", curlSnippet)}
              >
                {copiedField === "curl" ? "已复制" : "复制命令"}
              </button>
            </div>
            <pre className="m-0 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] leading-relaxed text-slate-700">
              {curlSnippet}
            </pre>
          </div>
        </div>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            className="rounded-lg bg-[var(--im-accent)] px-4 py-2 text-[13px] font-medium text-white hover:opacity-95"
            onClick={onClose}
          >
            我已保存，关闭
          </button>
        </div>
      </div>
    </div>
  );
}
