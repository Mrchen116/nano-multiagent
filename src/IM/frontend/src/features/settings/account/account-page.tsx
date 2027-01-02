import { Camera, Monitor } from "lucide-react";
import { UsageConsentCard } from '../../usage/usage-consent';
import { Avatar, AvatarIdentities } from "../../chat/components/avatar";
import { evictUserAvatarBlobs } from "../../chat/components/avatar-blob-store";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { getCurrentLanguage, useTranslation } from "../../../i18n";
import { useSoloWorkspaceState } from "../../../desktop/solo-mode";
import { useDesktopUnsavedForm } from "../../../desktop/use-desktop-unsaved-form";
import { useIsMobile } from "../../../hooks/use-is-mobile";
import { isTeamAdmin, useAuthStore } from "../../auth/auth-store";
import {
  SettingsRequestError,
  deleteAccountAvatar,
  getAccount,
  updateAccount,
  uploadAccountAvatar,
  type AccountProfile,
} from "../im-settings-api";
import {
  AvatarCropDialog,
  loadAvatarImageSource,
  type PreparedAvatarSource,
} from "./avatar-crop-dialog";
import { AccountSecurityCard } from "./account-security-card";
import "../settings-surfaces.css";
import "../settings-center.css";

const MAX_AVATAR_FILE_BYTES = 5 * 1024 * 1024;
const ALLOWED_AVATAR_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

