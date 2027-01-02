import { createTestQueryClient, withMemoryRouter } from "../../test/query-providers";
import { testAuthUser } from "../../test/auth-user";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AGENTS_RAIL_WIDTH_STORAGE_KEY,
  PEOPLE_SIDEBAR_WIDTH_STORAGE_KEY,
} from "../../hooks/use-resizable-pane-width";

import { setLanguage } from "../../i18n";
import { useAuthStore } from "../auth/auth-store";
import type { UserStreamSubscriber } from "../../realtime/user-stream/user-stream-runtime";
import { useMembershipCache } from "../chat/use-membership-cache";
import { PeopleDirectoryPage } from "./people-directory-page";

let stream: UserStreamSubscriber;
vi.mock("../../realtime/user-stream", () => ({
  subscribeUserStream(subscriber: UserStreamSubscriber) {
    stream = subscriber;
    return () => {};
  },
}));

function LivePeople() {
  useMembershipCache();
  return <PeopleDirectoryPage />;
}

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

function renderPeoplePage(path = "/people") {
  const client = createTestQueryClient();
  return render(
    withMemoryRouter(
      client,
      <Routes>
        <Route path="/people/:userId?" element={<LivePeople />} />
        <Route path="/chat/:conversationId" element={<div>Opened DM</div>} />
        <Route path="/settings/agents/:agentId" element={<div>Opened Agent Profile</div>} />
        <Route path="/settings/company" element={<div>Company Admin</div>} />
        <Route path="/settings/account" element={<div>Account Settings</div>} />
      </Routes>,
      { initialEntries: [path] },
    )
  );
}

