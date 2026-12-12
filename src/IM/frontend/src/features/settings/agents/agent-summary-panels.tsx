import { defaultModelLabel } from "./agent-model-field";
import type { WorkerRuntimeCatalogItem } from "./im-agent-config-api";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useTranslation } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import { listConversations } from "../../chat/chat-api";
import { mentionNameMap, mentionPlainText } from "../../chat/components/mention-parser";
import type { AgentConfig } from "./im-agent-config-api";

import { ArrowUpRight, Bot, ChevronDown, Cpu, Laptop, Pencil, UsersRound } from "lucide-react";
import type { ReactNode } from "react";
import { Avatar, agentAvatarId, ConversationAvatar } from "../../chat/components/avatar";

/** Reuse the assistant's own portrait in the illustrated cover. */
export function AgentCover({ avatarId, children }: { avatarId: string; children: ReactNode }) {
  return (
    <div className="agent-cover">
      <div className="agent-cover-copy">{children}</div>
      <div className="agent-landscape" aria-hidden="true">
        <svg viewBox="0 0 350 186" preserveAspectRatio="xMaxYMax meet" fill="none">
          <circle cx="275" cy="78" r="53" fill="#FFD77E" />
          <g fill="#fff" opacity=".95">
            <path d="M79 64a15 15 0 0 1 17-14 22 22 0 0 1 43 1 15 15 0 0 1 19 13z" />
            <path d="M289 90a13 13 0 0 1 12-12 17 17 0 0 1 33-1 14 14 0 0 1 16 13z" />
          </g>
          <path d="M0 186Q138 150 201 121T350 97V186" fill="#D5CAFF" />
          <path d="M12 186Q95 102 200 139T350 146V186" fill="#B7A6EE" />
          <path d="M41 186Q155 149 205 150T350 113V186" fill="#9680D9" />
          <path d="M108 186Q187 141 233 154T350 166V186" fill="#755BBC" />
          <g stroke="#74619C" strokeWidth="2.6" strokeLinecap="round">
            <path d="M158 35q7-2 10 5 2-8 9-9m-46 56q6-2 9 4 1-7 8-8" />
          </g>
          {[
            [106, 158],
            [300, 141],
            [322, 156],
            [149, 169],
            [273, 171],
            [68, 176],
          ].map(([x, y], i) => (
            <g key={x} transform={`translate(${x} ${y}) scale(${i % 2 ? 0.65 : 1})`}>
              <path d="M0 1q4 9 0 17m1-6 6-3" stroke="#574392" strokeWidth="2" />
              {[0, 72, 144, 216, 288].map((a) => (
                <ellipse
                  key={a}
                  rx="3"
                  ry="5"
                  cy="-5"
                  transform={`rotate(${a})`}
                  fill={i % 3 ? "#FFE783" : "#FFFDF8"}
                />
              ))}
              <circle r="3.4" fill="#F5A038" />
            </g>
          ))}
        </svg>
        <div className="agent-cover-face">
          <Avatar id={avatarId} size={92} />
        </div>
      </div>
    </div>
  );
}

