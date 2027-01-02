import { RuntimeBrandTile } from "../shared/brand-logo";
import "./acp-brand-presets.css";

export interface AcpBrandPreset {
  id: string;
  name: string;
  runtimeKey: string;
  command: string;
  args: readonly string[];
  commandPreview: string;
  subtitleZh: string;
  subtitleEn: string;
}

/**
 * Popular local ACP v1 CLI tools verified against the official ACP Registry
 * (https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json).
 */
export const ACP_BRAND_PRESETS: readonly AcpBrandPreset[] = [
  {
    id: "opencode",
    name: "OpenCode",
    runtimeKey: "acp:opencode",
    command: "opencode",
    args: ["acp"],
    commandPreview: "opencode acp",
    subtitleZh: "opencode acp",
    subtitleEn: "opencode acp",
  },
  {
    id: "cursor",
    name: "Cursor",
    runtimeKey: "acp:cursor",
    command: "cursor-agent",
    args: ["acp"],
    commandPreview: "cursor-agent acp",
    subtitleZh: "cursor-agent acp",
    subtitleEn: "cursor-agent acp",
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    runtimeKey: "acp:gemini",
    command: "gemini",
    args: ["--acp"],
    commandPreview: "gemini --acp",
    subtitleZh: "gemini --acp",
    subtitleEn: "gemini --acp",
  },
  {
    id: "kiro",
    name: "Kiro",
    runtimeKey: "acp:kiro",
    command: "kiro-cli",
    args: ["acp"],
    commandPreview: "kiro-cli acp",
    subtitleZh: "kiro-cli acp",
    subtitleEn: "kiro-cli acp",
  },
  {
    id: "kimi",
    name: "Kimi Code",
    runtimeKey: "acp:kimi",
    command: "kimi",
    args: ["acp"],
    commandPreview: "kimi acp",
    subtitleZh: "kimi acp",
    subtitleEn: "kimi acp",
  },
  {
    id: "qwen",
    name: "Qwen Code",
    runtimeKey: "acp:qwen",
    command: "qwen",
    args: ["--acp"],
    commandPreview: "qwen --acp",
    subtitleZh: "qwen --acp",
    subtitleEn: "qwen --acp",
  },
  {
    id: "copilot",
    name: "GitHub Copilot",
    runtimeKey: "acp:copilot",
    command: "copilot",
    args: ["--acp"],
    commandPreview: "copilot --acp",
    subtitleZh: "copilot --acp",
    subtitleEn: "copilot --acp",
  },
];

export const CUSTOM_ACP_PRESET_ID = "custom";

export function slugifyDisplayName(raw: string): string {
  const ascii = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "");
  return ascii.slice(0, 64);
}

export function parseLiteralArgs(argsText: string): string[] {
  return argsText.split(/\r?\n/).filter((line) => line.length > 0);
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  return (error as { name?: string }).name === "AbortError";
}

/** Pick a collision-free slug (`opencode`, `opencode-2`, ...) against existing node custom ACP IDs. */
export function deriveUniquePresetSlug(baseSlug: string, existingIds: readonly string[]): string {
  const existing = new Set(existingIds.map((id) => id.toLowerCase()));
  if (!existing.has(`acp:${baseSlug}`)) return baseSlug;
  let suffix = 2;
  while (existing.has(`acp:${baseSlug}-${suffix}`)) {
    suffix += 1;
  }
  return `${baseSlug}-${suffix}`;
}

/** Return the first brand preset not yet registered on this node, or `"opencode"` if all exist. */
export function pickInitialAcpPresetId(existingIds: readonly string[]): string {
  const existing = new Set(existingIds.map((id) => id.toLowerCase()));
  const unadded = ACP_BRAND_PRESETS.find((preset) => !existing.has(`acp:${preset.id}`));
  return unadded?.id ?? ACP_BRAND_PRESETS[0]!.id;
}

