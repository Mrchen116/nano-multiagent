import type {
  AgentAllowlistOption,
  AgentCommandOption,
} from "../../settings/agents/im-agent-config-api";
import type { MentionCandidate } from "../chat-types";
import { resolveMentionSpans, type DraftMention } from "./composer-mentions";
import { isOffsetBlockedByTaskLinks, type DraftTaskLink } from "./composer-task-links";

/**
 * feat-430: slash picker candidate model + pure assembly helpers.
 *
 * A candidate is either a built-in command (`/stop`) or an agent skill. The
 * picker补 `/name ` for commands and `/skill:name ` for skills (决策 6); group
 * skills are deduped by SKILL.md `location` and carry their source agents (Q7).
 */

export interface SlashCommandCandidate {
  kind: "command";
  name: string;
  description: string;
  /** Group-only source label for a command scoped to one Agent session. */
  fromAgents?: string[];
  /** Agent to mention when selecting a group-scoped command. */
  targetAgentId?: string;
  /** Agent IDs that support this command (used for single-leading-Agent filtering). */
  agentIds?: string[];
}

export interface SlashSkillCandidate {
  kind: "skill";
  name: string;
  description: string;
  /** SKILL.md path; null when the Gateway payload omitted it (degraded). */
  location: string | null;
  /** Display names of the agents that expose this skill (group source labels). */
  fromAgents: string[];
  /** Agent IDs that expose this skill (used for single-leading-Agent filtering). */
  agentIds?: string[];
}

export type SlashCandidate = SlashCommandCandidate | SlashSkillCandidate;

export interface AgentCommandSource {
  agentId: string;
  agentDisplayName: string;
  commands: ReadonlyArray<AgentCommandOption>;
}

/** Union already-authorized runtime commands across a conversation's agents. */
export function buildSlashCommands(
  perAgent: ReadonlyArray<AgentCommandSource>,
): SlashCommandCandidate[] {
  const byName = new Map<string, SlashCommandCandidate>();
  const perAgentEffort: SlashCommandCandidate[] = [];
  for (const { agentId, agentDisplayName, commands } of perAgent) {
    for (const command of commands) {
      if (command.name === "effort") {
        perAgentEffort.push({
          kind: "command",
          ...command,
          fromAgents: [agentDisplayName],
          targetAgentId: agentId,
          agentIds: [agentId],
        });
        continue;
      }
      const existing = byName.get(command.name);
      if (existing) {
        if (existing.agentIds && !existing.agentIds.includes(agentId)) {
          existing.agentIds.push(agentId);
        }
      } else {
        byName.set(command.name, { kind: "command", ...command, agentIds: [agentId] });
      }
    }
  }
  return [...byName.values(), ...perAgentEffort].sort(
    (a, b) =>
      a.name.localeCompare(b.name) ||
      (a.fromAgents?.[0] ?? "").localeCompare(b.fromAgents?.[0] ?? ""),
  );
}

/**
 * One conversation agent's enabled skills, ready for union/dedup.
 */
export interface AgentEnabledSkills {
  agentId?: string;
  agentDisplayName: string;
  skills: (AgentAllowlistOption & { skill_key?: string })[];
}

/** Resolve the same effective Skill set as runtime discovery under denylist semantics. */
export function resolveEnabledSkills(
  disabledSkills: string[],
  capabilitySkills: AgentAllowlistOption[],
  _selectionMode?: "explicit_denylist",
): AgentAllowlistOption[] {
  return capabilitySkills.filter(skill => !disabledSkills.includes(skill.name));
}

/**
 * Build the deduped skill candidate list across one or more agents (决策 3 / Q7).
 *
 * Same `location` → merged into one row whose `fromAgents` lists every source;
 * different `location` (even same name) → separate rows. When `location` is null
 * (degraded payload), fall back to the name as the dedup key so the picker still
 * renders without crashing — same-named skills then collapse (documented降级).
 * Result is sorted by name for a stable picker order.
 */