/** Render personal identity editing and the account's space and management destinations. */
export function AccountPage() {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const { isSoloOwnerSession } = useSoloWorkspaceState();
  const authUser = useAuthStore((s) => s.user);
  const client = useQueryClient();
  const profileKey = ["settings", "account", "profile", authUser?.id] as const;
  const query = useQuery({
    queryKey: profileKey,
    queryFn: getAccount,
    retry: false,
  });
  // A draft belongs to the editor, so background query refreshes cannot replace it.
  const [draft, setDraft] = useState<string | null>(null);
  const [signatureDraft, setSignatureDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [avatarFeedback, setAvatarFeedback] = useState<{
    kind: "ok" | "error";
    message: string;
  } | null>(null);
  const [cropState, setCropState] = useState<{
    file: File;
    prepared: PreparedAvatarSource;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadButtonRef = useRef<HTMLButtonElement | null>(null);
  const pendingCleanupRef = useRef<(() => void) | null>(null);

  const releasePendingCropUrl = useCallback(() => {
    if (pendingCleanupRef.current) {
      pendingCleanupRef.current();
      pendingCleanupRef.current = null;
    }
  }, []);

  useEffect(() => () => releasePendingCropUrl(), [releasePendingCropUrl]);

  const profile = query.data;
  const signature = signatureDraft ?? profile?.signature ?? "";
  const signatureChanged = signature.trim() !== (profile?.signature ?? "");
  const signatureLength = [...signature.trim()].length;
  const signatureValid = signatureLength <= 80 && !/[\r\n\u2028\u2029]/.test(signature);
  useDesktopUnsavedForm((draft !== null && draft !== (profile?.display_name ?? "")) || signatureChanged || Boolean(cropState));
  useEffect(() => {
    if (!profile || profile.avatar_version === undefined) return;
    const current = useAuthStore.getState().user;
    const uid = profile.user_id || profile.id;
    if (current && current.id === uid && current.avatar_version !== profile.avatar_version) {
      useAuthStore.getState().replaceUser({
        ...current,
        avatar_version: profile.avatar_version,
      });
    }
  }, [profile]);

  function applyProfileUpdate(updated: AccountProfile, source: "avatar" | "profile") {
    // A mutation can finish after logout, even after the original query cache was cleared.
    const current = useAuthStore.getState().user;
    if (!current || current.id !== updated.user_id) return false;

    void client.cancelQueries({ queryKey: profileKey, exact: true });
    client.setQueryData(profileKey, updated);
    useAuthStore.getState().replaceUser({
      ...current,
      ...(source === "profile" ? { display_name: updated.display_name, locale: updated.locale } : {}),
      ...(updated.avatar_version !== undefined ? { avatar_version: updated.avatar_version } : {}),
    });
    if (source === "avatar") {
      evictUserAvatarBlobs(current.id, updated.avatar_version ?? null);
      void client.invalidateQueries({ queryKey: ["company", "members"] });
    }
    return true;
  }

  const formatAvatarMutationError = useCallback(
    (error: unknown) => {
      if (error instanceof SettingsRequestError) {
        if (error.status === 413 || error.status === 415 || error.status === 422) {
          return t("settings.account.avatar.invalidFileError");
        }
        if (error.status === 429) {
          return t("settings.account.avatar.rateLimitedError");
        }
      }
      return t("settings.account.avatar.saveError");
    },
    [t],
  );

  const uploadAvatarMutation = useMutation({
    mutationFn: uploadAccountAvatar,
    onSuccess(updated) {
      if (!applyProfileUpdate(updated, "avatar")) return;
      releasePendingCropUrl();
      setCropState(null);
      setAvatarFeedback({
        kind: "ok",
        message: t("settings.account.avatar.updatedStatus"),
      });
    },
    onError(error) {
      releasePendingCropUrl();
      setCropState(null);
      setAvatarFeedback({
        kind: "error",
        message: formatAvatarMutationError(error),
      });
    },
  });

  const removeAvatarMutation = useMutation({
    mutationFn: deleteAccountAvatar,
    onSuccess(updated) {
      if (!applyProfileUpdate(updated, "avatar")) return;
      setAvatarFeedback({
        kind: "ok",
        message: t("settings.account.avatar.removedStatus"),
      });
    },
    onError(error) {
      setAvatarFeedback({
        kind: "error",
        message: formatAvatarMutationError(error),
      });
    },
  });

  const avatarBusy = uploadAvatarMutation.isPending || removeAvatarMutation.isPending;

  const openFilePicker = () => {
    if (avatarBusy) return;
    fileInputRef.current?.click();
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size === 0) {
      setAvatarFeedback({
        kind: "error",
        message: t("settings.account.avatar.emptyError"),
      });
      return;
    }
    if (!ALLOWED_AVATAR_TYPES.has(file.type) || file.size > MAX_AVATAR_FILE_BYTES) {
      setAvatarFeedback({
        kind: "error",
        message: t("settings.account.avatar.invalidFileError"),
      });
      return;
    }
    releasePendingCropUrl();
    try {
      const { prepared, cleanup } = await loadAvatarImageSource(file);
      pendingCleanupRef.current = cleanup;
      setAvatarFeedback(null);
      setCropState({ file, prepared });
    } catch {
      releasePendingCropUrl();
      setAvatarFeedback({
        kind: "error",
        message: t("settings.account.avatar.decodeError"),
      });
    }
  };

  const name = draft ?? profile?.display_name ?? "";
  const dirty = profile !== undefined && (name.trim() !== profile.display_name || signatureChanged);
  const valid = name.trim().length > 0;
  const mutation = useMutation({
    mutationFn: updateAccount,
    onSuccess(updated) {
      if (!applyProfileUpdate(updated, "profile")) return;
      void client.invalidateQueries({ queryKey: ["person-profile", updated.user_id, updated.user_id] });
      setDraft(null);
      setSignatureDraft(null);
      setSaved(true);
    },
  });
  const member = authUser?.membership_status ?? "pending";
  const teamState =
    member === "active"
      ? isTeamAdmin(authUser)
        ? "admin"
        : "member"
      : member;
  const computerCount = (
    profile?.owned_node_ids ??
    authUser?.owned_node_ids ??
    []
  ).length;
  const displayName = profile?.display_name ?? authUser?.display_name ?? "";
  const profileUserId = profile?.user_id || profile?.id || authUser?.id || "";
  const effectiveAvatarVersion =
    profile?.avatar_version !== undefined
      ? profile.avatar_version
      : authUser?.avatar_version ?? null;
  const hasCustomAvatar = Boolean(effectiveAvatarVersion);
  const avatarAction = t(hasCustomAvatar ? "settings.account.avatar.change" : "settings.account.avatar.upload");

  return (
    <section className="settings-surface im-account-page">
      <div className="settings-frame">
        {isMobile && (
          <Link
            className="settings-back"
            data-testid="account-page-back"
            to="/me"
          >
            ‹ {t("me.title")}
          </Link>
        )}
        <header className="settings-heading">
          <h1>{t("settings.center.account")}</h1>
          <p>
            {getCurrentLanguage().startsWith("zh")
              ? "管理你的个人头像、昵称签名、登录安全与使用偏好。"
              : "Manage your profile, avatar, sign-in security, and preferences."}
          </p>
        </header>
        {computerCount === 0 && (
          <div className="im-account-onboarding-banner" data-testid="account-onboarding-banner">
            <span className="im-account-onboarding-banner-main">
              <span className="im-account-onboarding-banner-icon" aria-hidden="true">
                <Monitor size={15} />
              </span>
              <span>{t("settings.account.linked.empty")}</span>
            </span>
            <Link className="settings-link settings-setup-link" to="/onboarding">
              {t("onboarding.continue")} →
            </Link>
          </div>
        )}
        {profile ? (
          <form
            aria-label="account-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!dirty || !valid || !signatureValid || avatarBusy || mutation.isPending) return;
              setSaved(false);
              mutation.mutate({
                display_name: name.trim(),
                ...(signatureChanged ? { signature: signature.trim() } : {}),
                default_entry_node_id: profile.default_entry_node_id,
                locale: profile.locale,
              });
            }}
          >
            <section className="settings-card settings-section max-sm:!gap-3 max-sm:!p-4">
              <header>
                <h2>{t("settings.account.identity.heading")}</h2>
              </header>
              <div className="settings-section-content">
                <AvatarIdentities
                  source="names"
                  actors={[
                    {
                      type: "user",
                      id: profileUserId,
                      user_id: profileUserId,
                      display_name: displayName || profile.username,
                      avatar_version: effectiveAvatarVersion,
                    },
                  ]}
                >
                  <div className="settings-identity account-identity-editor">
                    <button
                      type="button"
                      ref={uploadButtonRef}
                      className="account-avatar-trigger"
                      data-testid="account-avatar-trigger"
                      aria-label={avatarAction}
                      title={avatarAction}
                      disabled={avatarBusy || mutation.isPending}
                      onClick={openFilePicker}
                    >
                      <span data-testid="account-avatar">
                        <Avatar id={profileUserId} size={56} />
                      </span>
                      <span className="account-avatar-camera" aria-hidden="true">
                        <Camera size={13} />
                      </span>
                    </button>
                    <div className="account-identity-meta">
                      <strong>{displayName}</strong>
                      <div className="im-account-role-meta" data-testid="account-role-meta">
                        {!isSoloOwnerSession && (
                          <>
                            <span>@{profile.username}</span>
                            <span aria-hidden="true">·</span>
                          </>
                        )}
                        {authUser?.team?.name && (
                          <>
                            <span>{authUser.team.name}</span>
                            <span aria-hidden="true">·</span>
                          </>
                        )}
                        <span className="im-account-role-badge">
                          {t(`settings.account.spaces.states.${authUser?.team_role === "owner" ? "owner" : teamState}`)}
                        </span>
                      </div>
                      <div className="im-account-sub-meta">
                        <span>{t("settings.account.identity.userId")}</span>
                        <code data-testid="account-user-id">
                          {profile.user_id || profile.id}
                        </code>
                        {profile.created_at && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              {t("settings.account.identity.createdAt")}{" "}
                              {new Date(profile.created_at).toLocaleDateString(
                                getCurrentLanguage(),
                              )}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      hidden
                      data-testid="account-avatar-file-input"
                      onChange={(event) => void handleFileChange(event)}
                    />
                    {hasCustomAvatar && (
                      <div className="account-avatar-actions">
                        <button
                          type="button"
                          className="im-btn im-btn-danger-ghost"
                          data-testid="account-avatar-remove-btn"
                          disabled={avatarBusy || mutation.isPending}
                          onClick={() => {
                            setAvatarFeedback(null);
                            removeAvatarMutation.mutate();
                          }}
                        >
                          {t("settings.account.avatar.remove")}
                        </button>
                      </div>
                    )}
                  </div>
                </AvatarIdentities>
                {avatarFeedback && (
                  <p
                    role={avatarFeedback.kind === "error" ? "alert" : "status"}
                    data-testid="account-avatar-feedback"
                    className={`avatar-inline-feedback avatar-inline-feedback--${avatarFeedback.kind}`}
                  >
                    {avatarFeedback.message}
                  </p>
                )}
                <label
                  className="settings-field"
                  htmlFor="account-display-name"
                >
                  {t("settings.account.identity.displayName")}
                </label>
                <input
                  id="account-display-name"
                  className="im-input"
                  value={name}
                  disabled={mutation.isPending}
                  required
                  maxLength={128}
                  aria-invalid={!valid}
                  aria-describedby="account-name-hint"
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setSaved(false);
                    mutation.reset();
                  }}
                />
                <p
                  id="account-name-hint"
                  className={`settings-field-hint ${!valid ? "settings-error-text" : ""}`}
                >
                  {t(
                    valid
                      ? "settings.account.identity.displayNameHint"
                      : "settings.surface.nameRequired",
                  )}
                </p>
                <label className="settings-field" htmlFor="account-signature">
                  {getCurrentLanguage() === "zh" ? "个性签名" : "Signature"}
                </label>
                <input
                  id="account-signature"
                  className="im-input"
                  value={signature}
                  disabled={mutation.isPending}
                  aria-invalid={!signatureValid}
                  aria-describedby="account-signature-hint"
                  onChange={(event) => {
                    setSignatureDraft(event.target.value);
                    setSaved(false);
                    mutation.reset();
                  }}
                />
                <p id="account-signature-hint" className={`settings-field-hint ${!signatureValid ? "settings-error-text" : ""}`}>
                  {getCurrentLanguage() === "zh" ? "选填，单行，团队可见" : "Optional, one line, visible to your team"} · {signatureLength}/80
                </p>
                {saved && !dirty && <p role="status" className="settings-success-text mt-3">{t("settings.surface.saved")}</p>}
                {(dirty || mutation.isPending) && (
                  <footer className="settings-card-save-bar" data-testid="account-save-footer">
                    <p role={mutation.isError ? "alert" : "status"} className={mutation.isError ? "settings-error-text" : ""}>
                      {t(mutation.isError ? "settings.surface.saveFailed" : "settings.surface.unsaved")}
                    </p>
                    <div>
                      <button
                        className="im-btn im-btn-muted"
                        type="button"
                        disabled={!dirty || mutation.isPending}
                        onClick={() => {
                          setDraft(null);
                          setSignatureDraft(null);
                          setSaved(false);
                          mutation.reset();
                        }}
                      >
                        {t("settings.account.actions.discard")}
                      </button>
                      <button
                        className="im-btn im-btn-primary"
                        type="submit"
                        disabled={!dirty || !valid || !signatureValid || avatarBusy || mutation.isPending}
                      >
                        {t(
                          mutation.isPending
                            ? "settings.account.actions.saving"
                            : "settings.account.actions.saveAccount",
                        )}
                      </button>
                    </div>
                  </footer>
                )}
              </div>
            </section>
          </form>
        ) : (
          <div className="settings-card settings-state">
            {query.isError ? (
              <>
                <p role="alert">{t("settings.surface.loadFailed")}</p>
                <button
                  type="button"
                  className="im-btn im-btn-muted"
                  onClick={() => void query.refetch()}
                >
                  {t("common.retry")}
                </button>
              </>
            ) : (
              <p role="status">{t("common.loading")}</p>
            )}
          </div>
        )}

        {!isSoloOwnerSession && <AccountSecurityCard />}
        <UsageConsentCard />

        <AvatarCropDialog
          open={Boolean(cropState)}
          prepared={cropState?.prepared ?? null}
          sourceFile={cropState?.file ?? null}
          saving={uploadAvatarMutation.isPending}
          returnFocusRef={uploadButtonRef}
          onReselect={openFilePicker}
          onCancel={() => {
            releasePendingCropUrl();
            setCropState(null);
          }}
          onConfirm={(blob) => {
            uploadAvatarMutation.mutate(blob);
          }}
        />
      </div>
    </section>
  );
}
