import XCTest
@testable import NanoIM

final class ChatTextTests: XCTestCase {
    private let members = [ActorRef(type: "agent", id: "planner", display_name: "Plan", user_id: "u_one"), ActorRef(type: "agent", id: "planner2", display_name: "Plan Two", user_id: "u_two")]
    func testGroupCommandTargetsOnlySelectedMemberDespiteAgentIDPrefix() {
        let draft = ChatText.command("new", agentID: "planner2")
        XCTAssertEqual(draft, "@planner2 /new ")
        let wire = ChatText.wire(draft, participants: members)
        XCTAssertEqual(wire, #"<mention type="user" target_id="u_two"/> /new "#)
        XCTAssertFalse(wire.contains("@planner"))
        XCTAssertEqual(ChatText.command("compact", agentID: nil), "/compact ")
    }
    func testSkillUsesCommandNameAndStructuredMentionsDisplayMemberName() {
        XCTAssertEqual(ChatText.skill("review"), "/skill:review ")
        XCTAssertEqual(ChatText.display(#"<mention type="user" target_id="u_two"/> check this"#, participants: members), "@Plan Two check this")
    }
    func testReadableMentionsRouteToMembersWithoutMatchingNamePrefixesOrEmail() {
        let people = members + [ActorRef(type: "user", id: "u_person", display_name: "小陈", user_id: nil)]
        XCTAssertEqual(ChatText.wire("@Plan Two 和 @小陈 hello a@Plan", participants: people),
                       #"<mention type="user" target_id="u_two"/> 和 <mention type="user" target_id="u_person"/> hello a@Plan"#)
    }
    func testAmbiguousDisplayNamesDoNotRouteToAnArbitraryMember() {
        let people = [ActorRef(type: "agent", id: "one", display_name: "Helper", user_id: "u_one"),
                      ActorRef(type: "agent", id: "two", display_name: "Helper", user_id: "u_two")]
        XCTAssertEqual(ChatText.wire("@Helper @two ", participants: people), #"@Helper <mention type="user" target_id="u_two"/> "#)
        XCTAssertEqual(ChatText.mention(people[1], participants: people), "@two")
    }
    func testMentionSelectionAtCaretPreservesEmojiPrefixAndFollowingText() throws {
        // Strict [triggerStart, caret) replacement keeps following prose intact without swallowing it.
        let text = "👋 @pl tail"
        let caret = NSRange(location: ("👋 @pl" as NSString).length, length: 0)
        let completion = try XCTUnwrap(ChatText.completion(text, selection: caret, mentions: true, participants: members))
        XCTAssertEqual(completion.query, "pl")
        let result = ChatText.replacing(text, completion: completion, with: ChatText.mention(members[1], participants: members))
        XCTAssertEqual(result.text, "👋 @Plan Two tail")
        XCTAssertEqual(result.selection.location, ("👋 @Plan Two " as NSString).length)
        XCTAssertEqual(ChatText.wire(result.text, participants: members), #"👋 <mention type="user" target_id="u_two"/> tail"#)
    }

    func testMentionTriggersAfterCJKPunctuationFullWidthAtAndNeverSwallowsFollowingProse() throws {
        // Leading `@` inserted before existing prose must keep "帮我看看" intact.
        let beforeProse = "@帮我看看"
        let startCaret = NSRange(location: 1, length: 0)
        let leadingMatch = try XCTUnwrap(ChatText.completion(beforeProse, selection: startCaret, mentions: true, participants: members))
        XCTAssertEqual(leadingMatch.kind, .mention)
        XCTAssertEqual(leadingMatch.query, "")
        let inserted = ChatText.replacing(beforeProse, completion: leadingMatch, with: ChatText.mention(members[1], participants: members))
        XCTAssertEqual(inserted.text, "@Plan Two 帮我看看")

        // CJK + punctuation + full-width `＠` triggers mention while emails stay ignored.
        for sample in ["你好@", "辛苦，＠", "请@pl"] {
            let caret = NSRange(location: (sample as NSString).length, length: 0)
            let match = try XCTUnwrap(ChatText.completion(sample, selection: caret, mentions: true, participants: members))
            XCTAssertEqual(match.kind, .mention)
        }
        let cjkMid = "你好@帮我看看"
        let midCaret = NSRange(location: ("你好@" as NSString).length, length: 0)
        let midMatch = try XCTUnwrap(ChatText.completion(cjkMid, selection: midCaret, mentions: true, participants: members))
        XCTAssertEqual(ChatText.replacing(cjkMid, completion: midMatch, with: "@Plan Two").text, "你好@Plan Two 帮我看看")

        let email = "alice@example.com"
        XCTAssertNil(ChatText.completion(email, selection: NSRange(location: (email as NSString).length, length: 0), mentions: true, participants: members))
    }

    func testFilterMentionParticipantsSupportsHumanUsernameAndPrefixPriority() {
        let people = [
            ActorRef(type: "user", id: "u_self", display_name: "Me", user_id: "u_self"),
            ActorRef(type: "user", id: "u_sub", display_name: "大明", user_id: "u_sub"),
            ActorRef(type: "user", id: "u_prefix", display_name: "明月", user_id: "u_prefix"),
            ActorRef(type: "user", id: "u_handle", display_name: "张小明", user_id: "u_handle"),
        ]
        let usernames = ["u_handle": "xiaoming"]

        let byDisplay = ChatText.filterMentionParticipants(people, selfID: "u_self", query: "明") { usernames[$0.id] }
        XCTAssertEqual(byDisplay.map(\.id), ["u_prefix", "u_sub", "u_handle"])

        let byUsername = ChatText.filterMentionParticipants(people, selfID: "u_self", query: "xiaoming") { usernames[$0.id] }
        XCTAssertEqual(byUsername.map(\.id), ["u_handle"])
    }

    func testSlashAfterMultiWordAgentMentionScopesCommandsAndSupportsSkillSubstring() throws {
        let commandSets = [
            ChatCommandSet(
                agent_id: "planner",
                display_name: "Plan",
                status: "online",
                skills: [.init(skill_key: "k1", name: "deep-research", description: "Run a saved Workflow")],
                commands: [.init(name: "effort", description: "Plan effort")]
            ),
            ChatCommandSet(
                agent_id: "planner2",
                display_name: "Plan Two",
                status: "online",
                skills: [
                    .init(skill_key: "k2", name: "change-code-review", description: "Review diffs"),
                    .init(skill_key: "k3", name: "review-fast", description: "Fast pass"),
                ],
                commands: [
                    .init(name: "compact", description: "Compact"),
                    .init(name: "effort", description: "Plan Two effort"),
                ]
            ),
        ]

        let text = "@Plan Two /eff"
        let match = try XCTUnwrap(ChatText.completion(text, selection: NSRange(location: (text as NSString).length, length: 0), mentions: true, participants: members))
        XCTAssertEqual(match.kind, .command)
        XCTAssertTrue(match.hasLeadingMention)
        XCTAssertEqual(match.leadingAgentID, "planner2")
        XCTAssertFalse(match.skillMode)

        let choices = ChatText.filterCommandChoices(commandSets, participants: members, isGroup: true, completion: match)
        XCTAssertEqual(choices.map(\.id), ["planner2/effort"])
        XCTAssertEqual(choices.first?.insertion, "/effort")
        XCTAssertEqual(ChatText.replacing(text, completion: match, with: choices[0].insertion).text, "@Plan Two /effort ")

        let skillText = "@Plan Two /skill:rev"
        let skillMatch = try XCTUnwrap(ChatText.completion(skillText, selection: NSRange(location: (skillText as NSString).length, length: 0), mentions: true, participants: members))
        XCTAssertTrue(skillMatch.skillMode)
        XCTAssertEqual(skillMatch.query, "rev")
        let skillChoices = ChatText.filterCommandChoices(commandSets, participants: members, isGroup: true, completion: skillMatch)
        XCTAssertEqual(skillChoices.map(\.label), ["/skill:review-fast", "/skill:change-code-review"])
        XCTAssertEqual(ChatText.replacing(skillText, completion: skillMatch, with: skillChoices[0].insertion).text, "@Plan Two /skill:review-fast ")
    }
    func testCompletionOnlyUsesActualTriggersAndCollapsedSelection() throws {
        for text in ["hello a@pl", "hello /new", "@pl\n"] {
            XCTAssertNil(ChatText.completion(text, selection: NSRange(location: (text as NSString).length, length: 0), mentions: true))
        }
        XCTAssertNil(ChatText.completion("@pl", selection: NSRange(location: 0, length: 3), mentions: true))
        XCTAssertNil(ChatText.completion("@pl", selection: NSRange(location: 3, length: 0), mentions: false))
        let completion = try XCTUnwrap(ChatText.completion("/ne later", selection: NSRange(location: 3, length: 0), mentions: false))
        XCTAssertEqual(completion.kind, .command)
        XCTAssertEqual(completion.query, "ne")
        XCTAssertEqual(ChatText.replacing("/ne later", completion: completion, with: "@planner2 /new").text, "@planner2 /new later")
    }
    func testPlainPreviewUnwrapsTaskLinksTruncatedTailsAndMentions() {
        let full = #"Test User: [完成 Gate 2 评审](/tasks/tg_1?scope=n1&node=n6), 已完成。<mention type="user" target_id="u_two"/>"#
        XCTAssertEqual(ChatText.plainPreview(full, participants: members), "Test User: 完成 Gate 2 评审, 已完成。@Plan Two")

        let truncatedTask = "Test User: [更新团队使用说明](/tasks/tg_360f74dc?scope=..."
        XCTAssertEqual(ChatText.plainPreview(truncatedTask, participants: members), "Test User: 更新团队使用说明")

        let truncatedWeb = "参考 [设计文档](https://example.com/docs/..."
        XCTAssertEqual(ChatText.plainPreview(truncatedWeb, participants: members), "参考 设计文档")

        let truncatedMention = #"Ping <mention type="user" target_id="u_two"#
        XCTAssertEqual(ChatText.plainPreview(truncatedMention, participants: members), "Ping")

        let onlyTruncatedMention = #"<mention type="user" target_id="u_two"#
        XCTAssertEqual(ChatText.plainPreview(onlyTruncatedMention, participants: members), "")
    }

    func testMentionWiringHandlesPunctuationAndCJKPrefixWithoutBreakingEmails() {
        let people = members + [ActorRef(type: "user", id: "u_person", display_name: "小陈", user_id: nil)]
        XCTAssertEqual(
            ChatText.wire("@小陈，帮我看看", participants: people),
            #"<mention type="user" target_id="u_person"/>，帮我看看"#
        )
        XCTAssertEqual(
            ChatText.wire("@Plan Two, please check!", participants: people),
            #"<mention type="user" target_id="u_two"/>, please check!"#
        )
        XCTAssertEqual(
            ChatText.wire("请@小陈：确认一下", participants: people),
            #"请<mention type="user" target_id="u_person"/>：确认一下"#
        )
        // Emails and ASCII prefix collisions must remain untouched.
        XCTAssertEqual(ChatText.wire("mail a@Plan and @PlanTwo", participants: people), "mail a@Plan and @PlanTwo")
    }

    func testWireSupportsCJKImmediatelyAfterAndFullWidthAtAndSymbols() {
        let people = members + [ActorRef(type: "user", id: "u_person", display_name: "小陈", user_id: nil)]
        XCTAssertEqual(
            ChatText.wire("@Plan帮我看看", participants: people),
            #"<mention type="user" target_id="u_one"/>帮我看看"#
        )
        XCTAssertEqual(
            ChatText.wire("＠Plan Two 你好", participants: people),
            #"<mention type="user" target_id="u_two"/> 你好"#
        )
        XCTAssertEqual(
            ChatText.wire("Ask @Plan. Also @Plan+1 and @Plan-请看", participants: people),
            #"Ask <mention type="user" target_id="u_one"/>. Also <mention type="user" target_id="u_one"/>+1 and <mention type="user" target_id="u_one"/>-请看"#
        )
        XCTAssertEqual(
            ChatText.wire("email a@Plan and @PlanTwo stay", participants: people),
            "email a@Plan and @PlanTwo stay"
        )
    }

    func testGroupSlashPreservesHumanLeadingMentionAndUsesReadableOrSafeTarget() throws {
        let human = ActorRef(type: "user", id: "u_xm", display_name: "张小明", user_id: "u_xm")
        let allParticipants = members + [human]
        let commandSets = [
            ChatCommandSet(
                agent_id: "planner",
                display_name: "Plan",
                status: "online",
                skills: [.init(skill_key: "shared_k", name: "review", description: "Shared review")],
                commands: [.init(name: "effort", description: "Plan effort")]
            ),
            ChatCommandSet(
                agent_id: "planner2",
                display_name: "Plan Two",
                status: "online",
                skills: [.init(skill_key: "shared_k", name: "review", description: "Shared review")],
                commands: [.init(name: "effort", description: "Plan Two effort")]
            ),
        ]

        // `@张小明 /eff` -> preserves `@张小明 ` and inserts readable `@Plan Two /effort` (no double `@@`).
        let humanLead = "@张小明 /eff"
        let match = try XCTUnwrap(ChatText.completion(humanLead, selection: NSRange(location: (humanLead as NSString).length, length: 0), mentions: true, participants: allParticipants))
        XCTAssertTrue(match.hasLeadingMention)
        XCTAssertNil(match.leadingAgentID)
        XCTAssertTrue(match.leadingAgentIDs.isEmpty)
        let choices = ChatText.filterCommandChoices(commandSets, participants: allParticipants, isGroup: true, completion: match)
        XCTAssertEqual(choices.count, 2)
        XCTAssertEqual(choices[1].insertion, "@Plan Two /effort")
        XCTAssertEqual(ChatText.replacing(humanLead, completion: match, with: choices[1].insertion).text, "@张小明 @Plan Two /effort ")

        // `@张小明 @Plan Two /eff` -> single leading agent scoped to planner2, no duplicate `@Plan Two`.
        let mixedLead = "@张小明 @Plan Two /eff"
        let mixedMatch = try XCTUnwrap(ChatText.completion(mixedLead, selection: NSRange(location: (mixedLead as NSString).length, length: 0), mentions: true, participants: allParticipants))
        XCTAssertEqual(mixedMatch.leadingAgentID, "planner2")
        XCTAssertEqual(mixedMatch.leadingAgentIDs, ["planner2"])
        let mixedChoices = ChatText.filterCommandChoices(commandSets, participants: allParticipants, isGroup: true, completion: mixedMatch)
        XCTAssertEqual(mixedChoices.map(\.id), ["planner2/effort"])
        XCTAssertEqual(mixedChoices[0].insertion, "/effort")
        XCTAssertEqual(ChatText.replacing(mixedLead, completion: mixedMatch, with: mixedChoices[0].insertion).text, "@张小明 @Plan Two /effort ")

        // Two leading agents -> both in `leadingAgentIDs`, selecting either skips duplicate `@` prefix.
        let multiLead = "@Plan @Plan Two /eff"
        let multiMatch = try XCTUnwrap(ChatText.completion(multiLead, selection: NSRange(location: (multiLead as NSString).length, length: 0), mentions: true, participants: allParticipants))
        XCTAssertNil(multiMatch.leadingAgentID)
        XCTAssertEqual(multiMatch.leadingAgentIDs, ["planner", "planner2"])
        let multiChoices = ChatText.filterCommandChoices(commandSets, participants: allParticipants, isGroup: true, completion: multiMatch)
        XCTAssertEqual(multiChoices.map(\.insertion), ["/effort", "/effort"])

        // Skill deduplication across agents merges `source`.
        let skillLead = "/skill:rev"
        let skillMatch = try XCTUnwrap(ChatText.completion(skillLead, selection: NSRange(location: (skillLead as NSString).length, length: 0), mentions: true, participants: allParticipants))
        let skillChoices = ChatText.filterCommandChoices(commandSets, participants: allParticipants, isGroup: true, completion: skillMatch)
        XCTAssertEqual(skillChoices.count, 1)
        XCTAssertEqual(skillChoices[0].source, "Plan, Plan Two")

        // Ambiguous display names safely fall back to `@agent_id` without double `@@`.
        let dupes = [
            ActorRef(type: "agent", id: "one", display_name: "Helper", user_id: "u_one"),
            ActorRef(type: "agent", id: "two", display_name: "Helper", user_id: "u_two"),
        ]
        let dupeSets = [ChatCommandSet(agent_id: "two", display_name: "Helper", status: "online", skills: [], commands: [.init(name: "effort", description: "Effort")])]
        let bareSlash = try XCTUnwrap(ChatText.completion("/eff", selection: NSRange(location: 4, length: 0), mentions: true, participants: dupes))
        let dupeChoices = ChatText.filterCommandChoices(dupeSets, participants: dupes, isGroup: true, completion: bareSlash)
        XCTAssertEqual(dupeChoices.first?.insertion, "@two /effort")
    }

    func testMidTokenSlashReplacesFullAsciiTokenWithoutEatingCJKAndHandlesOfflineAndHumanDM() throws {
        // Mid-token `/ef|fort high` replaces full `/effort`.
        let midText = "/effort high"
        let midMatch = try XCTUnwrap(ChatText.completion(midText, selection: NSRange(location: 3, length: 0), mentions: false, participants: members))
        XCTAssertEqual(midMatch.query, "ef")
        XCTAssertEqual(ChatText.replacing(midText, completion: midMatch, with: "/effort").text, "/effort high")

        // `/|帮我看看` never swallows Chinese prose.
        let cjkText = "/帮我看看"
        let cjkMatch = try XCTUnwrap(ChatText.completion(cjkText, selection: NSRange(location: 1, length: 0), mentions: false, participants: members))
        XCTAssertEqual(ChatText.replacing(cjkText, completion: cjkMatch, with: "/compact").text, "/compact 帮我看看")

        // Offline built-in fallback when commandSets is empty and active agent exists.
        let offlineMatch = try XCTUnwrap(ChatText.completion("/", selection: NSRange(location: 1, length: 0), mentions: false, participants: members))
        let offlineChoices = ChatText.filterCommandChoices([], participants: members, isGroup: false, completion: offlineMatch)
        XCTAssertEqual(offlineChoices.map(\.label), ["/stop", "/new", "/compact"])

        // Pure human DM returns empty list.
        let humans = [
            ActorRef(type: "user", id: "u_me", display_name: "Me", user_id: "u_me"),
            ActorRef(type: "user", id: "u_peer", display_name: "Peer", user_id: "u_peer"),
        ]
        let humanChoices = ChatText.filterCommandChoices([], participants: humans, isGroup: false, completion: offlineMatch)
        XCTAssertTrue(humanChoices.isEmpty)
    }
}
