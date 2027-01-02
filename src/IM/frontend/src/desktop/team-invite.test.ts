import {afterEach, describe, expect, it, vi} from "vitest";
import {formatInviteInputDisplay, parseTeamInviteInput, joinDesktopInvite} from "./team-invite";
import {setDesktopBootContextForTest} from "./desktop-context";

const {switchServer, applyContext} = vi.hoisted(() => ({switchServer: vi.fn(), applyContext: vi.fn()}));
vi.mock("./desktop-api", () => ({switchDesktopServer:switchServer,applyDesktopWorkspaceSwitchContext:applyContext}));

const origin = "https://current.example.com";
const originalLocation = window.location;
afterEach(() => {
  setDesktopBootContextForTest(undefined);
  Object.defineProperty(window,"location",{configurable:true,value:originalLocation});
  vi.clearAllMocks();
});

describe("team invitations", () => {
  it("resolves plain codes and canonical links without moving between crews implicitly", () => {
    expect(parseTeamInviteInput(" ABCD-EFGH ",origin)).toEqual({origin,code:"ABCD-EFGH",url:`${origin}/register?invite=ABCD-EFGH`,crossOrigin:false});
    expect(parseTeamInviteInput("https://other.example.com/register?invite=ABCD-EFGH",origin)).toMatchObject({origin:"https://other.example.com",crossOrigin:true});
    expect(parseTeamInviteInput("http://192.168.1.9:8011/register?invite=ABCD-EFGH",origin)).toMatchObject({origin:"http://192.168.1.9:8011",crossOrigin:true});
  });

  it.each([
    "javascript:alert(1)", "data:text/html,test", "http://public.example.com/register?invite=ABCD",
    "https://user:secret@team.example.com/register?invite=ABCD", "https://team.example.com/else?invite=ABCD",
    "https://team.example.com/foo/../register?invite=ABCD", "https://team.example.com/register?invite=ABCD#token",
    "https://team.example.com/register?invite=ABCD&access_token=secret", "https://team.example.com/register?invite=A&invite=B",
    "https://team.example.com/register?invite=", "https://team.example.com\\register?invite=ABCD",
  ])("rejects unsafe or unrecognizable input %s", input => {
    expect(() => parseTeamInviteInput(input,origin)).toThrow("invalid_team_invite");
  });

  it("switches the host with only the target origin, then enters the invitation route", async () => {
    setDesktopBootContextForTest({imOrigin:origin,contextEpoch:1,platform:"darwin-arm64"});
    const assign = vi.fn();
    Object.defineProperty(window,"location",{configurable:true,value:{...originalLocation,assign}});
    const next = {im_origin:"https://target.example.com",context_epoch:2};
    switchServer.mockResolvedValue(next);
    await joinDesktopInvite("https://target.example.com","ABCD-EFGH");
    expect(switchServer).toHaveBeenCalledExactlyOnceWith("https://target.example.com");
    expect(applyContext).toHaveBeenCalledExactlyOnceWith(next);
    expect(assign).toHaveBeenCalledExactlyOnceWith("/register?invite=ABCD-EFGH");
  });

  it("keeps the current local workspace when redeeming its own invitation", async () => {
    setDesktopBootContextForTest({imOrigin:origin,contextEpoch:1,platform:"darwin-arm64",workspaceMode:"solo",storageKey:"solo://local"});
    const assign = vi.fn();
    Object.defineProperty(window,"location",{configurable:true,value:{...originalLocation,assign}});
    await joinDesktopInvite(origin,"ABCD-EFGH");
    expect(switchServer).not.toHaveBeenCalled();
    expect(assign).toHaveBeenCalledWith("/register?invite=ABCD-EFGH");
  });
});

describe("parseTeamInviteInput optional agent query param", () => {
  it("preserves a valid optional agent query param and rejects invalid or duplicate agent params", () => {
    const parsed = parseTeamInviteInput(
      "https://team.example.com/register?invite=crw_8f2a&agent=code-reviewer.v1",
      "https://current.example.com",
    );
    expect(parsed).toEqual({
      origin: "https://team.example.com",
      code: "crw_8f2a",
      agentId: "code-reviewer.v1",
      url: "https://team.example.com/register?invite=crw_8f2a&agent=code-reviewer.v1",
      crossOrigin: true,
    });

    expect(() =>
      parseTeamInviteInput(
        "https://team.example.com/register?invite=crw_8f2a&agent=bad/agent",
        "https://current.example.com",
      ),
    ).toThrow("invalid_team_invite");
    expect(() =>
      parseTeamInviteInput(
        "https://team.example.com/register?invite=crw_8f2a&agent=a1&agent=a2",
        "https://current.example.com",
      ),
    ).toThrow("invalid_team_invite");
    expect(
      parseTeamInviteInput(
        "http://10.44.222.88:8011/register?invite=TEAM-99&team=%E7%A0%94%E5%8F%91%E5%B0%8F%E5%88%86%E9%98%9F",
        "https://current.example.com",
      ),
    ).toEqual({
      origin: "http://10.44.222.88:8011",
      code: "TEAM-99",
      teamName: "研发小分队",
      url: "http://10.44.222.88:8011/register?invite=TEAM-99",
      crossOrigin: true,
    });
    expect(() =>
      parseTeamInviteInput(
        "https://team.example.com/register?invite=crw_8f2a&agent=a1&extra=1",
        "https://current.example.com",
      ),
    ).toThrow("invalid_team_invite");
  });

  it("decodes Unicode team names for display without breaking special characters or enabling parameter injection", () => {
    const encodedSpecial =
      "http://10.44.222.88:8011/register?invite=TEAM-99&team=R%26D%20%E5%9B%A2%E9%98%9F%20%231%20%2B%20Ops";
    const formatted = formatInviteInputDisplay(encodedSpecial);
    expect(formatted).toContain("团队");
    expect(parseTeamInviteInput(formatted, origin)).toMatchObject({
      origin: "http://10.44.222.88:8011",
      code: "TEAM-99",
      teamName: "R&D 团队 #1 + Ops",
      crossOrigin: true,
    });

    const injected = "https://team.example.com/register?invite=CODE&team=Hi%26agent=target-agent";
    const safeFormatted = formatInviteInputDisplay(injected);
    const parsedInjected = parseTeamInviteInput(safeFormatted, origin);
    expect(parsedInjected.agentId).toBeUndefined();
    expect(parsedInjected.teamName).toBe("Hi&agent=target-agent");

    const withCreds = "https://user:secret@team.example.com/register?invite=CODE&team=%E5%9B%A2%E9%98%9F";
    expect(formatInviteInputDisplay(withCreds)).toBe(withCreds);
    expect(() => parseTeamInviteInput(formatInviteInputDisplay(withCreds), origin)).toThrow("invalid_team_invite");
  });
});