/** Saved settings remain separate from unsaved edits and live execution state. */
export function AgentOverviewPanel({
  config,
  model,
  runtimes,
  nodeName,
  nodeState,
  personal,
  onConfigure,
}: {
  config: AgentConfig;
  model: string | null;
  runtimes: WorkerRuntimeCatalogItem[];
  nodeName: string;
  nodeState: string;
  personal: boolean;
  onConfigure(group?: string): void;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const mode =
    zh && !personal && config.work_mode !== "global"
      ? "独立对话"
      : t(personal ? "pa.label" : config.work_mode === "global" ? "agents.globalMode" : "agents.threadMode");
  const scope = t(
    config.collaboration_scope === "owner_only"
      ? "agents.form.behavior.ownerOnlyShort"
      : config.collaboration_scope === "project"
        ? "agents.form.behavior.projectShort"
        : "agents.form.behavior.team",
  );
  const external = (config.main_runtime ?? "dsh") !== "dsh";
  const fallback = external
    ? (runtimes.find((entry) => entry.runtime === config.main_runtime)?.default_model ?? null)
    : model;
  const savedModel = config.default_model || defaultModelLabel(external, fallback);
  const status = t(
    nodeState === "online"
      ? "agents.redesign.online"
      : nodeState === "offline"
        ? "agents.redesign.offline"
        : "agents.redesign.unknown",
  );
  return (
    <section className="im-settings-overview agent-overview" aria-label={t("agents.detail.sections.overview")}>
      <AgentCover avatarId={agentAvatarId(config.agent_id)}>
        <p className={(config.description?.length ?? 0) > 90 ? "is-long" : undefined}>
          {config.description?.trim() ||
            (zh ? "还没有介绍。写下你想让它帮忙的事吧。" : "Add a description of what this assistant helps with.")}
        </p>
        <button className="im-settings-action" type="button" onClick={() => onConfigure()}>
          <Pencil size={15} />
          {t("agents.redesign.editSettings")}
        </button>
      </AgentCover>
      <h3>{zh ? "协作方式" : "How you work together"}</h3>
      <div className="agent-facts">
        <div>
          <Bot />
          <span>{t("agents.mode")}</span>
          <strong>{mode}</strong>
        </div>
        <button type="button" onClick={() => onConfigure("behavior")}>
          <UsersRound />
          <span>{t("agents.form.behavior.scope")}</span>
          <strong>{scope}</strong>
          <ArrowUpRight />
        </button>
        <button type="button" onClick={() => onConfigure("model")}>
          <Cpu />
          <span>{t("agents.redesign.savedModel")}</span>
          <strong>{savedModel}</strong>
          <ArrowUpRight />
        </button>
        <button type="button" onClick={() => onConfigure("workspace")}>
          <Laptop />
          <span>{t("agents.device")}</span>
          <strong>
            {nodeName} · {status}
          </strong>
          <ArrowUpRight />
        </button>
      </div>
      <details className="agent-technical">
        <summary>
          {zh ? "技术详情" : "Technical details"}
          <ChevronDown size={16} />
        </summary>
        <dl className="im-settings-metadata">
          <div>
            <dt>{t("agents.form.identity.agentId")}</dt>
            <dd>
              <code>{config.agent_id}</code>
            </dd>
          </div>
          <div>
            <dt>{t("agents.form.access.reasoning.label")}</dt>
            <dd>{config.reasoning_effort || t("agents.redesign.modelDefault")}</dd>
          </div>
          <div>
            <dt>{t("agents.form.workspace.workspaceRoot")}</dt>
            <dd>
              <code>{config.workspace_root || "—"}</code>
            </dd>
          </div>
          <div>
            <dt>{t("agents.form.workspace.profileVersion")}</dt>
            <dd>v{config.profile_version}</dd>
          </div>
          <div>
            <dt>{t("agents.form.workspace.lastUpdated")}</dt>
            <dd>{config.updated_at ? new Date(config.updated_at).toLocaleString() : "—"}</dd>
          </div>
        </dl>
      </details>
    </section>
  );
}

/** Only conversations already visible to this user are eligible for the Agent's list. */
export function AgentSessionsPanel({ agentId, onOpen }: { agentId: string; onOpen(path: string): void }) {
  const { t } = useTranslation();
  const userId = useAuthStore((state) => state.user?.id);
  const [search, setSearch] = useState("");
  const query = useQuery({ queryKey: ["chat", "conversations", userId], queryFn: listConversations });
  const sessions = (query.data ?? []).filter(
    (chat) =>
      chat.source_agent_id === agentId ||
      chat.participants.some((actor) => actor.type === "agent" && actor.id === agentId),
  );
  const visible = sessions
    .filter((chat) => chat.title.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
    .sort((a, b) => (b.last_message_at ?? b.created_at).localeCompare(a.last_message_at ?? a.created_at));
  return (
    <section className="agent-sessions" aria-label={t("agents.detail.sections.sessions")}>
      <header className="im-settings-list-header">
        <h3>
          {t("agents.redesign.conversations")}
          {query.isSuccess && <span className="im-settings-count">{sessions.length}</span>}
        </h3>
        <input
          type="search"
          className="im-input im-settings-search"
          aria-label={t("agents.redesign.searchSessions")}
          placeholder={t("agents.redesign.searchSessions")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </header>
      {query.isPending && (
        <p className="im-settings-empty" role="status">
          {t("common.loading")}
        </p>
      )}
      {query.isError && (
        <div className="im-settings-empty" role="alert">
          {t("agents.redesign.sessionsFailed")}{" "}
          <button type="button" className="im-settings-action" onClick={() => void query.refetch()}>
            {t("agents.retry")}
          </button>
        </div>
      )}
      {query.isSuccess && visible.length === 0 && (
        <p className="im-settings-empty">{t(search ? "agents.redesign.noResults" : "agents.redesign.noSessions")}</p>
      )}
      {visible.map((chat) => (
        <Link
          onClick={(event) => {
            if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
            event.preventDefault();
            onOpen(`/chat/${encodeURIComponent(chat.id)}`);
          }}
          className="im-settings-conversation"
          to={`/chat/${encodeURIComponent(chat.id)}`}
          key={chat.id}
        >
          <div className="agent-session-avatar">
            <ConversationAvatar groupLabel={chat.title} chat={chat} selfUserId={userId} size={38} />
          </div>
          <strong>{chat.title}</strong>
          <time dateTime={chat.last_message_at ?? chat.created_at}>
            {new Date(chat.last_message_at ?? chat.created_at).toLocaleDateString()}
          </time>
          {chat.last_message_preview && (
            <span>{mentionPlainText(chat.last_message_preview, mentionNameMap(chat.participants))}</span>
          )}
        </Link>
      ))}
    </section>
  );
}