export interface AcpBrandPresetGalleryProps {
  selectedPresetId: string;
  existingIds: readonly string[];
  command: string;
  argsText: string;
  advancedOpen: boolean;
  busy: boolean;
  text: (cn: string, en: string) => string;
  onSelectPreset: (presetId: string) => void;
  onToggleAdvanced: () => void;
}

/** Visual 2-column official brand picker with progressive command disclosure for Step 1 of CustomAcpWorkerModal. */
export function AcpBrandPresetGallery({
  selectedPresetId,
  existingIds,
  command,
  argsText,
  advancedOpen,
  busy,
  text,
  onSelectPreset,
  onToggleAdvanced,
}: AcpBrandPresetGalleryProps) {
  const existing = new Set(existingIds.map((id) => id.toLowerCase()));
  const inlineArgs = argsText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
  const previewCommand = [command.trim(), inlineArgs].filter(Boolean).join(" ");

  return (
    <div className="acp-preset-section" data-testid="acp-brand-preset-gallery">
      <div
        className="acp-preset-grid"
        role="radiogroup"
        aria-label={text("选择要连接的 AI 引擎", "Choose an AI engine to connect")}
      >
        {ACP_BRAND_PRESETS.map((preset) => {
          const selected = selectedPresetId === preset.id;
          const alreadyConnected = existing.has(`acp:${preset.id}`);
          return (
            <button
              key={preset.id}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={busy}
              data-testid={`acp-preset-card-${preset.id}`}
              className={`acp-preset-card${selected ? " selected" : ""}`}
              onClick={() => onSelectPreset(preset.id)}
            >
              <RuntimeBrandTile runtime={preset.runtimeKey} displayName={preset.name} command={preset.command} size="sm" />
              <span className="acp-preset-copy">
                <span className="acp-preset-title-row">
                  <span className="acp-preset-name">{preset.name}</span>
                  {alreadyConnected && (
                    <span className="acp-preset-connected-tag">{text("已连接", "Added")}</span>
                  )}
                </span>
                <span className="acp-preset-sub">{text(preset.subtitleZh, preset.subtitleEn)}</span>
              </span>
              {selected && (
                <span className="acp-preset-check" aria-hidden="true">
                  ✓
                </span>
              )}
            </button>
          );
        })}

        <button
          type="button"
          role="radio"
          aria-checked={selectedPresetId === CUSTOM_ACP_PRESET_ID}
          disabled={busy}
          data-testid="acp-preset-card-custom"
          className={`acp-preset-card${selectedPresetId === CUSTOM_ACP_PRESET_ID ? " selected" : ""}`}
          onClick={() => onSelectPreset(CUSTOM_ACP_PRESET_ID)}
        >
          <RuntimeBrandTile runtime="acp:custom" size="sm" />
          <span className="acp-preset-copy">
            <span className="acp-preset-title-row">
              <span className="acp-preset-name">{text("自定义工具 (ACP)", "Custom tool (ACP)")}</span>
            </span>
            <span className="acp-preset-sub">{text("填写任意本地可执行命令", "Any local ACP v1 command")}</span>
          </span>
          {selectedPresetId === CUSTOM_ACP_PRESET_ID && (
            <span className="acp-preset-check" aria-hidden="true">
              ✓
            </span>
          )}
        </button>
      </div>

      {selectedPresetId !== CUSTOM_ACP_PRESET_ID && (
        <div className="acp-preset-summary-bar" data-testid="acp-preset-command-summary">
          <span className="acp-preset-summary-cmd">
            {text("将探测本机命令：", "Probing local command: ")}
            <code>{previewCommand || "—"}</code>
          </span>
          <button
            type="button"
            className="acp-preset-disclosure-btn"
            data-testid="acp-toggle-advanced-fields-btn"
            aria-expanded={advancedOpen}
            disabled={busy}
            onClick={onToggleAdvanced}
          >
            {advancedOpen
              ? text("收起参数与环境变量 ▴", "Hide parameters & env ▴")
              : text("自定义路径与环境变量 ▾", "Customize path & env ▾")}
          </button>
        </div>
      )}
    </div>
  );
}
