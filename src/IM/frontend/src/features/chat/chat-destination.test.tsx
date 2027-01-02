import { useQuery } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguage } from "../../i18n";
import { agentNode, nodeCapabilities, savedAgentConfig } from "../../test/agent-settings-fixtures";
import { completedMessage, testConversation } from "../../test/chat-records";
import { createTestQueryClient, withMemoryDataRouter } from "../../test/query-providers";
import { TEST_ACCESS_TOKEN, TEST_AUTH_USER } from "../../test/render-router";
import { useAuthStore } from "../auth/auth-store";
import * as config from "../settings/agents/im-agent-config-api";
import { TaskEditor } from "../tasks/task-editor";
import * as chat from "./chat-api";
import { ForwardMessageModal } from "./components/forward-message-modal";
import { NewChatModal } from "./components/new-chat-modal";
import * as contacts from "./contacts-api";

const viewer = TEST_AUTH_USER.id;
const human = {kind:"human", user_id:"user-2", display_name:"Eve", username:"eve"} as const;
const target = testConversation("dm", "Eve", viewer, {can_write:true});
const source = testConversation("source", "Original", viewer, {can_write:false});
const message = completedMessage({id:"original",conversation_id:source.id,sender:{type:"user",id:viewer},content:"Private note"});
const close = vi.fn();

function Forward() {
  const {data} = useQuery({queryKey:["chat","conversations"],queryFn:chat.listConversations});
  return <ForwardMessageModal open sourceConversation={source} sourceMessage={message} conversations={data ?? []}
    selfUserId={viewer} onClose={close} onForwarded={vi.fn()} />;
}

function mount(element: React.ReactNode) {
  const client = createTestQueryClient();
  render(withMemoryDataRouter(client,element));
  return client;
}

beforeEach(() => {
  setLanguage("zh");
  useAuthStore.getState().setSession({user: TEST_AUTH_USER,access_token:TEST_ACCESS_TOKEN});
  vi.spyOn(contacts,"listContacts").mockResolvedValue([human]);
  vi.spyOn(chat,"listConversations").mockResolvedValue([]);
  vi.spyOn(chat,"getConversation").mockResolvedValue(target);
  vi.spyOn(chat,"createConversation").mockResolvedValue(target);
  vi.spyOn(chat,"createMessage").mockResolvedValue(message);
});

afterEach(() => {
  vi.restoreAllMocks();
  close.mockClear();
  useAuthStore.getState().clear();
});

it("keeps the forward note and source, returns only a visible writable chat and waits for confirmation", async () => {
  const client = mount(<Forward/>);
  await userEvent.type(screen.getByTestId("forward-note-input"),"For review");
  await userEvent.type(screen.getByTestId("forward-target-search"),"Missing");
  await userEvent.click(screen.getByRole("button",{name:"清空搜索"}));
  await userEvent.click(screen.getByRole("button",{name:"发起聊天"}));
  await screen.findByRole("button",{name:/Eve/});
  await userEvent.keyboard("{Escape}");
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByTestId("forward-note-input")).toHaveValue("For review");
  await userEvent.click(screen.getByRole("button",{name:"发起聊天"}));
  vi.mocked(chat.listConversations).mockResolvedValue([{...target, external_source:"wechat"}]);
  await userEvent.click(await screen.findByRole("button",{name:/Eve/}));
  await screen.findByRole("alert");
  expect(chat.createMessage).not.toHaveBeenCalled();
  vi.mocked(chat.listConversations).mockResolvedValue([target]);
  await userEvent.click(screen.getByRole("button",{name:/Eve/}));
  expect(await screen.findByRole("option",{name:/Eve/})).toHaveAttribute("aria-selected","true");
  await waitFor(() => expect(screen.getByTestId("forward-note-input")).toHaveFocus());
  expect(screen.getByText("Private note")).toBeVisible();
  expect(screen.getByTestId("forward-note-input")).toHaveValue("For review");
  expect(chat.createMessage).not.toHaveBeenCalled();
  vi.mocked(chat.createMessage).mockRejectedValueOnce(Object.assign(new Error("forbidden"), {status:403}));
  await userEvent.click(screen.getByTestId("forward-submit-btn"));
  expect(await screen.findByRole("alert")).toHaveTextContent("重新选择");
  expect(chat.createMessage).toHaveBeenCalledWith(expect.objectContaining({conversationId:"dm",content:expect.stringContaining("For review")}));
  expect(screen.getByTestId("forward-submit-btn")).toBeDisabled();
  await userEvent.click(screen.getByRole("option",{name:/Eve/}));
  client.setQueryData(["chat","conversations"],[{...target,can_write:false}]);
  await waitFor(() => expect(screen.getByTestId("forward-submit-btn")).toBeDisabled());
  expect(screen.getByTestId("forward-note-input")).toHaveValue("For review");
});

