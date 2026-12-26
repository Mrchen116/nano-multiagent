import { describe, expect, it } from "vitest";

import type { AgentAllowlistOption } from "../../settings/agents/im-agent-config-api";
import {
  buildSlashCommands,
  buildSlashSkills,
  filterSlashCandidates,
  matchSlashTrigger,
  resolveEnabledSkills,
} from "./slash-candidates";

describe("buildSlashCommands (authoritative capability union)", () => {
  it("dedupes commands reported by multiple conversation agents without inventing candidates", () => {
    const out = buildSlashCommands([
      {
        agentId: "reviewer",
        agentDisplayName: "reviewer",
        commands: [
        { name: "workflows", description: "Inspect Workflow runs" },
        { name: "deep-research", description: "Run bundled research" },
      ],
      },
      {
        agentId: "writer",
        agentDisplayName: "writer",
        commands: [
        { name: "workflows", description: "Inspect Workflow runs" },
        { name: "project-review", description: "Run saved review" },
      ],
      },
    ]);

    expect(out).toEqual([
      { kind: "command", name: "deep-research", description: "Run bundled research", agentIds: ["reviewer"] },
      { kind: "command", name: "project-review", description: "Run saved review", agentIds: ["writer"] },
      { kind: "command", name: "workflows", description: "Inspect Workflow runs", agentIds: ["reviewer", "writer"] },
    ]);
  });

  it("returns no Workflow commands when capabilities report none", () => {
    expect(buildSlashCommands([
      { agentId: "a", agentDisplayName: "a", commands: [] },
      { agentId: "b", agentDisplayName: "b", commands: [] },
    ])).toEqual([]);
  });

  it("keeps model-derived effort candidates separate and addressed in groups", () => {
    expect(buildSlashCommands([
      {
        agentId: "planner",
        agentDisplayName: "Planner",
        commands: [{ name: "effort", description: "Set session reasoning effort: low, high" }],
      },
      {
        agentId: "coder",
        agentDisplayName: "Coder",
        commands: [{ name: "effort", description: "Set session reasoning effort: medium, max" }],
      },
    ])).toEqual([
      {
        kind: "command",
        name: "effort",
        description: "Set session reasoning effort: medium, max",
        fromAgents: ["Coder"],
        targetAgentId: "coder",
        agentIds: ["coder"],
      },
      {
        kind: "command",
        name: "effort",
        description: "Set session reasoning effort: low, high",
        fromAgents: ["Planner"],
        targetAgentId: "planner",
        agentIds: ["planner"],
      },
    ]);
  });
});

const skill = (name: string, location: string | null, description = ""): AgentAllowlistOption => ({
  name,
  description,
  location,
});

describe("resolveEnabledSkills (capabilities minus denylist)", () => {
  const caps = [skill("pr-review", "/a"), skill("doc", "/b"), skill("log", "/c")];

  it("excludes disabled skills from capabilities by name", () => {
    const out = resolveEnabledSkills(["log"], caps);
    expect(out.map((s) => s.name)).toEqual(["pr-review", "doc"]);
  });

  it("excludes multiple disabled skills", () => {
    const out = resolveEnabledSkills(["pr-review", "log"], caps);
    expect(out.map((s) => s.name)).toEqual(["doc"]);
    expect(out.some((s) => s.name === "pr-review")).toBe(false);
  });

  it("empty denylist means all discovered skills (runtime parity)", () => {
    const out = resolveEnabledSkills([], caps);
    expect(out.map((s) => s.name)).toEqual(["pr-review", "doc", "log"]);
  });

  it("disabling all discovered skills exposes no skills", () => {
    expect(resolveEnabledSkills(["pr-review", "doc", "log"], caps)).toEqual([]);
  });
});

