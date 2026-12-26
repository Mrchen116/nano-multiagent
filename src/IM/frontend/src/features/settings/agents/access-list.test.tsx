import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../../../i18n";
import en from "../../../i18n/en.json";
import zh from "../../../i18n/zh.json";
import { agentToolChoices } from "./capability-editor";
import { PillSelector } from "./pill-selector";

describe("Capability tool 3-category locks, search, and unified plugin copy", () => {
  beforeEach(() => {
    setLanguage("zh");
  });

  const featureDefs = [
    {
      key: "task_graph",
      label_i18n: "features.task_graph",
      default_on: true,
      requires: { features: [], tools: ["task_graph"], skills: [] },
    },
    {
      key: "plugin_management",
      label_i18n: "features.plugin_management",
      default_on: true,
      requires: { features: [], tools: ["plugin_manager"], skills: [] },
    },
  ];

  it("marks fixed, feature-required, active plugin (ON+locked), and manager-off plugin (OFF+locked) distinctly and keeps them clickable", () => {
    const onToggle = vi.fn();
    const tools = [
      { name: "bash", description: "Run commands" },
      { name: "send_message", description: "Send chat messages" },
      { name: "task_graph", description: "Manage task graphs" },
      {
        name: "github_create_pr",
        description: "Create PRs",
        source_group: "workspace" as const,
        enabled: true,
        plugin_bundle: "github-tools",
        plugin_title: { zh: "GitHub 工具集", en: "GitHub Tools" },
      },
      {
        name: "jira_sync",
        description: "Sync Jira",
        source_group: "workspace" as const,
        enabled: false,
        plugin_bundle: "jira-bridge",
        plugin_title: "Jira Bridge",
      },
    ];

    const choices = agentToolChoices(
      tools,
      ["bash", "send_message", "task_graph", "plugin_manager"],
      ["send_message"],
      [],
      featureDefs,
      { task_graph: true, plugin_management: true },
    );

    render(
      <PillSelector
        testId="pill-selector-tools"
        label="工具"
        {...choices}
        onToggleOption={onToggle}
      />,
    );

    fireEvent.click(screen.getByTestId("pill-selector-tools-toggle"));

    const bashBtn = screen.getByRole("button", { name: "bash" });
    const sendBtn = screen.getByRole("button", { name: "send_message" });
    const taskBtn = screen.getByRole("button", { name: "task_graph" });
    const ghBtn = screen.getByRole("button", { name: "github_create_pr" });
    const jiraBtn = screen.getByRole("button", { name: "jira_sync" });

    // Ordinary tool: unlocked
    expect(bashBtn).not.toHaveAttribute("data-locked");
    expect(bashBtn).toHaveAttribute("aria-pressed", "true");

    // 1. Fixed capability: ON + locked + "基础"
    expect(sendBtn).toHaveAttribute("data-locked", "true");
    expect(sendBtn).toHaveAttribute("aria-pressed", "true");
    expect(sendBtn).not.toBeDisabled();

    // 2. Feature-required capability: ON + locked + "特性依赖"
    expect(taskBtn).toHaveAttribute("data-locked", "true");
    expect(taskBtn).toHaveAttribute("aria-pressed", "true");
    expect(taskBtn).not.toBeDisabled();

    // 3a. Active workspace plugin tool: ON + locked + "插件"
    expect(ghBtn).toHaveAttribute("data-locked", "true");
    expect(ghBtn).toHaveAttribute("aria-pressed", "true");
    expect(ghBtn).not.toBeDisabled();

    // 3b. Inactive workspace plugin tool: OFF + locked + "插件"
    expect(jiraBtn).toHaveAttribute("data-locked", "true");
    expect(jiraBtn).toHaveAttribute("aria-pressed", "false");
    expect(jiraBtn).not.toBeDisabled();

    expect(screen.getByText("基础")).toBeInTheDocument();
    expect(screen.getByText("特性依赖")).toBeInTheDocument();
    expect(screen.getAllByText("插件")).toHaveLength(2);

    // Clicking locked controls still dispatches onToggleOption so the 2s floating toast triggers
    fireEvent.click(ghBtn);
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ name: "github_create_pr" }), false);
    fireEvent.click(jiraBtn);
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ name: "jira_sync" }), true);
  });

  it("marks workspace plugin tools as OFF+locked when plugin_manager is disabled and supports searching by lock tag and plugin name", () => {
    const tools = [
      { name: "bash", description: "Run commands" },
      { name: "send_message", description: "Send chat messages" },
      {
        name: "github_create_pr",
        description: "Create PRs",
        source_group: "workspace" as const,
        enabled: true,
        plugin_bundle: "github-tools",
        plugin_title: { zh: "GitHub 助手插件", en: "GitHub Helper" },
      },
    ];
    // plugin_manager is NOT in effective tools -> plugin_requires_manager (OFF + locked)
    const choices = agentToolChoices(tools, ["bash", "send_message"], ["send_message"], [], featureDefs, {
      task_graph: false,
      plugin_management: false,
    });

    render(
      <PillSelector
        testId="pill-selector-tools"
        label="工具"
        {...choices}
        onToggleOption={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("pill-selector-tools-toggle"));
    const ghBtn = screen.getByRole("button", { name: "github_create_pr" });
    expect(ghBtn).toHaveAttribute("data-locked", "true");
    expect(ghBtn).toHaveAttribute("aria-pressed", "false");

    const searchInput = screen.getByRole("searchbox", { name: "搜索工具" });
    // Search by lock tag
    fireEvent.change(searchInput, { target: { value: "插件" } });
    expect(screen.getByRole("button", { name: "github_create_pr" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "bash" })).not.toBeInTheDocument();

    // Search by plugin display title
    fireEvent.change(searchInput, { target: { value: "GitHub 助手" } });
    expect(screen.getByRole("button", { name: "github_create_pr" })).toBeInTheDocument();

    // Search by plugin bundle name
    fireEvent.change(searchInput, { target: { value: "github-tools" } });
    expect(screen.getByRole("button", { name: "github_create_pr" })).toBeInTheDocument();
  });

  it("keeps plugin page scopeHelp and capabilityFeedback verbs unified in zh and en", () => {
    expect(zh.agents.plugins.scopeHelp).toContain("在此页停用或卸载");
    expect(zh.agents.plugins.scopeHelp).not.toContain("能力管理");
    expect(zh.agents.capabilityFeedback.providedByPlugin).toContain("停用或卸载");
    expect(zh.agents.capabilityFeedback.providedByPluginGeneric).toContain("停用或卸载");

    expect(en.agents.plugins.scopeHelp.toLowerCase()).toContain("disable or uninstall");
    expect(en.agents.plugins.scopeHelp).not.toContain("Capabilities");
    expect(en.agents.capabilityFeedback.providedByPlugin.toLowerCase()).toContain("disable or uninstall");
    expect(en.agents.capabilityFeedback.providedByPluginGeneric.toLowerCase()).toContain("disable or uninstall");
  });
});
