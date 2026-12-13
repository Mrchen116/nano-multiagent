import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { i18n } from "../../../i18n";
import type { Conversation } from "../chat-types";
import { MentionDirectory } from "./mention-directory";
import { ConversationSidebar } from "./conversation-sidebar";

function conv(over: Partial<Conversation>): Conversation {
  return {
    id: "c?",
    title: "?",
    participants: [],
    participant_ids: [],
    type: "direct",
    direct_kind: "agent",
    owner_id: "user-1",
    creator_id: "user-1",
    is_pinned: false,
    is_muted: false,
    unread_count: 0,
    last_message_preview: null,
    last_message_at: null,
    created_at: "2026-01-01T00:00:00Z",
    run_state: "idle",
    source_agent_id: null,
    source_node_id: null,
    ...over
  };
}

const CONVS: Conversation[] = [
  conv({
    id: "c1",
    title: "Assistant",
    type: "direct",
    direct_kind: "agent",
    unread_count: 2,
    last_message_preview: "Hi",
    participants: [{ type: "user", id: "u1" }, { type: "agent", id: "a1" }]
  }),
  conv({ id: "c2", title: "Sprint Planning", type: "group", direct_kind: null,
    participants: [{ type: "user", id: "u1" }, { type: "agent", id: "a1" }] }),
  conv({ id: "c3", title: "Deploy: agent network", type: "group", direct_kind: null,
    participants: [{ type: "agent", id: "a1" }, { type: "agent", id: "a2" }] }),
  conv({ id: "c4", title: "Planner", type: "direct", direct_kind: "agent" })
];

