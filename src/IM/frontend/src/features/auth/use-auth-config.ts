import { useCallback, useEffect, useState } from "react";
import type { AuthAdmissionMode, AuthConfig } from "@nano/product-contracts/im-identity-http";
import { AuthApiError, getAuthConfig } from "./auth-api";

export const DEFAULT_AUTH_CONFIG: AuthConfig = {
  registration_mode: "open",
  email_enabled: false,
  email_verification_required: false,
  password_reset_mode: "admin",
  oauth_providers: [],
  setup_required: false,
  team_name: "",
  team_welcome_note: null,
  public_application_enabled: false,
  admission_mode: undefined,
  open_join_capacity_reached: false,
};

/** Resolve the effective uninvited admission mode for both new and legacy IM servers. */
export function effectiveAdmissionMode(config: AuthConfig): AuthAdmissionMode {
  if (config.admission_mode) return config.admission_mode;
  return config.public_application_enabled ? "approval_required" : "invite_only";
}

let cachedConfig: AuthConfig | null = null;
let configRequest: Promise<AuthConfig> | null = null;

/** Reload the shared capability snapshot after changing team settings. */
export function invalidateAuthConfig() {
  cachedConfig = null;
  window.dispatchEvent(new Event("crewden:auth-config-changed"));
}


/** Read the currently cached instance auth config without triggering a network request. */
export function getCachedAuthConfig(): AuthConfig | null {
  return cachedConfig;
}

/** Mark initial setup as completed in the local auth config cache so auth pages never loop back to /setup. */
export function markAuthSetupCompleted() {
  cachedConfig = { ...(cachedConfig ?? DEFAULT_AUTH_CONFIG), setup_required: false };
}

/** Reset cached auth config (used by tests to isolate scenarios). */
export function resetAuthConfigCache() {
  cachedConfig = null;
}

/** Prime cached auth config for focused form tests that stub only submit endpoints. */
export function setAuthConfigCacheForTest(config: AuthConfig | null) {
  cachedConfig = config;
}

/** Load instance authentication capabilities from GET /im/v1/auth/config with retry on transient failure. */
export function useAuthConfig(enabled = true, revalidateOnMount = false) {
  const [config, setConfig] = useState<AuthConfig | null>(cachedConfig);
  const [loading, setLoading] = useState<boolean>(enabled && (revalidateOnMount || cachedConfig === null));
  const [error, setError] = useState<boolean>(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const next = await (configRequest ??= getAuthConfig().finally(() => { configRequest = null; }));
      cachedConfig = next;
      setConfig(next);
    } catch (err) {
      // Legacy pre-feat-854 IM servers return 404 for /im/v1/auth/config; adopt classic defaults quietly.
      if (err instanceof AuthApiError && err.status === 404) {
        cachedConfig = DEFAULT_AUTH_CONFIG;
        setConfig(DEFAULT_AUTH_CONFIG);
        setError(false);
      } else {
        setError(true);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    if (cachedConfig) {
      setConfig(cachedConfig);
      setLoading(false);
      if (revalidateOnMount) void load();
      return;
    }
    void load();
  }, [enabled, load, revalidateOnMount]);

  useEffect(() => {
    if (!enabled) return;
    const reload = () => { void load(); };
    window.addEventListener("crewden:auth-config-changed", reload);
    return () => window.removeEventListener("crewden:auth-config-changed", reload);
  }, [enabled, load]);

  useEffect(() => {
    if (!enabled || !error) return;
    const handleOnline = () => {
      void load();
    };
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("online", handleOnline);
    };
  }, [enabled, error, load]);

  return { config, loading, error, retry: load };
}