it("keeps multistep edits and restores the conversation field after cancel and selection", async () => {
  mount(<TaskEditor target={{initialTitle:"Launch"}} onClose={close} onSaved={vi.fn()}/>);
  const description = screen.getAllByRole("textbox").find(field => field.tagName === "TEXTAREA")!;
  await userEvent.type(description,"Keep this plan");
  await userEvent.click(screen.getByRole("button",{name:"发起聊天"}));
  await userEvent.click(await screen.findByRole("button",{name:"取消"}));
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue("Keep this plan")).toBeVisible();
  await userEvent.click(screen.getByRole("button",{name:"发起聊天"}));
  vi.mocked(chat.listConversations).mockResolvedValue([target]);
  await userEvent.click(await screen.findByRole("button",{name:/Eve/}));
  const select = (await screen.findByRole("option",{name:"Eve"})).closest("select");
  expect(select).toHaveValue("dm");
  expect(select).toHaveFocus();
  expect(screen.getByDisplayValue("Keep this plan")).toBeVisible();
  expect(screen.getByDisplayValue("Launch")).toBeVisible();
  expect(close).not.toHaveBeenCalled();
});

it("offers search recovery without management actions to a user without a node", async () => {
  useAuthStore.setState({user:{...TEST_AUTH_USER,owned_node_ids:[]}});
  mount(<NewChatModal onClose={close} onSelect={vi.fn()}/>);
  await userEvent.click(screen.getByRole("tab",{name:"助手"}));
  await userEvent.type(screen.getByRole("searchbox"),"Muse");
  await screen.findByText("没有找到联系人");
  expect(screen.queryByRole("button",{name:"创建助手"})).toBeNull();
  await userEvent.click(screen.getByRole("button",{name:"清空搜索"}));
  expect(screen.getByRole("searchbox")).toHaveValue("");
});

it("returns to contact search on cancel and retries chat creation for the exact new assistant", async () => {
  const agent = {kind:"agent",user_id:"agent-user",agent_id:"muse",display_name:"Muse", owner_id:viewer,
    owner_display_name:"You",node_name:"MacBook",status:"online",work_mode:"global"} as const;
  vi.spyOn(config,"listNodes").mockResolvedValue([{...agentNode({owner_id:viewer}),alias:null,last_error:null,relay_enabled:true,reporting_enabled:true}]);
  vi.spyOn(config,"getNodeCreateState").mockResolvedValue({capabilities:nodeCapabilities({
    model_options:[{name:"model",provider:"openai_compat"}],platform_default_model:"model",
  })});
  vi.spyOn(config,"verifyRuntime").mockResolvedValue({status:"verified",ticket:"verified"});
  vi.spyOn(config,"createNodeAgent").mockResolvedValue({
    ...savedAgentConfig({agent_id:"muse",display_name:"Muse",owner_id:viewer}),model_fallbacks:[],reasoning_effort:null,
  });
  const select = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  mount(<NewChatModal onClose={close} onSelect={select}/>);
  await userEvent.click(screen.getByRole("tab",{name:"助手"}));
  await userEvent.type(screen.getByRole("searchbox"),"Muse");
  await userEvent.click(await screen.findByRole("button",{name:"创建助手"}));
  expect(await screen.findByDisplayValue("Muse")).toBeVisible();
  await userEvent.click(within(screen.getByTestId("agent-create")).getByRole("button",{name:"取消"}));
  expect(screen.getByRole("searchbox")).toHaveValue("Muse");
  expect(screen.getByRole("searchbox")).toHaveFocus();
  await userEvent.click(screen.getByRole("button",{name:"创建助手"}));
  await screen.findByDisplayValue("muse");
  await userEvent.type(screen.getByDisplayValue("Muse")," 2");
  await userEvent.click(within(screen.getByTestId("agent-create")).getByRole("button",{name:"取消"}));
  await userEvent.click(await screen.findByRole("button",{name:"继续编辑"}));
  await userEvent.type(screen.getByDisplayValue("Muse 2"),"{Backspace}{Backspace}");
  const submit = within(screen.getByTestId("agent-create")).getByRole("button",{name:"创建助手"});
  await waitFor(() => expect(submit).toBeEnabled());
  await userEvent.click(submit);
  expect(await screen.findByRole("alert")).toHaveTextContent("助手已创建");
  expect(select).not.toHaveBeenCalled();
  vi.mocked(contacts.listContacts).mockResolvedValue([human,agent]);
  await userEvent.click(screen.getByRole("button",{name:"重试"}));
  await waitFor(() => expect(select).toHaveBeenCalledWith(agent));
  await userEvent.click(await screen.findByRole("button",{name:/Muse/}));
  expect(select).toHaveBeenCalledTimes(2);
  expect(config.createNodeAgent).toHaveBeenCalledTimes(1);
  expect(chat.createConversation).not.toHaveBeenCalled();
});
