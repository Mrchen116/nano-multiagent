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
        let text = "👋 @planner tail"
        let caret = NSRange(location: ("👋 @pl" as NSString).length, length: 0)
        let completion = try XCTUnwrap(ChatText.completion(text, selection: caret, mentions: true))
        XCTAssertEqual(completion.query, "pl")
        let result = ChatText.replacing(text, completion: completion, with: ChatText.mention(members[1], participants: members))
        XCTAssertEqual(result.text, "👋 @Plan Two tail")
        XCTAssertEqual(result.selection.location, ("👋 @Plan Two " as NSString).length)
        XCTAssertEqual(ChatText.wire(result.text, participants: members), #"👋 <mention type="user" target_id="u_two"/> tail"#)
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
}
