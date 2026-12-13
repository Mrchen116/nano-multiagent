import { classifyDesktopImOrigin, getDesktopImOrigin } from "./desktop-context";

export interface TeamInviteTarget {
  origin: string;
  code: string;
  url: string;
  crossOrigin: boolean;
}

/** Parse a code or canonical invitation without carrying unrelated URL credentials.
 *
 * Args:
 *   raw: Pasted invite code or complete /register?invite= URL.
 *   currentOrigin: Current IM service origin (not the Desktop loopback host).
 * Returns:
 *   A validated service origin, code, canonical URL and cross-service indicator.
 * Throws:
 *   Error: The invitation or target service is not safe and recognizable.
 */
export function parseTeamInviteInput(raw: string, currentOrigin: string): TeamInviteTarget {
  const invalid = () => new Error("invalid_team_invite");
  const current = classifyDesktopImOrigin(currentOrigin);
  if (!current.normalizedOrigin || current.kind === "invalid" || current.kind === "rejected_public_http") throw invalid();
  const input = raw.trim();
  let target: URL;
  let code: string;
  if (/^[A-Za-z0-9_-]{1,64}$/.test(input)) {
    target = new URL("/register", current.normalizedOrigin);
    code = input;
  } else {
    // URL normalizes dot-segments and backslashes; reject those before parsing.
    if (input.includes("\\") || !/^https?:\/\/[^/?#]+\/register\?/i.test(input)) throw invalid();
    try { target = new URL(input); } catch { throw invalid(); }
    if (target.username || target.password || target.hash || target.pathname !== "/register"
      || target.searchParams.getAll("invite").length !== 1
      || [...target.searchParams.keys()].some(key => key !== "invite")) throw invalid();
    code = target.searchParams.get("invite") ?? "";
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(code)) throw invalid();
  }
  const security = classifyDesktopImOrigin(target.origin);
  if (!security.normalizedOrigin || security.kind === "invalid" || security.kind === "rejected_public_http") throw invalid();
  const origin = security.normalizedOrigin;
  return {origin, code, url: `${origin}/register?invite=${encodeURIComponent(code)}`, crossOrigin: origin !== current.normalizedOrigin};
}

/** Open a confirmed invitation in the Desktop host's isolated target workspace.
 *
 * Args:
 *   targetOrigin: Service origin already shown to and confirmed by the user.
 *   code: Invitation code; no current site's credentials are forwarded.
 */
export async function joinDesktopInvite(targetOrigin: string, code: string): Promise<void> {
  const currentOrigin = getDesktopImOrigin();
  if (!currentOrigin) throw new Error("desktop_unavailable");
  const target = parseTeamInviteInput(`${targetOrigin}/register?invite=${encodeURIComponent(code)}`, currentOrigin);
  if (target.crossOrigin) {
    const {switchDesktopServer, applyDesktopWorkspaceSwitchContext} = await import("./desktop-api");
    applyDesktopWorkspaceSwitchContext(await switchDesktopServer(target.origin));
  }
  window.location.assign(`/register?invite=${encodeURIComponent(target.code)}`);
}
