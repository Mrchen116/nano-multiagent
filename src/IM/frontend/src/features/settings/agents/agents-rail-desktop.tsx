import { overviewPath } from "./agent-detail-navigation";
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";

import { ResizablePaneSplitter } from "../../../components/resizable-pane-splitter";
import { SoloToTeamBridgeDialog, useDesktopSoloBridgeAssets } from "../../../desktop/solo-to-team-bridge-dialog";
import {
  AGENTS_RAIL_WIDTH_STORAGE_KEY,
  useResizablePaneWidth,
} from "../../../hooks/use-resizable-pane-width";
import { getCurrentLanguage, useTranslation } from "../../../i18n";
import { useDirectoryLifecycleRefresh } from "./agent-lifecycle";
import { AgentDirectory } from "./agent-directory";
import { publicAgentsFromContacts } from "./public-agents";
import {listContacts} from '../../chat/contacts-api';
import { useAuthStore } from "../../auth/auth-store";

interface AgentsRailDesktopProps {
  activeId?: string;
  isCreatePage?: boolean;
  onCreate?: () => void;
  onSelectAgent?: (agentId: string) => void;
}

// Shared by agent detail and create pages so their wide-screen navigation stays identical.
export function AgentsRailDesktop({ activeId, isCreatePage = false, onSelectAgent, onCreate }: AgentsRailDesktopProps) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const self = useAuthStore(s => s.user?.id);
  const query = useQuery({ queryKey: ["contacts", self, "agents"], queryFn: ({signal}) => listContacts('', 'agent', signal),
    select: publicAgentsFromContacts,
    staleTime: 30_000 });
  useDirectoryLifecycleRefresh(query.refetch);
  const [soloBridgeOpen, setSoloBridgeOpen] = useState(false);
  const soloAssets = useDesktopSoloBridgeAssets();
  const canImportFromSolo = Boolean(
    soloAssets.data?.solo_initialized &&
      soloAssets.data.team_node_status.ownership !== "foreign_owner",
  );
  const zh = getCurrentLanguage() === "zh";
  const agents = query.data ?? [];
  const asideRef = useRef<HTMLElement | null>(null);
  const rail = useResizablePaneWidth({
    storageKey: AGENTS_RAIL_WIDTH_STORAGE_KEY,
    containerRef: asideRef,
    observeParent: true,
  });

  function selectAgent(agentId: string) {
    if (onSelectAgent) {
      onSelectAgent(agentId);
      return;
    }
    navigate(overviewPath(agentId));
  }

  return (
    <>
      <aside
        ref={asideRef}
        data-testid="agents-rail-desktop"
        className="im-agent-settings-rail hidden bg-[var(--im-sidebar)] lg:flex lg:flex-col"
        style={{ width: `${rail.width}px`, flexBasis: `${rail.width}px` }}
        aria-label={t("agents.title")}
      >
        <header>
          <span className="agent-rail-title">
            {zh ? "智能体" : t("agents.title")}
          </span>
          {isCreatePage ? (
            <span
              className="im-settings-create"
              aria-current="page"
            >
              {t("agents.newButton")}
            </span>
          ) : (
            <Link
              to="/settings/agents/new"
              className="im-settings-create"
              onClick={event=>{
                if(!onCreate || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)return;
                event.preventDefault();
                onCreate();
              }}
            >
              {t("agents.newButton")}
            </Link>
          )}
        </header>
        {canImportFromSolo && (
          <div style={{ padding: "0 12px 6px" }}>
            <button
              type="button"
              className="desktop-btn compact"
              style={{ width: "100%" }}
              data-testid="agents-rail-open-solo-bridge-btn"
              onClick={() => setSoloBridgeOpen(true)}
            >
              {zh ? "从其他团队导入助手" : "Import from another crew"}
            </button>
          </div>
        )}
        <SoloToTeamBridgeDialog open={soloBridgeOpen} mode="agents" onClose={() => setSoloBridgeOpen(false)} />
        <AgentDirectory agents={agents} rail ready={query.isSuccess} activeId={activeId} isMobile={false} onSelect={selectAgent} />
      </aside>
      <ResizablePaneSplitter
        className="hidden lg:block"
        testId="agents-rail-splitter"
        ariaLabel={t("agents.resizeList")}
        width={rail.width}
        minWidth={rail.minWidth}
        maxWidth={rail.maxWidth}
        isDragging={rail.isDragging}
        onPointerDown={rail.startDrag}
        onDoubleClick={rail.resetWidth}
        onNudge={rail.nudgeWidth}
        onReset={rail.resetWidth}
      />
    </>
  );
}
