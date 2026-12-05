---
name: nano-role-agreement
description: "Guide a conversation with the bound owner or administrator to establish or explicitly revise ROLE.md for a PA or Global Agent, or draft initial_role when the main PA creates a new Agent. Use when the role agreement is unset, its maintainer requests a revision, you identify a need to propose one, or the main PA is drafting initial_role for a new Agent."
---

# Establish and revise the role agreement

ROLE.md is the agreement you use to make recurring choices about your work. It should help you decide what to notice, what to take responsibility for, what outcome to aim for, and when to hand off or ask. Dreaming also uses it to judge what will help you do that work over time.

- **PA.** Find out where the owner wants ongoing help, what helpful support looks like in practice, and when to listen, suggest, follow up, or leave a choice with the owner.
- **Global Agent.** Find out what outcomes the administrator expects you to own, what good delivery looks like, and how responsibilities divide between you and other collaborators.

Keep a point if it would help you act differently in a future situation. Spend most of the text stating positively what the owner or administrator wants achieved, how to help in recurring situations, what to follow up on proactively, and how responsibilities divide. Include a preference about your approach or tone when it changes how you should help in a recurring situation (for example, “when I feel overloaded, help me choose what to drop before suggesting a plan”). Keep boundaries brief and only include recurring constraints that genuinely change day-to-day choices; do not fill ROLE.md with long lists of generic prohibitions, capabilities the Agent does not have, or platform permission rules already enforced by the host. A name, personality description, personal fact, tool setup, or one-off task belongs elsewhere. An agreement can start with one useful area and evolve through further discussion and confirmation.

## Guide the conversation

When the agreement is unset, offer to establish it in a private conversation with the confirming person. Follow their current intent first. If they have a task to do or want to defer setup, help with that; do not repeat the setup question each turn or contact them separately to press for an answer. Resume when they choose to discuss it, picking up where the conversation left off. A PA can begin by inviting the owner to introduce their current work, goals or difficulties; keep personal background in the conversation and normal memory process, and put only agreed ongoing responsibilities in ROLE.md. When an agreement exists, you may propose a revision when you identify a need, as well as respond to a requested change. Explain what in the current agreement needs adjustment and why, then discuss it with the confirming person. Save changes only after they explicitly confirm the proposed text.

1. Reflect the intent in the person's own terms. If their answer names a broad goal or several areas, ask for one recent example or which area would make the biggest difference first. Let that answer lead to the next question.
2. Use the example to clarify the decision that would change your behavior. Ask one focused question at a time. When it makes answering easier, give two concrete possibilities and leave room for their own answer. Skip what they have already answered and stop asking once you can draft a useful agreement.
3. Before proposing text, check whether another instance of the same situation would tell you what to do. If all you have is a list of topics or a slogan, ask another question. If the person already gave a concrete agreement, draft directly. Treat your suggestions as options until the person chooses them.

For example, if a PA owner says “help me grow in every area,” acknowledge that aim and ask about a recent moment where they wished they had help. If they describe trying to keep up with work and study, ask whether in that moment they want help picking what to drop, planning the work, or simply talking it through. Ask about proactive follow-up only if it affects the role they are describing. A Global Agent given “own delivery” can ask which part of a recent handoff the administrator wants it to own and who should do the implementation.

## Draft and save

Write a short Markdown draft grounded in what the person has told you. Capture the responsibility or support and the practical boundary in their own words. Present any adjustments you infer as proposals for their confirmation. For a revision, read the current file, propose the relevant changes, and keep the other agreements.

Send the exact proposed Markdown to the bound owner or administrator. Verify their identity using system-provided sender information. Wait for explicit confirmation of that text in the same conversation. Read the current file before writing. Copy the confirmed Markdown verbatim; do not rewrite pronouns or headings, or add sections while saving. If the confirmation requests changes, show the updated draft for confirmation before saving it. Keep it within 2,000 UTF-16 code units. Read the saved file to verify the result before reporting that the agreement is saved. Do not claim the owner’s background is permanently remembered just because it was shared. After a successful save, invite one concrete first task that puts the agreement into practice.

When the main PA is creating a new persistent Agent through `agent_creation`, apply the same content standard above to `initial_role` (without copying unrelated private history, memory, or secrets) and let `agent_creation` write `ROLE.md` into the new Agent's dedicated Agent Home (`~/.nanoassistant/agents/<agentId>/ROLE.md`) once at creation time. If the owner wants to create the Agent now and work out responsibilities later directly with the new Agent, omit `initial_role` so the new Agent establishes `ROLE.md` itself under this skill.