describe("ConversationSidebar", () => {
  it("refreshes open search snippets when the viewer loses a contact", async () => {
    const viewer = {id: "me", display_name: "Me"};
    const hit = {message_id:"m",conversation_id:"c2",conversation_name:"Sprint Planning",sender_name:"Ana",created_at:"2026-01-01T00:00:00Z"};
    const searchMessages = vi.fn()
      .mockResolvedValueOnce({messages:[{...hit,snippet:"plan @Eve"}]})
      .mockResolvedValueOnce({messages:[{...hit,snippet:"plan @unknown"}]});
    const draw = (visible:boolean) => <MentionDirectory viewer={viewer} contacts={visible ? [{user_id:"eve",display_name:"Eve"}] : []}>
      <ConversationSidebar conversations={CONVS} activeConversationId={null} onSelect={() => {}} onNewGroup={() => {}} searchMessages={searchMessages}/>
    </MentionDirectory>;
    const view = render(draw(true));
    const input = screen.getByRole("searchbox");
    fireEvent.focus(input);
    fireEvent.change(input, {target:{value:"plan"}});
    expect(await screen.findByRole("button", {name:/Ana: plan @Eve/})).toBeVisible();
    view.rerender(draw(false));
    expect(screen.queryByRole("button", {name:/@Eve/})).toBeNull();
    expect(await screen.findByRole("button", {name:/Ana: plan @unknown/})).toBeVisible();
  });

  it('shows message matches alongside conversations, pages and opens the original', async () => {
    const select = vi.fn();
    const searchMessages = vi.fn(async (_q:string, _kind:string, cursor?:string) => cursor
      ? {messages:[{message_id:'m2',thread_root_message_id:'root',conversation_id:'c2',conversation_name:'Sprint Planning',sender_name:'Bob',created_at:'2026-01-01T00:00:00Z',snippet:'plan older'}]}
      : {messages:[{message_id:'m1',conversation_id:'c2',conversation_name:'Sprint Planning',sender_name:'Alice',created_at:'2025-02-01T00:00:00Z',snippet:'plan approved'}],next_cursor:'next'});
    render(<ConversationSidebar conversations={CONVS} activeConversationId={null} onSelect={() => {}} onNewGroup={() => {}} searchMessages={searchMessages} onSelectMessage={select} />);
    vi.useFakeTimers();
    try {
      const input = screen.getByRole('searchbox');
      fireEvent.focus(input);
      fireEvent.change(input, {target: {value: 'plan'}});
      await act(() => vi.advanceTimersByTimeAsync(250));
      const ordinary = screen.getByRole('button', {name:/Alice: plan approved/});
      expect(ordinary).toHaveTextContent('2025');
      expect(screen.getByText('Conversations')).toBeVisible();
      await act(async () => { fireEvent.click(screen.getByRole('button', {name:'Load more'})); });
      fireEvent.click(ordinary);
      expect(select).toHaveBeenCalledWith('c2','m1');
      fireEvent.click(screen.getByRole('button', {name:/Bob: plan older/}));
      expect(select).toHaveBeenCalledWith('c2','m2','root');
      fireEvent.click(screen.getByRole('tab', {name:'Group'}));
      await act(() => vi.advanceTimersByTimeAsync(250));
      expect(searchMessages).toHaveBeenLastCalledWith('plan', 'group', undefined, expect.any(AbortSignal));
    } finally {
      vi.useRealTimers();
    }
  });

  it('restores a search and category after the sidebar is remounted', async () => {
    let saved: {query:string; filter:'all' | 'group'; pages:number; scrollTop:number} = {query:'',filter:'all',pages:1,scrollTop:0};
    const searchMessages = vi.fn(async (_query:string, _kind:string, cursor?:string) => cursor
      ? {messages:[{message_id:'m2',conversation_id:'c2',conversation_name:'Team',sender_name:'Bob',created_at:'2025-01-01',snippet:'plan second'}]}
      : {messages:[{message_id:'m1',conversation_id:'c2',conversation_name:'Team',sender_name:'Alice',created_at:'2025-01-01',snippet:'plan first'}],next_cursor:'next'});
    const props = {conversations:CONVS, activeConversationId:null, onSelect:() => {}, onNewGroup:() => {}, searchMessages};
    const view = render(<ConversationSidebar {...props} onSearchChange={state => { if (state.filter === 'all' || state.filter === 'group') saved = {...state, filter:state.filter}; }} />);
    vi.useFakeTimers();
    try {
      const search = screen.getByRole('searchbox');
      fireEvent.focus(search);
      fireEvent.change(search, {target: {value: 'plan'}});
      fireEvent.click(screen.getByRole('tab', {name:'Group'}));
      await act(() => vi.advanceTimersByTimeAsync(250));
      await act(async () => {fireEvent.click(screen.getByRole('button', {name:'Load more'}));});
      expect(screen.getByRole('button', {name:/Bob: plan second/})).toBeVisible();
      view.unmount();
      render(<ConversationSidebar {...props} initialSearch={saved} />);
      expect(screen.getByRole('searchbox')).toHaveValue('plan');
      expect(screen.getByRole('tab', {name:'Group'})).toHaveAttribute('aria-selected','true');
      await act(() => vi.advanceTimersByTimeAsync(250));
      expect(screen.getByRole('button', {name:/Bob: plan second/})).toBeVisible();
      expect(searchMessages).toHaveBeenLastCalledWith('plan','group','next',expect.any(AbortSignal));
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts at the top when search changes before a saved position is restored', async () => {
    const user = userEvent.setup();
    const searchMessages = vi.fn((query:string) => query === 'old' ? new Promise<never>(() => {}) : Promise.resolve({messages:[]}));
    render(<ConversationSidebar conversations={CONVS} activeConversationId={null} onSelect={() => {}} onNewGroup={() => {}} searchMessages={searchMessages}
      initialSearch={{query:'old',filter:'all',pages:2,scrollTop:300}} />);
    const input = screen.getByRole('searchbox');
    await user.clear(input); await user.type(input,'new');
    expect(await screen.findByText('No results found')).toBeVisible();
    expect(screen.getByRole('list').scrollTop).toBe(0);
  });

  it('distinguishes a failed search from an empty result and retries', async () => {
    const user = userEvent.setup();
    const searchMessages = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({messages:[]});
    render(<ConversationSidebar conversations={CONVS} activeConversationId={null} onSelect={() => {}} onNewGroup={() => {}} searchMessages={searchMessages} />);
    await user.type(screen.getByRole('searchbox'), 'missing');
    expect(await screen.findByRole('alert')).toHaveTextContent('Search failed');
    expect(screen.queryByText('No results found')).toBeNull();
    await user.click(screen.getByRole('button', {name:'Retry'}));
    expect(await screen.findByText('No results found')).toBeVisible();
  });

  it('switches to search without the fixed assistant, finds its conversation and exits to the list', async () => {
    const user = userEvent.setup();
    const personal = conv({id:'pa', title:'Personal assistant'});
    render(<ConversationSidebar conversations={CONVS} searchConversations={[...CONVS, personal]} personalAgentEntry={<div>Fixed assistant entry</div>}
      activeConversationId={null} onSelect={() => {}} onNewGroup={() => {}} searchMessages={async () => ({messages:[]})} />);
    await user.click(screen.getByRole('searchbox'));
    expect(screen.queryByText('Fixed assistant entry')).toBeNull();
    expect(screen.queryByText('Sprint Planning')).toBeNull();
    expect(screen.getByText('Search conversations and messages')).toBeVisible();
    await user.type(screen.getByRole('searchbox'), 'Personal');
    expect(screen.getByRole('button', {name:/Personal assistant/})).toBeVisible();
    await user.click(screen.getByRole('button', {name:'Clear search'}));
    expect(screen.getByText('Search conversations and messages')).toBeVisible();
    expect(screen.queryByText('Fixed assistant entry')).toBeNull();
    await user.click(screen.getByRole('button', {name:'Back to conversations'}));
    expect(screen.getByText('Fixed assistant entry')).toBeVisible();
    expect(screen.getByText('Sprint Planning')).toBeVisible();
  });

  it("renders all conversations under the default 'all' filter", () => {
    render(
      <ConversationSidebar
        conversations={CONVS}
        activeConversationId={null}
        onSelect={() => {}}
        onNewGroup={() => {}}
      />
    );
    expect(screen.getByRole("button", { name: /Assistant/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Sprint Planning/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Deploy: agent network/ })).toBeInTheDocument();
    expect(within(screen.getByTestId("conv-avatar-c2")).getByRole("img", { name: "Group" })).toBeVisible();
    expect(within(screen.getByTestId("conv-avatar-c1")).queryByRole("img", { name: "Group" })).toBeNull();
  });

  it("filters by kind when a tab is selected", async () => {
    const user = userEvent.setup();
    render(<ConversationSidebar conversations={CONVS} activeConversationId={null} onSelect={() => {}} onNewGroup={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Group" }));
    expect(screen.queryByRole("button", { name: /Assistant/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Sprint Planning/ })).toBeInTheDocument();
    // agent-network excluded under Group
    expect(screen.queryByRole("button", { name: /Deploy: agent network/ })).not.toBeInTheDocument();
  });

  it("includes two-Agent directs in Network alongside Agent groups", async () => {
    const user = userEvent.setup();
    const observed = conv({id:"observation",title:"Atlas ↔ Scout",direct_kind:"agent-agent",is_observer:true,can_write:false,participants:[{type:"agent",id:"atlas"},{type:"agent",id:"scout"}]});
    const paObserved = conv({id:"pa-observation",title:"Bob ↔ My PA",direct_kind:"user-agent",is_observer:true,can_write:false,participants:[{type:"user",id:"bob"},{type:"agent",id:"my-pa",role:"personal"}]});
    render(<ConversationSidebar conversations={[...CONVS,observed,paObserved]} activeConversationId={null} onSelect={() => {}} onNewGroup={() => {}} />);

    // Default All tab excludes all read-only observer conversations
    expect(screen.queryByRole("button", {name:/Atlas ↔ Scout/})).toBeNull();
    expect(screen.queryByRole("button", {name:/Bob ↔ My PA/})).toBeNull();
    expect(screen.getByRole("button", {name:/Assistant/})).toBeVisible();

    // Agent tab excludes observer PA directs
    await user.click(screen.getByRole("tab", {name:"Agent"}));
    expect(screen.queryByRole("button", {name:/Bob ↔ My PA/})).toBeNull();
    expect(screen.getByRole("button", {name:/Assistant/})).toBeVisible();

    // Network tab gathers all observer conversations alongside agent-only groups
    await user.click(screen.getByRole("tab", {name:"Network"}));
    expect(screen.getByRole("button", {name:/Atlas ↔ Scout/})).toBeVisible();
    expect(screen.getByRole("button", {name:/Bob ↔ My PA/})).toBeVisible();
    expect(screen.getByRole("button", {name:/Deploy: agent network/})).toBeVisible();
    expect(screen.queryByRole("button", {name:/Assistant/})).toBeNull();

    // Searching in All still finds observer conversations
    await user.click(screen.getByRole("tab", {name:"All"}));
    await user.type(screen.getByRole("searchbox"), "Bob");
    expect(screen.getByRole("button", {name:/Bob ↔ My PA/})).toBeVisible();
  });

  it("filters by search query against title + preview", async () => {
    const user = userEvent.setup();
    render(<ConversationSidebar conversations={CONVS} activeConversationId={null} onSelect={() => {}} onNewGroup={() => {}} />);
    await user.type(screen.getByRole("searchbox"), "plan");
    expect(screen.getByRole("button", { name: /Sprint Planning/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Planner/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Assistant/ })).not.toBeInTheDocument();
  });

  it("invokes onSelect with the clicked conversation id", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<ConversationSidebar conversations={CONVS} activeConversationId={null} onSelect={onSelect} onNewGroup={() => {}} />);
    await user.click(screen.getByRole("button", { name: /Assistant/ }));
    expect(onSelect).toHaveBeenCalledWith("c1");
  });

  it("offers skill selection in the header menu without a persistent footer action", async () => {
    const user = userEvent.setup();
    const onEnterDistillMode = vi.fn();
    render(<ConversationSidebar conversations={CONVS} activeConversationId={null} onSelect={() => {}}
      onNewGroup={() => {}} onEnterDistillMode={onEnterDistillMode} />);
    expect(screen.queryByText("Generate skill")).toBeNull();
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    await user.click(screen.getByRole("menuitem", { name: "Generate skill" }));
    expect(onEnterDistillMode).toHaveBeenCalledWith();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens chat or group creation from one menu", async () => {
    const user = userEvent.setup();
    const onNewGroup = vi.fn();
    const onNewChat = vi.fn();
    const onDiscover = vi.fn();
    render(<ConversationSidebar conversations={CONVS} activeConversationId={null} onSelect={() => {}}
      onNewGroup={onNewGroup} onNewChat={onNewChat} onDiscover={onDiscover} />);
    const trigger = screen.getByRole("button", { name: "New conversation" });
    expect(screen.queryByRole("menu")).toBeNull();
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "New chat" }));
    expect(onNewChat).toHaveBeenCalledOnce();
    expect(onNewGroup).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Create group" }));
    expect(onNewGroup).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("button", {name:"Discover public groups"})).not.toBeInTheDocument();
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", {name:"Discover public groups"}));
    expect(onDiscover).toHaveBeenCalledOnce();
    expect(trigger).toHaveFocus();
  });

  it("supports keyboard navigation and dismisses the creation menu", async () => {
    const user = userEvent.setup();
    render(<ConversationSidebar conversations={CONVS} activeConversationId={null} onSelect={() => {}}
      onNewGroup={() => {}} onNewChat={() => {}} />);
    const trigger = screen.getByRole("button", { name: "New conversation" });
    await user.click(trigger);
    expect(screen.getByRole("menuitem", { name: "New chat" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Create group" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();
    await user.click(trigger);
    await user.click(screen.getByRole("searchbox"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("does not show run-state labels before skill distill mode", () => {
    render(
      <ConversationSidebar
        conversations={[
          conv({ id: "running", title: "Running chat", run_state: "running" })
        ]}
        activeConversationId={null}
        onSelect={() => {}}
        onNewGroup={() => {}}
      />
    );

    expect(screen.queryByText("Running")).not.toBeInTheDocument();
  });

  it("shows checkboxes in skill distill mode and disables running conversations", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    render(
      <ConversationSidebar
        conversations={[
          conv({
            id: "idle",
            title: "Idle chat",
            run_state: "idle",
            source_agent_id: "a1",
            source_node_id: "node-a"
          }),
          conv({
            id: "running",
            title: "Running chat",
            run_state: "running",
            source_agent_id: "a1",
            source_node_id: "node-a"
          })
        ]}
        activeConversationId={null}
        onSelect={() => {}}
        onNewGroup={() => {}}
        distillMode
        selectedDistillConversationIds={new Set()}
        selectedDistillEligibleCount={0}
        onToggleDistillConversation={onToggle}
        onEnterDistillMode={() => {}}
        onCancelDistillMode={() => {}}
        onStartDistill={() => {}}
      />
    );

    const idleCheckbox = screen.getByRole("checkbox", { name: /Idle chat/ });
    const runningCheckbox = screen.getByRole("checkbox", { name: /Running chat/ });
    expect(idleCheckbox).toBeEnabled();
    expect(runningCheckbox).toBeDisabled();
    expect(screen.getByText("Running")).toBeInTheDocument();

    await user.click(idleCheckbox);
    expect(onToggle).toHaveBeenCalledWith("idle");
  });

  it("disables sources hosted by a different Gateway after the first selection", () => {
    render(
      <ConversationSidebar
        conversations={[
          conv({ id: "same", title: "Same Gateway", source_agent_id: "a1", source_node_id: "node-a" }),
          conv({ id: "other", title: "Other Gateway", source_agent_id: "a2", source_node_id: "node-b" }),
        ]}
        activeConversationId={null}
        onSelect={() => {}}
        onNewGroup={() => {}}
        distillMode
        selectedDistillConversationIds={new Set(["same"])}
        selectedDistillSourceNodeId="node-a"
        selectedDistillEligibleCount={1}
        onToggleDistillConversation={() => {}}
        onEnterDistillMode={() => {}}
        onCancelDistillMode={() => {}}
        onStartDistill={() => {}}
      />
    );

    expect(screen.getByRole("checkbox", { name: /Same Gateway/ })).toBeEnabled();
    expect(screen.getByRole("checkbox", { name: /Other Gateway/ })).toBeDisabled();
    expect(screen.getByText("Different Gateway")).toBeInTheDocument();
  });

  it("does not render disabled rows as selected even if their ids are present in selection state", () => {
    render(
      <ConversationSidebar
        conversations={[
          conv({
            id: "missing-transcript",
            title: "Missing transcript",
            run_state: "idle",
            source_agent_id: null,
            source_node_id: null
          })
        ]}
        activeConversationId={null}
        onSelect={() => {}}
        onNewGroup={() => {}}
        distillMode
        selectedDistillConversationIds={new Set(["missing-transcript"])}
        selectedDistillEligibleCount={0}
        onToggleDistillConversation={() => {}}
        onEnterDistillMode={() => {}}
        onCancelDistillMode={() => {}}
        onStartDistill={() => {}}
      />
    );

    const checkbox = screen.getByRole("checkbox", { name: /Missing transcript/ }) as HTMLInputElement;
    expect(checkbox).toBeDisabled();
    expect(checkbox.checked).toBe(false);
    expect(screen.getByRole("button", { name: "Distill to skill" })).toBeDisabled();
  });

  it("opens a right-click menu entry that enters skill distill multi-select", async () => {
    const user = userEvent.setup();
    const onEnter = vi.fn();
    render(
      <ConversationSidebar
        conversations={[
          conv({
            id: "idle",
            title: "Idle chat",
            run_state: "idle",
            source_agent_id: "a1",
            source_node_id: "node-a"
          })
        ]}
        activeConversationId={null}
        onSelect={() => {}}
        onNewGroup={() => {}}
        onEnterDistillMode={onEnter}
      />
    );

    await user.pointer({ keys: "[MouseRight]", target: screen.getByRole("button", { name: /Idle chat/ }) });
    const menu = await screen.findByRole("menu", { name: /Conversation actions/i });
    await user.click(within(menu).getByRole("menuitem", { name: /Distill to skill/i }));

    expect(onEnter).toHaveBeenCalledWith("idle");
  });

  it("shows unread badge on the conversation row when unread_count > 0", () => {
    render(<ConversationSidebar conversations={CONVS} activeConversationId={null} onSelect={() => {}} onNewGroup={() => {}} />);
    const row = screen.getByRole("button", { name: /Assistant/ });
    expect(within(row).getByText("2")).toBeInTheDocument();
  });

  it("focuses search via Cmd/Ctrl+K unless a dialog or distill mode is active, and recalls unchatted contacts", async () => {
    const user = userEvent.setup();
    const startDirect = vi.fn();
    const externalShadow = conv({
      id: "ext-dm",
      title: "Lin Xia (Feishu)",
      type: "direct",
      direct_kind: "user-user",
      external_source: { provider: "feishu", chat_id: "oc_1" } as unknown as Conversation["external_source"],
      participants: [{ type: "user", id: "u1" }, { type: "user", id: "u-lin", display_name: "Lin Xia" }]
    });
    const observedAgentChat = conv({
      id: "obs-agents",
      title: "Atlas ↔ Lin Ops",
      type: "direct",
      direct_kind: "agent-agent",
      is_observer: true,
      can_write: false,
      participants: [{ type: "agent", id: "atlas" }, { type: "agent", id: "lin-ops", display_name: "Lin Ops" }]
    });
    render(
      <ConversationSidebar
        conversations={[...CONVS, externalShadow, observedAgentChat]}
        selfUserId="u1"
        activeConversationId={null}
        onSelect={() => {}}
        onNewGroup={() => {}}
        searchMessages={async () => ({ messages: [] })}
        contacts={[
          { user_id: "u1", kind: "human", display_name: "Me", username: "me" },
          { user_id: "a-ops", kind: "agent", agent_id: "lin-ops", display_name: "Lin Ops", owner_display_name: "Lin Xia" },
          { user_id: "u-lin", kind: "human", display_name: "Lin Xia", username: "linxia" }
        ]}
        onStartDirectChat={startDirect}
      />
    );
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const input = screen.getByRole("searchbox");
    expect(input).toHaveFocus();
    await user.type(input, "@linxia");
    expect(screen.getByText("Contacts")).toBeVisible();
    const linBtn = screen.getByRole("button", { name: /Lin Xia.*@linxia/i });
    expect(linBtn).toBeVisible();
    await user.keyboard("{Enter}");
    expect(startDirect).toHaveBeenCalledWith(expect.objectContaining({ user_id: "u-lin", username: "linxia" }));

    await user.clear(input);
    await user.type(input, "Lin Ops");
    expect(screen.getByRole("button", { name: /Atlas ↔ Lin Ops/ })).toBeVisible();
    // Agent-to-agent observer stream must not suppress direct 1:1 contact recall for Lin Ops.
    expect(screen.getByRole("button", { name: /Lin Ops.*Lin Xia/i })).toBeVisible();
  });

  it("lists unchatted colleagues under the People tab in browse mode", async () => {
    const user = userEvent.setup();
    const startDirect = vi.fn();
    render(
      <ConversationSidebar
        conversations={CONVS}
        selfUserId="u1"
        activeConversationId={null}
        onSelect={() => {}}
        onNewGroup={() => {}}
        contacts={[
          { user_id: "u1", kind: "human", display_name: "Me", username: "me" },
          { user_id: "u-chen", kind: "human", display_name: "Chen Ming", username: "chenming" },
          { user_id: "pa-chen", kind: "agent", role: "personal", agent_id: "pa-c", owner_id: "o-chen", owner_user_id: "u-chen", display_name: "Ming PA" }
        ]}
        onStartDirectChat={startDirect}
      />
    );
    await user.click(screen.getByRole("tab", { name: "People" }));
    expect(screen.queryByText("No conversations")).toBeNull();
    expect(screen.getByText("Teammates")).toBeVisible();
    const row = screen.getByRole("button", { name: /Chen Ming/ });
    expect(row).toHaveTextContent("@chenming");
    expect(row).toHaveTextContent("PA: Ming PA");
    await user.click(row);
    expect(startDirect).toHaveBeenCalledWith(expect.objectContaining({ user_id: "u-chen" }));
  });

  it("caps search contact matches to top 5 with inline expand and caps People tab unchatted colleagues with directory link", async () => {
    const user = userEvent.setup();
    const openDirectory = vi.fn();
    const contacts = [
      { user_id: "u1", kind: "human" as const, display_name: "Me", username: "me" },
      ...Array.from({ length: 8 }, (_, idx) => ({
        user_id: `u-team-${idx + 1}`,
        kind: "human" as const,
        display_name: `Teammate ${idx + 1}`,
        username: `mate${idx + 1}`
      }))
    ];
    render(
      <ConversationSidebar
        conversations={CONVS}
        selfUserId="u1"
        activeConversationId={null}
        onSelect={() => {}}
        onNewGroup={() => {}}
        contacts={contacts}
        onStartDirectChat={vi.fn()}
        onOpenPeopleDirectory={openDirectory}
        searchMessages={async () => ({ messages: [] })}
      />
    );

    // 1. Browse mode under People tab caps unchatted teammates to 6 and shows People directory jump.
    await user.click(screen.getByRole("tab", { name: "People" }));
    expect(screen.getByRole("button", { name: /Teammate 6/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Teammate 7/ })).toBeNull();
    const dirBtn = screen.getByRole("button", { name: /View all in People \(8\)/ });
    await user.click(dirBtn);
    expect(openDirectory).toHaveBeenCalledTimes(1);

    // 2. Search mode caps matched contacts to 5 until expanded in place.
    await user.type(screen.getByRole("searchbox"), "Teammate");
    expect(screen.getByRole("button", { name: /Teammate 5/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Teammate 6/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show all 8 contacts" }));
    expect(screen.getByRole("button", { name: /Teammate 8/ })).toBeVisible();
  });
});

it.each([false, true])("resolves agent/user mentions in preview and search (distill=%s)", async (distillMode) => {
  const conversations = [conv({ id: "mention-chat", title: "Dinner", type: "group", direct_kind: null,
    participants: [{ type: "agent", id: "planner", display_name: "小策" }, { type: "user", id: "u1", display_name: "小陈" }],
    last_message_preview: '<mention type="user" target_id="planner"/> <mention type="user" target_id="u1"/> 准时到。'
  })];
  const props = { conversations, activeConversationId: null, onSelect: () => {}, onNewGroup: () => {}, distillMode };
  const view = render(<ConversationSidebar {...props} />);
  expect(screen.getByText("@小策 @小陈 准时到。")).toBeVisible();
  await userEvent.type(screen.getByRole("searchbox"), "小策");
  expect(screen.getByText("@小策 @小陈 准时到。")).toBeVisible();
  await userEvent.clear(screen.getByRole("searchbox"));
  view.rerender(<ConversationSidebar {...props} conversations={[{ ...conversations[0], participants: [] }]} />);
  expect(screen.getByText("@unknown @unknown 准时到。")).toBeVisible();
  expect(view.container.textContent).not.toContain("<mention");
});


it("renders titled and untitled cards in the conversation list in the selected language", async () => {
  const conversations = [
    conv({id:"titled",title:"Reading group",type:"group",last_message_card:{title:"读书会预算"},last_message_sender_name:"读书会助手"}),
    conv({id:"untitled",title:"Weekend plans",last_message_card:{title:null},last_message_sender_name:"读书会助手"}),
    conv({id:"text",title:"Plans",type:"group",last_message_preview:"周六见",last_message_sender_name:"林悦"})
  ];
  try {
    await act(async()=>{await i18n.changeLanguage("zh");});
    render(<ConversationSidebar conversations={conversations} activeConversationId={null} onSelect={()=>{}} onNewGroup={()=>{}} />);
    expect(screen.getByText("读书会助手: 互动卡片 · 读书会预算")).toBeVisible();
    expect(screen.getByText("互动卡片")).toBeVisible();
    expect(screen.getByText("林悦: 周六见")).toBeVisible();
    await act(async()=>{await i18n.changeLanguage("en");});
    expect(screen.getByText("读书会助手: Interactive card · 读书会预算")).toBeVisible();
    expect(screen.getByText("Interactive card")).toBeVisible();
  } finally {await act(async()=>{await i18n.changeLanguage("en");});}
});

it("renders structured notice previews in the selected language and updates after a normal message", async () => {
  const conversation = conv({id:"notice-chat",title:"Notices",last_message_preview:"· background self-evolution review: skills updated",
    last_message_system_notice:{kind:"self_evolution_review",source_agent_id:"a",source_agent_display_name:"Assistant",updated_targets:["skills"]}});
  const props = {conversations:[conversation],activeConversationId:null,onSelect:()=>{},onNewGroup:()=>{}};
  try {
    await act(async()=>{await i18n.changeLanguage("zh");});
    const view=render(<ConversationSidebar {...props} />);
    expect(screen.getByText("· 后台自进化：技能已更新")).toBeVisible();
    await act(async()=>{await i18n.changeLanguage("en");});
    expect(screen.getByText("· Background self-evolution: skills updated")).toBeVisible();
    view.rerender(<ConversationSidebar {...props} conversations={[{...conversation,last_message_preview:"New user message",last_message_system_notice:null}]} />);
    expect(screen.getByText("New user message")).toBeVisible();
    expect(screen.queryByText("· Background self-evolution: skills updated")).not.toBeInTheDocument();
  } finally {await act(async()=>{await i18n.changeLanguage("en");});}
});