export function buildSlashSkills(perAgent: AgentEnabledSkills[]): SlashSkillCandidate[] {
  const byKey = new Map<string, SlashSkillCandidate>();
  for (const { agentId, agentDisplayName, skills } of perAgent) {
    for (const skill of skills) {
      const location = skill.location ?? null;
      const key = skill.skill_key ?? location ?? `name:${skill.name}`;
      const existing = byKey.get(key);
      if (existing) {
        if (!existing.fromAgents.includes(agentDisplayName)) {
          existing.fromAgents.push(agentDisplayName);
        }
        if (agentId) {
          existing.agentIds ??= [];
          if (!existing.agentIds.includes(agentId)) {
            existing.agentIds.push(agentId);
          }
        }
        // Prefer a non-empty description if the first source lacked one.
        if (!existing.description && skill.description) {
          existing.description = skill.description;
        }
        continue;
      }
      byKey.set(key, {
        kind: "skill",
        name: skill.name,
        description: skill.description ?? "",
        location,
        fromAgents: [agentDisplayName],
        ...(agentId ? { agentIds: [agentId] } : {}),
      });
    }
  }
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Parsed slash trigger: bare `/<prefix>` (commands+skills) vs `/skill:<prefix>`, at start or after leading `@mentions`. */
export interface SlashMatch {
  /** UTF-16 start offset of the `/` trigger in the draft. */
  start: number;
  /** UTF-16 end offset covering the full `/` token (extending past mid-token caret). */
  end: number;
  /** True when already in the `/skill:` namespace → filter skills only. */
  skillMode: boolean;
  /** The prefix after `/` or `/skill:`. */
  prefix: string;
  /** True when one or more leading `@mentions` precede the `/` trigger. */
  hasLeadingMention: boolean;
  /** Unique Agent ID when leading bound mentions target a single Agent participant. */
  leadingAgentId: string | null;
  /** All distinct Agent IDs present in leading bound mentions. */
  leadingAgentIds: string[];
}

const LINE_START_SLASH_RE = /^\/(skill:)?([^\s/]*)$/;
const TRAILING_SLASH_RE = /(^|\s)\/(skill:)?([^\s/]*)$/;
const UNBOUND_LEADING_MENTIONS_RE = /^(?:\s*@[^\s@]+)+\s+$/;
const SLASH_TAIL_RE = /^[^\s/]*/;
const BUILT_IN_SLASH_NAMES = new Set(["stop", "new", "compact"]);

/**
 * Detect a slash trigger at the START of the composer or immediately after
 * one or more leading `@mentions` followed by whitespace.
 *
 * Only fires for a collapsed selection (`selectionEnd === cursor`) so range
 * selections and `/` in the middle of prose do not trigger the picker.
 */
export function matchSlashTrigger(
  text: string,
  cursor: number = text.length,
  selectionEnd: number = cursor,
  mentions: readonly DraftMention[] = [],
  mentionCandidates: readonly MentionCandidate[] = [],
  taskLinks: readonly DraftTaskLink[] = [],
): SlashMatch | null {
  if (selectionEnd !== cursor) return null;
  const safeCursor = Math.max(0, Math.min(cursor, text.length));
  const before = text.slice(0, safeCursor);
  const tailExtension = SLASH_TAIL_RE.exec(text.slice(safeCursor))?.[0].length ?? 0;
  const tokenEnd = safeCursor + tailExtension;

  const lineStart = LINE_START_SLASH_RE.exec(before);
  if (lineStart) {
    if (isOffsetBlockedByTaskLinks(text, safeCursor, 0, tokenEnd, taskLinks)) {
      return null;
    }
    return {
      start: 0,
      end: tokenEnd,
      skillMode: Boolean(lineStart[1]),
      prefix: lineStart[2] ?? "",
      hasLeadingMention: false,
      leadingAgentId: null,
      leadingAgentIds: [],
    };
  }

  const tail = TRAILING_SLASH_RE.exec(before);
  if (!tail || !tail[1]) return null;
  const slashStart = tail.index + tail[1].length;
  if (isOffsetBlockedByTaskLinks(text, safeCursor, slashStart, tokenEnd, taskLinks)) {
    return null;
  }
  const leading = before.slice(0, slashStart);

  // Prefer resolved bound mentions so multi-word names like `@Plan Two ` match accurately.
  if (mentions.length > 0) {
    const spans = resolveMentionSpans(before, mentions).filter((span) => span.end <= slashStart);
    let pos = 0;
    const leadingTargetIds = new Set<string>();
    let matchedCount = 0;
    let valid = true;
    for (const span of spans) {
      const gap = leading.slice(pos, span.start);
      if (gap.trim().length > 0) {
        valid = false;
        break;
      }
      leadingTargetIds.add(span.target_id);
      matchedCount += 1;
      pos = span.end;
    }
    const tailGap = leading.slice(pos);
    if (valid && matchedCount > 0 && tailGap.length > 0 && tailGap.trim().length === 0) {
      const leadingAgentIds: string[] = [];
      for (const targetId of leadingTargetIds) {
        const matchedCandidate = mentionCandidates.find(
          (candidate) => candidate.user_id === targetId && candidate.agent_id,
        );
        if (matchedCandidate?.agent_id && !leadingAgentIds.includes(matchedCandidate.agent_id)) {
          leadingAgentIds.push(matchedCandidate.agent_id);
        }
      }
      const leadingAgentId = leadingAgentIds.length === 1 ? leadingAgentIds[0] : null;
      return {
        start: slashStart,
        end: tokenEnd,
        skillMode: Boolean(tail[2]),
        prefix: tail[3] ?? "",
        hasLeadingMention: true,
        leadingAgentId,
        leadingAgentIds,
      };
    }
  }

  // Fallback for unbound/typed leading `@token ` (e.g. pasted `@coder /` or unit callers without mention metadata).
  if (mentions.length === 0 && UNBOUND_LEADING_MENTIONS_RE.test(leading)) {
    return {
      start: slashStart,
      end: tokenEnd,
      skillMode: Boolean(tail[2]),
      prefix: tail[3] ?? "",
      hasLeadingMention: true,
      leadingAgentId: null,
      leadingAgentIds: [],
    };
  }

  return null;
}

export interface FilterSlashCandidatesOptions {
  skills: readonly SlashSkillCandidate[];
  commands?: readonly SlashCommandCandidate[];
  query: string;
  skillMode: boolean;
  isGroup: boolean;
  builtInDescriptions: {
    stop: string;
    new: string;
    compact: string;
  };
  leadingAgentId?: string | null;
  /** Whether `/new` is supported by the resolved target agent(s). Defaults to `true` for compatibility. */
  allowNewCommand?: boolean;
}

function rankByNameMatch<T extends { name: string }>(items: readonly T[], query: string): T[] {
  const q = query.toLowerCase();
  if (!q) return [...items];
  const prefixMatches: T[] = [];
  const substringMatches: T[] = [];
  for (const item of items) {
    const lower = item.name.toLowerCase();
    if (lower.startsWith(q)) {
      prefixMatches.push(item);
    } else if (lower.includes(q)) {
      substringMatches.push(item);
    }
  }
  return [...prefixMatches, ...substringMatches];
}

/**
 * Shared command + skill filter for both `ChatComposer` (empty-match Enter check)
 * and `SlashPicker` (rendering). Matches by command/skill name only with prefix > substring ranking,
 * and scopes group Agent-targeted commands (such as `/effort`) to `leadingAgentId` when present.
 */
export function filterSlashCandidates({
  skills,
  commands: dynamicCommands = [],
  query,
  skillMode,
  isGroup,
  builtInDescriptions,
  leadingAgentId = null,
  allowNewCommand = true,
}: FilterSlashCandidatesOptions): SlashCandidate[] {
  const scopedSkills =
    isGroup && leadingAgentId
      ? skills.filter(
          (skill) =>
            !skill.agentIds ||
            skill.agentIds.length === 0 ||
            skill.agentIds.includes(leadingAgentId),
        )
      : skills;
  const matchedSkills = rankByNameMatch(scopedSkills, query);
  if (skillMode) return matchedSkills;

  const nonBuiltInDynamic = dynamicCommands.filter(
    (command) => !BUILT_IN_SLASH_NAMES.has(command.name),
  );
  const scopedDynamic =
    isGroup && leadingAgentId
      ? nonBuiltInDynamic.filter((command) =>
          command.targetAgentId
            ? command.targetAgentId === leadingAgentId
            : !command.agentIds ||
              command.agentIds.length === 0 ||
              command.agentIds.includes(leadingAgentId),
        )
      : nonBuiltInDynamic;

  const allCommands: SlashCommandCandidate[] = [
    { kind: "command", name: "stop", description: builtInDescriptions.stop },
    ...(allowNewCommand ? [{ kind: "command" as const, name: "new", description: builtInDescriptions.new }] : []),
    { kind: "command", name: "compact", description: builtInDescriptions.compact },
    ...scopedDynamic,
  ];
  const matchedCommands = rankByNameMatch(allCommands, query);
  return [...matchedCommands, ...matchedSkills];
}
