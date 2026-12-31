import {
  browserSessionHeader,
  identityRequests,
  type AccountSecurity,
  type AuthConfig,
  type AuthUser,
  type BrowserSession,
  type CreateSoloPairingInput,
  type IdentityRequest,
  type InviteCodeItem,
  type LoginInput,
  type OAuthProviderName,
  type PairRedeemInput,
  type RegisterInput,
  type SetupInput,
  type SoloDeviceItem,
  type SoloPairingResponse,
  type SoloTeamHostingState,
  type UpdateSoloTeamHostingInput,
} from '@nano/product-contracts/im-identity-http';
import { fetchImHttp } from '@nano/product-contracts/im-http-wire';
import { authFetch } from './auth-fetch';

export const AUTH_REQUEST_TIMEOUT_MS = 10_000;

function apiBase() {
  return (import.meta.env.VITE_IM_API_BASE_URL ?? "").replace(/\/$/, "");
}

export function withBase(path: string) {
  return `${apiBase()}${path}`;
}

export class AuthApiError extends Error {
  status: number;
  detail: string;
  code?: string;
  retryAfter: number;
  constructor(status: number, detail: string, retryAfter = 0, code?: string) {
    super(`auth request failed: ${status} (${detail})`);
    this.name = "AuthApiError";
    this.status = status;
    this.detail = detail;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/** Bound an authentication network operation so half-open connections cannot stall hydration or session locks. */
export async function withAuthRequestTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs = AUTH_REQUEST_TIMEOUT_MS
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const reason = new DOMException("Authentication request timed out", "TimeoutError");
      controller.abort(reason);
      reject(reason);
    }, timeoutMs);
  });
  try {
    const pending = operation(controller.signal);
    pending.catch(() => undefined);
    return await Promise.race([pending, timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function parseErrorResponse(res: Response): Promise<AuthApiError> {
  const text = await res.text();
  let detail = text || res.statusText;
  let code: string | undefined;
  try {
    const parsed = JSON.parse(text) as { detail?: string | { code?: string; message?: string } };
    if (typeof parsed.detail === "string" && parsed.detail.length > 0) {
      detail = parsed.detail;
    } else if (parsed.detail && typeof parsed.detail === "object") {
      code = typeof parsed.detail.code === "string" ? parsed.detail.code : undefined;
      detail = parsed.detail.message || code || detail;
    }
  } catch {
    // ignore json parse failure; raw text is the detail
  }
  return new AuthApiError(res.status, detail, Number(res.headers.get("Retry-After")) || 0, code);
}

async function sendSession<T>(request: IdentityRequest<T>): Promise<T> {
  return withAuthRequestTimeout(async (signal) => {
    const res = await fetchImHttp(withBase(request.path), { ...request.init, signal }, request.path);
    if (!res.ok) throw await parseErrorResponse(res);
    return request.decode(await res.json());
  });
}

async function sendAuthed<T>(request: IdentityRequest<T>): Promise<T> {
  const res = await authFetch(request.path, request.init);
  if (!res.ok) throw await parseErrorResponse(res);
  return request.decode(await res.json());
}

export function getAuthConfig(): Promise<AuthConfig> {
  return sendSession(identityRequests.config());
}

/** Preview an invitation before presenting a registration form.
 *
 * Args:
 *   code: Invitation supplied by the team link.
 *   agent: Optional target digital employee ID carried by a contextual share link.
 * Returns:
 *   Whether it is valid, the public team name, and optional public agent summary.
 */
export function previewInvite(code: string, agent?: string) {
  return sendSession(identityRequests.invitePreview(code, agent));
}

/** Redeem an invitation for the signed-in pending or rejected account.
 *
 * Args:
 *   code: Invitation for the current team.
 * Returns:
 *   The updated account and team projection.
 */
export function redeemInvite(code: string) {
  return sendAuthed(identityRequests.redeemInvite(code));
}

export function sendEmailCode(input: {
  purpose: "register" | "password_reset";
  email: string;
  invite_code?: string;
  locale?: string;
}) {
  return sendSession(identityRequests.sendEmailCode(input));
}

export function login(input: LoginInput) {
  return sendSession(identityRequests.login(input));
}

export function register(input: RegisterInput) {
  return sendSession(identityRequests.register(input));
}

export function setupInitialAdmin(input: SetupInput) {
  return sendSession(identityRequests.setup(input));
}

export function confirmPasswordReset(input: { email: string; code: string; new_password: string }) {
  return sendSession(identityRequests.confirmPasswordReset(input));
}

export function inspectResetLink(token: string) {
  return sendSession(identityRequests.inspectResetLink(token));
}

export function confirmResetLink(token: string, newPassword: string) {
  return sendSession(identityRequests.confirmResetLink(token, newPassword));
}

export function oauthExchange(code: string, client: "web" | "desktop" = "web") {
  return sendSession(identityRequests.oauthExchange(code, client));
}

export function oauthStartUrl(
  provider: OAuthProviderName,
  options: { returnTo?: string; inviteCode?: string; locale?: string } = {},
): string {
  const query = new URLSearchParams({ client: "web" });
  if (options.returnTo) query.set("return_to", options.returnTo);
  if (options.inviteCode) query.set("invite_code", options.inviteCode);
  if (options.locale) query.set("locale", options.locale);
  return withBase(`/im/v1/auth/oauth/${encodeURIComponent(provider)}/start?${query.toString()}`);
}

export function refreshTokens() {
  return sendSession(identityRequests.refresh());
}

export function logoutApi() {
  return sendSession(identityRequests.logout());
}

export function getMe(): Promise<AuthUser> {
  return sendAuthed(identityRequests.me());
}

export function getAccountSecurity(): Promise<AccountSecurity> {
  return sendAuthed(identityRequests.security());
}

/** Call POST /im/v1/me/password directly with an explicit Bearer token (avoiding re-entering authFetch inside withSessionLock). */
export async function changePasswordWithToken(
  input: {
    current_password?: string;
    new_password: string;
  },
  accessToken: string,
): Promise<BrowserSession> {
  const req = identityRequests.changePassword(input);
  const res = await withAuthRequestTimeout((signal) =>
    fetchImHttp(withBase(req.path), {
      ...req.init,
      signal,
      credentials: "include",
      headers: {
        ...(req.init.headers as Record<string, string> | undefined),
        Authorization: `Bearer ${accessToken}`,
        [browserSessionHeader.name]: browserSessionHeader.value,
      },
    }),
  );
  if (!res.ok) throw await parseErrorResponse(res);
  return req.decode(await res.json());
}

export function sendBindEmailCode(input: { email: string; locale?: string }) {
  return sendAuthed(identityRequests.sendBindEmailCode(input));
}

export function confirmBindEmail(input: { email: string; code: string }): Promise<AccountSecurity> {
  return sendAuthed(identityRequests.confirmBindEmail(input));
}

export async function startOAuthLink(provider: OAuthProviderName, returnTo = "/settings/account"): Promise<{ authorize_url: string }> {
  const req = identityRequests.startOAuthLink(provider, returnTo);
  const res = await authFetch(req.path, {
    ...req.init,
    credentials: "include",
    headers: {
      ...(req.init.headers as Record<string, string> | undefined),
      [browserSessionHeader.name]: browserSessionHeader.value,
    },
  });
  if (!res.ok) throw await parseErrorResponse(res);
  return req.decode(await res.json());
}

export function unlinkOAuth(provider: OAuthProviderName): Promise<AccountSecurity> {
  return sendAuthed(identityRequests.unlinkOAuth(provider));
}

export function createMemberResetLink(userId: string): Promise<{ reset_url: string; expires_at: string }> {
  return sendAuthed(identityRequests.createMemberResetLink(userId));
}

export function claimPublishedInvite(ref: string) {
  return sendAuthed(identityRequests.claimPublishedInvite(ref));
}

export function listProtectedInvites() {
  return sendAuthed(identityRequests.protectedInvites());
}

export function claimProtectedInvite(id: string) {
  return sendAuthed(identityRequests.claimProtectedInvite(id));
}

export function revokeProtectedInvite(id: string) {
  return sendAuthed(identityRequests.revokeProtectedInvite(id));
}

export function listInvites(): Promise<{ invites: InviteCodeItem[] }> {
  return sendAuthed(identityRequests.invites());
}

export function createInvite(input: {
  note?: string;
  max_uses?: number | null;
  expires_in_hours?: number | null;
}): Promise<InviteCodeItem> {
  return sendAuthed(identityRequests.createInvite(input));
}

export function revokeInvite(inviteId: string): Promise<InviteCodeItem> {
  return sendAuthed(identityRequests.revokeInvite(inviteId));
}

export type {
  CreateSoloPairingInput,
  PairRedeemInput,
  SoloDeviceItem,
  SoloPairingResponse,
  SoloTeamHostingState,
  UpdateSoloTeamHostingInput,
};

export function redeemPairingCode(input: PairRedeemInput) {
  return sendSession(identityRequests.pairRedeem(input));
}

export function createSoloPairing(input: CreateSoloPairingInput): Promise<SoloPairingResponse> {
  return sendAuthed(identityRequests.createSoloPairing(input));
}

export function listSoloDevices(): Promise<{ items: SoloDeviceItem[] }> {
  return sendAuthed(identityRequests.soloDevices());
}

export function revokeSoloDevice(deviceId: string): Promise<{ revoked: true; device_id: string }> {
  return sendAuthed(identityRequests.revokeSoloDevice(deviceId));
}

export function getSoloTeamHosting(): Promise<SoloTeamHostingState> {
  return sendAuthed(identityRequests.soloTeamHosting());
}

export function updateSoloTeamHosting(input: UpdateSoloTeamHostingInput): Promise<SoloTeamHostingState> {
  return sendAuthed(identityRequests.updateSoloTeamHosting(input));
}
