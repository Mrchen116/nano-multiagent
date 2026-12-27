import { Link, Navigate } from "react-router-dom";

import { useIsMobile } from "../../../hooks/use-is-mobile";
import { useTranslation } from "../../../i18n";
import { isTeamAdmin, useAuthStore } from "../../auth/auth-store";
import { AttachmentCapacityPanel } from "./attachment-capacity-panel";
import "../settings-surfaces.css";

/** Administrator-only attachment storage capacity overview (retires the 6 non-functional policy preset inputs). */
export function PoliciesPage() {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const user = useAuthStore((s) => s.user);
  const companyMember = user?.membership_status === "active";
  const admin = companyMember && isTeamAdmin(user);

  if (!companyMember) return <Navigate to="/membership" replace />;

  return (
    <section className="settings-surface im-policies-page" data-testid="storage-capacity-page">
      <div className="settings-frame">
        {isMobile && (
          <Link
            className="settings-back"
            data-testid="policies-page-back"
            to="/me"
          >
            ‹ {t("me.title")}
          </Link>
        )}
        <header className="settings-heading">
          <h1>{t("settings.policies.title")}</h1>
          <p>{t("settings.policies.subtitle")}</p>
        </header>
        {admin ? (
          <AttachmentCapacityPanel />
        ) : (
          <div className="settings-card settings-state" data-testid="storage-admin-only">
            <p role="status">{t("settings.policies.adminOnly")}</p>
          </div>
        )}
      </div>
    </section>
  );
}
