import userEvent from "@testing-library/user-event";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { i18n } from "../../../i18n";
import type { ModelOption } from "./im-agent-config-api";
import {
  ModelReasoningField,
  normalizeReasoningEffort,
  reasoningEffortAfterModelChange,
} from "./model-reasoning-field";

const OPTIONS: ModelOption[] = [
  {
    name: "adjustable",
    provider: "provider-a",
    reasoning: {
      kind: "selectable",
      default: "high",
      levels: ["low", "high", "custom-tier"],
    },
  },
  {
    name: "fixed",
    provider: "provider-b",
    reasoning: { kind: "fixed" },
  },
  { name: "plain", provider: "provider-c" },
];

afterEach(async () => {
  await act(async () => {
    await i18n.changeLanguage("en");
  });
});

describe("ModelReasoningField", () => {
  it("renders only declared levels, localizes known labels, and preserves unknown labels", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ModelReasoningField
        idPrefix="test"
        modelOptions={OPTIONS}
        selectedModel="adjustable"
        value={null}
        onChange={onChange}
      />,
    );

    const select = screen.getByLabelText("Reasoning effort");
    expect(select).toHaveValue("high");
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Low",
      "High",
      "custom-tier",
    ]);

    await user.selectOptions(select, "custom-tier");
    expect(onChange).toHaveBeenCalledWith("custom-tier");
  });

  it("only explains the recommendation when the selected effort differs", () => {
    const field = (value: string | null) => (
      <ModelReasoningField idPrefix="test" modelOptions={OPTIONS}
        selectedModel="adjustable" value={value} onChange={vi.fn()} />
    );
    const {rerender} = render(field(null));
    const select = screen.getByLabelText("Reasoning effort");
    expect(select).not.toHaveAttribute("aria-describedby");
    rerender(field("low"));
    expect(select).toHaveAccessibleDescription("Recommended: High");
    rerender(field("high"));
    expect(screen.queryByText("Recommended: High")).toBeNull();
  });

  it("shows the fixed, platform-default, and absent-descriptor explanations", async () => {
    const { rerender } = render(
      <ModelReasoningField
        idPrefix="test"
        modelOptions={OPTIONS}
        selectedModel={null}
        value={null}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText(/Select a model before configuring reasoning effort/i)).toBeInTheDocument();

    rerender(
      <ModelReasoningField
        idPrefix="test"
        modelOptions={OPTIONS}
        selectedModel="plain"
        value={null}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText(/Not configurable/i)).toBeInTheDocument();

    await act(async () => {
      await i18n.changeLanguage("zh");
    });
    rerender(
      <ModelReasoningField
        idPrefix="test"
        modelOptions={OPTIONS}
        selectedModel="fixed"
        value={null}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText("始终开启 · 模型管理")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "推理强度" })).not.toBeInTheDocument();
  });

  it("keeps a stale draft visible and explains why it cannot be saved", () => {
    render(
      <ModelReasoningField
        idPrefix="test"
        modelOptions={OPTIONS}
        selectedModel="adjustable"
        value="retired-tier"
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("Reasoning effort")).toHaveValue("retired-tier");
    expect(screen.getByRole("alert")).toHaveTextContent(/available efforts changed/i);
  });

  it("keeps a stale fixed-model value until the user explicitly removes it", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ModelReasoningField
        idPrefix="test"
        modelOptions={OPTIONS}
        selectedModel="fixed"
        value="high"
        onChange={onChange}
      />,
    );

    expect(normalizeReasoningEffort(OPTIONS, "fixed", "high")).toBe("high");
    expect(screen.getByRole("alert")).toHaveTextContent(/no longer accepts the saved reasoning effort/i);
    await user.click(screen.getByRole("button", { name: "Remove unavailable reasoning setting" }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("preserves a compatible effort across models and otherwise selects the declared default", () => {
    const nextOptions: ModelOption[] = [
      ...OPTIONS,
      {
        name: "second-adjustable",
        provider: "provider-d",
        reasoning: { kind: "selectable", default: "medium", levels: ["medium", "high"] },
      },
    ];

    expect(reasoningEffortAfterModelChange(nextOptions, "second-adjustable", "high")).toBe("high");
    expect(reasoningEffortAfterModelChange(nextOptions, "second-adjustable", "low")).toBe("medium");
    expect(reasoningEffortAfterModelChange(nextOptions, "fixed", "high")).toBeNull();
  });

  it("localizes off and minimal reasoning levels in both English and Chinese", async () => {
    const options: ModelOption[] = [
      {
        name: "claude-adaptive",
        provider: "custom",
        reasoning: { kind: "selectable", default: "medium", levels: ["off", "minimal", "medium", "max"] },
      },
    ];
    const { rerender } = render(
      <ModelReasoningField
        idPrefix="eff"
        modelOptions={options}
        selectedModel="claude-adaptive"
        value={null}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Off",
      "Minimal",
      "Medium",
      "Maximum",
    ]);

    await act(async () => {
      await i18n.changeLanguage("zh");
    });
    rerender(
      <ModelReasoningField
        idPrefix="eff"
        modelOptions={options}
        selectedModel="claude-adaptive"
        value={null}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "关闭思考",
      "极低",
      "中",
      "最大",
    ]);
  });
});