describe("PeopleDirectoryPage", () => {
  beforeEach(async () => {
    await act(async () => setLanguage("en"));
    useAuthStore.getState().setSession({
      access_token: "token",
      user: testAuthUser("u-self", "alex", "Alex Chen", { owner_id: "o-self" })
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
    useAuthStore.getState().clear();
  });

  it("keeps rows minimal, previews self and opens the selected person’s assistants", async () => {
    const user = userEvent.setup();
    const postBodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/im/v1/people")) {
          const q = new URL(url, "http://im.test").searchParams.get("q");
          const self = {
            person: {user_id:"u-self", kind:"human", display_name:"Alex Chen", username:"alex"},
            agents: [],
          };
          const lin = {
            person: {user_id:"u-lin", kind:"human", display_name:"Lin Xia", username:"linxia"},
            agents: [
              {
                user_id: "pa-lin",
                kind: "agent",
                role: "personal",
                agent_id: "lin-pa",
                owner_id: "o-lin",
                owner_user_id: "u-lin",
                display_name: "Lin Assistant",
                status: "online",
              },
              {
                user_id: "ag-qa",
                kind: "agent",
                agent_id: "qa-bot",
                owner_id: "o-lin",
                owner_user_id: "u-lin",
                display_name: "QA Inspector",
                status: "online",
              },
            ],
          };
          if (url.endsWith("/u-self")) return jsonResponse(self);
          if (url.endsWith("/u-lin")) return jsonResponse({...lin, person:{...lin.person,signature:"Let's collaborate"}});
          return jsonResponse({items:q ? [lin] : [self, lin], next_cursor:null});
        }
        if (url.endsWith("/im/v1/conversations") && init?.method === "POST") {
          postBodies.push(JSON.parse(String(init.body)));
          return jsonResponse({
            id:"dm-1",title:"Lin Assistant",type:"direct",direct_kind:"user-agent",participants:[],participant_ids:[],
            owner_id:"u-self",creator_id:"u-self",created_at:"2026-01-01",is_pinned:false,is_muted:false,unread_count:0,
            last_message_preview:null,last_message_at:null,
          });
        }
        return new Response(null, { status: 404 });
      })
    );

    renderPeoplePage();
    expect(await screen.findByText("2 members")).toBeVisible();
    expect(screen.getByRole("link", { name: "Manage members" })).toHaveAttribute("href", "/settings/company");

    const selfRow = screen.getByTestId("person-row-u-self");
    expect(within(selfRow).queryByText("You")).toBeNull();
    expect(within(selfRow).getByRole("link")).toHaveAttribute("href", "/people/u-self");
    expect(await screen.findByRole("link", {name:"Edit profile"})).toHaveAttribute("href","/settings/account");
    expect(screen.queryByRole("button", {name:"Message"})).toBeNull();
    expect(screen.queryByRole("region",{name:"Managed Agents"})).toBeNull();

    const linRow = screen.getByTestId("person-row-u-lin");
    expect(within(linRow).queryByText("@linxia")).toBeNull();
    expect(within(linRow).queryByText("Lin Assistant")).toBeNull();
    await user.click(within(linRow).getByRole("link"));
    expect(await screen.findByText("Let's collaborate")).toBeVisible();
    expect(screen.getByText("@linxia")).toBeVisible();
    expect(screen.getByRole("button", {name:"Message"})).toBeEnabled();
    const managed = screen.getByRole("region", { name: "Managed Agents" });
    expect(within(managed).queryByRole("button", { name: /Lin Assistant/ })).toBeNull();
    expect(within(managed).getByRole("link", { name: /QA Inspector/ })).toHaveAttribute("href", "/settings/agents/qa-bot");
    await user.click(screen.getByRole("button", { name: /Lin Assistant/ }));
    expect(await screen.findByText("Opened DM")).toBeVisible();
    expect(postBodies).toEqual([
      {
        type: "direct",
        title: "Lin Assistant",
        participants: [{ type: "user", id: "u-self" }, { type: "agent", id: "lin-pa" }]
      }
    ]);
  });

  it("keeps People independent of status events, even when a legacy snapshot contains health", async () => {
    const profile = {
      person:{user_id:"lin", kind:"human", display_name:"Lin", username:"lin"},
      agents:[{kind:"agent", user_id:"planner-user", agent_id:"planner", display_name:"Planner",
        status:"online", health:{state:"degraded"}}],
    };
    const read = vi.fn(async (input: RequestInfo | URL) => jsonResponse(String(input).endsWith("/lin")
      ? profile : {items:[profile], next_cursor:null}));
    vi.stubGlobal("fetch", read);
    renderPeoplePage();
    const link = await screen.findByRole("link", {name:/Planner/});
    expect(link.querySelector(".chat-avatar-status")).toBeNull();
    act(() => {
      for (const status of ["offline", "online"]) {
        stream.onEvent({eventType:"agent.status_changed", payload:{agent_id:"planner", status, health:null}});
      }
    });
    expect(link.querySelector(".chat-avatar-status")).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
    await userEvent.click(link);
    expect(await screen.findByText("Opened Agent Profile")).toBeVisible();
  });

  it("restores mobile search after a profile retry and separates matching assistants", async () => {
    vi.stubGlobal("innerWidth", 390);
    const user = userEvent.setup();
    const item = {person:{user_id:"lin",kind:"human",display_name:"Lin",username:"lin"},
      agents:[{user_id:"bot",kind:"agent",agent_id:"qa",display_name:"Lin QA"}]};
    let failed = true;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/lin")
      ? failed ? new Response(null,{status:403}) : jsonResponse(item)
      : jsonResponse({items:[item],next_cursor:null})));
    renderPeoplePage();
    await user.type(screen.getByRole("searchbox"),"Lin");
    expect(await screen.findByRole("link",{name:/Lin QA/})).toHaveAttribute("href","/settings/agents/qa");
    await user.click(within(screen.getByTestId("person-row-lin")).getByRole("link"));
    expect(await screen.findByRole("alert")).toBeVisible();
    failed = false;
    await user.click(screen.getByRole("button",{name:"Retry"}));
    expect(await screen.findByRole("button",{name:"Message"})).toBeEnabled();
    await user.click(screen.getByRole("button",{name:"Back"}));
    expect(screen.getByRole("searchbox")).toHaveValue("Lin");
    expect(screen.getByTestId("person-row-lin")).toBeVisible();
  });

  it("withdraws a deep-linked profile on revocation even if the fresh request fails", async () => {
    vi.stubGlobal("innerWidth", 390);
    let revoked = false;
    vi.stubGlobal("fetch", vi.fn(async () => revoked
      ? new Response(null,{status:403})
      : jsonResponse({person:{user_id:"lin",kind:"human",display_name:"Lin",username:"lin",signature:"Available today"}, agents:[]})));
    renderPeoplePage("/people/lin");
    expect(await screen.findByText("Available today")).toBeVisible();
    revoked = true;
    act(() => stream.onEvent({eventType:"contacts.changed",payload:{},
      contactDelta:{removed_user_ids:["lin"],upserts:[]}}));
    await waitFor(() => expect(screen.queryByText("Available today")).toBeNull(), {timeout:200});
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.queryByRole("button",{name:"Message"})).toBeNull();
  });

  it("requests the next page only on demand, and searches the entire directory with a fresh cursor", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("innerWidth", 390);
    const paths: URL[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://im.test");
      paths.push(path);
      const search = path.searchParams.get("q") || "";
      const cursor = path.searchParams.get("cursor");
      const id = search ? "found" : cursor ? "second" : "first";
      return jsonResponse({
        items:[{person:{user_id:id,kind:"human",display_name:id,username:id},agents:[]}],
        next_cursor:!search && !cursor ? "after-first" : null,
      });
    }));

    renderPeoplePage();
    const first = await screen.findByTestId("person-row-first");
    expect(within(first).getByRole("link")).toBeVisible();
    expect(paths).toHaveLength(1);
    expect(await screen.findByText("1 shown")).toBeVisible();
    await user.click(screen.getByRole("button",{name:"Load more"}));
    expect(await screen.findByTestId("person-row-second")).toBeVisible();
    expect(paths[1]?.searchParams.get("cursor")).toBe("after-first");
    await user.type(screen.getByRole("searchbox"), "remote");
    expect(await screen.findByTestId("person-row-found")).toBeVisible();
    expect(screen.queryByTestId("person-row-second")).toBeNull();
    expect(paths).toHaveLength(3);
    expect(paths.at(-1)?.searchParams.get("q")).toBe("remote");
    expect(paths.at(-1)?.searchParams.has("cursor")).toBe(false);
  });

  it("shows a retryable error state instead of masquerading as empty when contacts fail to load", async () => {
    const user = userEvent.setup();
    let failed = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (failed) return new Response("boom", { status: 503 });
        return jsonResponse({
          items: [{person:{ user_id: "u-self", kind: "human", display_name: "Alex Chen", username: "alex" }, agents:[]}],
          next_cursor: null
        });
      })
    );

    renderPeoplePage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load teammates right now.");
    expect(screen.queryByTestId("people-membership-guide")).toBeNull();
    failed = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("1 members")).toBeVisible();
  });

  it("shows membership guidance without loading people for a pending account", async () => {
    useAuthStore.getState().setSession({
      access_token: "token",
      user: testAuthUser("u-solo", "solo", "Solo User", {
        owner_id: "o-solo",
        membership_status: "pending",
        team_role: "member" as const, is_company_admin: false,
      })
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          items: [{ user_id: "u-solo", kind: "human", display_name: "Solo User", username: "solo" }],
          next_cursor: null
        })
      )
    );

    renderPeoplePage();
    const guide = await screen.findByTestId("people-membership-guide");
    expect(within(guide).getByText("Waiting for team approval")).toBeVisible();
    expect(within(guide).getByRole("link", { name: "View team membership" })).toHaveAttribute("href", "/membership");
    expect(screen.queryByTestId("person-row-u-solo")).toBeNull();
    expect(screen.queryByText(/Public PA/i)).toBeNull();
    expect(screen.queryByText(/No matching teammates/i)).toBeNull();
  });

  it("defaults desktop sidebar to 280px, supports drag/reset independently, and hides splitter on mobile", async () => {
    window.localStorage.setItem(AGENTS_RAIL_WIDTH_STORAGE_KEY, "360");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          items: [{ person: { user_id: "u-self", kind: "human", display_name: "Alex Chen", username: "alex" }, agents: [] }],
          next_cursor: null,
        }),
      ),
    );

    const desktop = renderPeoplePage();
    expect(await screen.findByText("1 members")).toBeVisible();
    const sidebar = screen.getByTestId("people-sidebar");
    const splitter = screen.getByTestId("people-sidebar-splitter");
    expect(sidebar).toHaveStyle({ width: "280px", flexBasis: "280px" });

    fireEvent.pointerDown(splitter, { button: 0, clientX: 280 });
    fireEvent.pointerMove(window, { clientX: 332 });
    fireEvent.pointerUp(window);
    expect(sidebar).toHaveStyle({ width: "332px", flexBasis: "332px" });
    expect(window.localStorage.getItem(PEOPLE_SIDEBAR_WIDTH_STORAGE_KEY)).toBe("332");
    expect(window.localStorage.getItem(AGENTS_RAIL_WIDTH_STORAGE_KEY)).toBe("360");

    fireEvent.doubleClick(splitter);
    expect(sidebar).toHaveStyle({ width: "280px", flexBasis: "280px" });
    expect(window.localStorage.getItem(PEOPLE_SIDEBAR_WIDTH_STORAGE_KEY)).toBe("280");
    desktop.unmount();

    // Mobile viewport (< 768px) omits the desktop splitter and inline width.
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    try {
      renderPeoplePage();
      expect(await screen.findByText("1 members")).toBeVisible();
      const mobileSidebar = screen.getByTestId("people-sidebar");
      expect(screen.queryByTestId("people-sidebar-splitter")).toBeNull();
      expect(mobileSidebar.style.width).toBe("");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });
});
