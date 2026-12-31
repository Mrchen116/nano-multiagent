import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { i18n } from "../../../i18n";
import { AgentModelField } from "./agent-model-field";

vi.mock("../models/model-services-panel", () => ({
  ModelServicesPanel: ({node}: {node:{node_id:string}}) => <div>管理 {node.node_id}</div>,
}));

beforeEach(async () => { await i18n.changeLanguage("zh"); });

function field() {
  const change = vi.fn();
  const refresh = vi.fn(async () => {});
  const submit = vi.fn();
  render(<MemoryRouter><QueryClientProvider client={new QueryClient()}>
    <form onSubmit={submit}>
      <AgentModelField draft={{main_runtime:"dsh",default_model:"old",reasoning_effort:null,model_fallbacks:[]}}
        models={[{name:"old",provider:"local"}]} platformDefaultModel="old"
        setupNode={{nodeId:"computer-2",name:"第二台",refresh}}
        onMainRuntimeChange={vi.fn()} reasoning={{idPrefix:"setup"}} onChange={change}/>
    </form>
  </QueryClientProvider></MemoryRouter>);
  return {change,refresh,submit};
}

it("opens setup for the selected computer and returns without changing the assistant or submitting its form",async()=>{
  const {change,refresh,submit}=field();
  const select=screen.getByLabelText("默认模型");
  fireEvent.change(select,{target:{value:"__add_model__"}});
  expect(await screen.findByText("管理 computer-2")).toBeVisible();
  fireEvent.click(screen.getByRole("button",{name:"返回"}));
  await waitFor(()=>expect(refresh).toHaveBeenCalledOnce());
  expect(select).toHaveValue("old");
  expect(change).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});
it("keeps fallback setup available even when every existing model is already selected",async()=>{
  field();
  fireEvent.click(screen.getByRole("button",{name:/备用/}));
  fireEvent.click(screen.getByRole("button",{name:"添加模型服务"}));
  expect(await screen.findByText("管理 computer-2")).toBeVisible();
});