describe("buildSlashSkills (group union + location dedup)", () => {
  it("merges same-location skills from two agents into one row with both sources", () => {
    const out = buildSlashSkills([
      { agentDisplayName: "code-reviewer", skills: [skill("pr-review", "/shared/pr/SKILL.md")] },
      { agentDisplayName: "test-writer", skills: [skill("pr-review", "/shared/pr/SKILL.md")] },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.name).toBe("pr-review");
    expect(out[0]!.fromAgents).toEqual(["code-reviewer", "test-writer"]);
  });

  it("keeps same-named skills at different locations as separate rows", () => {
    const out = buildSlashSkills([
      { agentDisplayName: "code-reviewer", skills: [skill("doc", "/cr/doc/SKILL.md")] },
      { agentDisplayName: "test-writer", skills: [skill("doc", "/tw/doc/SKILL.md")] },
    ]);
    expect(out).toHaveLength(2);
    expect(out.every((s) => s.name === "doc")).toBe(true);
    expect(out[0]!.fromAgents).toEqual(["code-reviewer"]);
    expect(out[1]!.fromAgents).toEqual(["test-writer"]);
  });

  it("degrades to name dedup when location is null", () => {
    const out = buildSlashSkills([
      { agentDisplayName: "a", skills: [skill("doc", null)] },
      { agentDisplayName: "b", skills: [skill("doc", null)] },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.fromAgents).toEqual(["a", "b"]);
  });

  it("sorts skills by name", () => {
    const out = buildSlashSkills([
      { agentDisplayName: "a", skills: [skill("zeta", "/z"), skill("alpha", "/a")] },
    ]);
    expect(out.map((s) => s.name)).toEqual(["alpha", "zeta"]);
  });
});

describe("matchSlashTrigger", () => {
  it("matches a bare slash at the start", () => {
    expect(matchSlashTrigger("/")).toEqual({
      start: 0,
      end: 1,
      skillMode: false,
      prefix: "",
      hasLeadingMention: false,
      leadingAgentId: null,
      leadingAgentIds: [],
    });
    expect(matchSlashTrigger("/pr")).toEqual({
      start: 0,
      end: 3,
      skillMode: false,
      prefix: "pr",
      hasLeadingMention: false,
      leadingAgentId: null,
      leadingAgentIds: [],
    });
  });

  it("matches the /skill: namespace and supports prefix editing", () => {
    expect(matchSlashTrigger("/skill:d")).toEqual({
      start: 0,
      end: 8,
      skillMode: true,
      prefix: "d",
      hasLeadingMention: false,
      leadingAgentId: null,
      leadingAgentIds: [],
    });
    expect(matchSlashTrigger("/skill:")).toEqual({
      start: 0,
      end: 7,
      skillMode: true,
      prefix: "",
      hasLeadingMention: false,
      leadingAgentId: null,
      leadingAgentIds: [],
    });
  });

  it("does not trigger when text precedes the slash", () => {
    expect(matchSlashTrigger("hello /world")).toBeNull();
  });

  it("does not trigger once a space follows the prefix", () => {
    expect(matchSlashTrigger("/skill:doc ")).toBeNull();
    expect(matchSlashTrigger("/stop ")).toBeNull();
  });
});

it("deduplicates member-visible skills by opaque key without publishing filesystem locations", () => {
  const out = buildSlashSkills([
    { agentDisplayName: "A", skills: [{ name: "review", skill_key: "node-a-review", description: "A review" }] },
    { agentDisplayName: "B", skills: [{ name: "review", skill_key: "node-b-review", description: "B review" }] },
    { agentDisplayName: "C", skills: [{ name: "review", skill_key: "node-a-review", description: "A review" }] },
  ]);
  expect(out).toHaveLength(2);
  expect(out.map(row => row.fromAgents)).toEqual([["A", "C"], ["B"]]);
  expect(out.every(row => row.location === null)).toBe(true);
});

describe("filterSlashCandidates allowNewCommand gating", () => {
  const builtInDescriptions = {
    stop: "Stop current work",
    new: "Start a new session",
    compact: "Compact context",
  };

  it("includes /new by default when allowNewCommand is omitted", () => {
    const out = filterSlashCandidates({
      skills: [],
      query: "",
      skillMode: false,
      isGroup: false,
      builtInDescriptions,
    });
    expect(out.map(item => item.name)).toEqual(["stop", "new", "compact"]);
  });

  it("excludes /new when allowNewCommand is false while preserving /stop, /compact, and skills", () => {
    const out = filterSlashCandidates({
      skills: [{ kind: "skill", name: "pr-review", description: "Review PRs", location: "/a", fromAgents: ["PA"] }],
      query: "",
      skillMode: false,
      isGroup: false,
      builtInDescriptions,
      allowNewCommand: false,
    });
    expect(out.map(item => item.name)).toEqual(["stop", "compact", "pr-review"]);
    expect(
      filterSlashCandidates({
        skills: [],
        query: "new",
        skillMode: false,
        isGroup: false,
        builtInDescriptions,
        allowNewCommand: false,
      }),
    ).toEqual([]);
  });
});
