import { classifyDesktopImOrigin, getDesktopImOrigin } from "./desktop-context";

export interface TeamInviteTarget {
  origin: string;
  code: string;
  agentId?: string;
  teamName?: string;
  url: string;
  crossOrigin: boolean;
}

/** Parse a code or canonical invitation without carrying unrelated URL credentials.
 *
 * Args:
 *   raw: Pasted invite code or complete /register?invite= URL (with optional `agent` and `team` query params).
 *   currentOrigin: Current IM service origin (not the Desktop loopback host).
 * Returns:
 *   A validated service origin, code, optional target agent identifier, optional display team name hint, canonical URL and cross-service indicator.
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
  let agentId: string | undefined;
  let teamName: string | undefined;
  if (/^[A-Za-z0-9_-]{1,64}$/.test(input)) {
    target = new URL("/register", current.normalizedOrigin);
    code = input;
  } else {
    // URL normalizes dot-segments and backslashes; reject those before parsing.
    if (input.includes("\\") || !/^https?:\/\/[^/?#]+\/register\?/i.test(input)) throw invalid();
    try { target = new URL(input); } catch { throw invalid(); }
    const keys = [...target.searchParams.keys()];
    if (target.username || target.password || target.hash || target.pathname !== "/register"
      || target.searchParams.getAll("invite").length !== 1
      || target.searchParams.getAll("agent").length > 1
      || target.searchParams.getAll("team").length > 1
      || keys.some(key => key !== "invite" && key !== "agent" && key !== "team")) throw invalid();
    code = target.searchParams.get("invite") ?? "";
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(code)) throw invalid();
    const rawAgent = target.searchParams.get("agent");
    if (rawAgent !== null) {
      if (!/^[A-Za-z0-9._-]{1,128}$/.test(rawAgent)) throw invalid();
      agentId = rawAgent;
    }
    const rawTeam = target.searchParams.get("team");
    if (rawTeam !== null) {
      const cleanedTeam = rawTeam.trim();
      if (!cleanedTeam || [...cleanedTeam].length > 128 || /[\u0000-\u001F\u007F]/.test(cleanedTeam)) throw invalid();
      teamName = cleanedTeam;
    }
  }
  const security = classifyDesktopImOrigin(target.origin);
  if (!security.normalizedOrigin || security.kind === "invalid" || security.kind === "rejected_public_http") throw invalid();
  const origin = security.normalizedOrigin;
  const suffix = agentId ? `&agent=${encodeURIComponent(agentId)}` : "";
  return {
    origin,
    code,
    ...(agentId ? { agentId } : {}),
    ...(teamName ? { teamName } : {}),
    url: `${origin}/register?invite=${encodeURIComponent(code)}${suffix}`,
    crossOrigin: origin !== current.normalizedOrigin,
  };
}

/** Make percent-encoded `team` display names readable when a user pastes an invitation URL. */
export function formatInviteInputDisplay(raw: string): string {
  const trimmed = raw.trim();
  if (!/^https?:\/\/[^/?#]+\/register\?/i.test(trimmed) || !trimmed.includes("%")) return raw;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password || parsed.hash) return raw;
    const verified = parseTeamInviteInput(trimmed, parsed.origin);
    if (!verified.teamName) return raw;
    const parts: string[] = [];
    for (const [k, v] of parsed.searchParams.entries()) {
      if (k === "team") {
        // Keep Unicode team names readable while preserving URL-structural character encoding.
        const safeTeam = v.replace(/[%&#+=\\\r\n\t]/g, (ch) => encodeURIComponent(ch));
        parts.push(`team=${safeTeam}`);
      } else {
        parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
      }
    }
    return `${parsed.origin}${parsed.pathname}?${parts.join("&")}`;
  } catch {
    return raw;
  }
}

/** Open a confirmed invitation in the Desktop host's isolated target workspace.
 *
 * Args:
 *   targetOrigin: Service origin already shown to and confirmed by the user.
 *   code: Invitation code; no current site's credentials are forwarded.
 *   agentId: Optional target digital employee identifier to open after registration.
 */
export async function joinDesktopInvite(targetOrigin: string, code: string, agentId?: string): Promise<void> {
  const currentOrigin = getDesktopImOrigin();
  if (!currentOrigin) throw new Error("desktop_unavailable");
  const suffix = agentId ? `&agent=${encodeURIComponent(agentId)}` : "";
  const target = parseTeamInviteInput(`${targetOrigin}/register?invite=${encodeURIComponent(code)}${suffix}`, currentOrigin);
  if (target.crossOrigin) {
    const {switchDesktopServer, applyDesktopWorkspaceSwitchContext} = await import("./desktop-api");
    applyDesktopWorkspaceSwitchContext(await switchDesktopServer(target.origin));
  }
  const nextSuffix = target.agentId ? `&agent=${encodeURIComponent(target.agentId)}` : "";
  window.location.assign(`/register?invite=${encodeURIComponent(target.code)}${nextSuffix}`);
}
