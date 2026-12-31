import XCTest
@testable import NanoIM

final class InAppIMLinkTests: XCTestCase {
    private let origin = URL(string: "https://im.nanoim.win")!

    func testInvitationLinkCarriesOnlyTheCurrentServerPublicationReference() throws {
        let url = try XCTUnwrap(InAppIMLinkResolver.resolveOpenURL("/join?invitation_ref=publication", origin: origin))
        XCTAssertEqual(InAppIMRoute.parse(url, origin: origin), .invitation(ref: "publication"))
        XCTAssertNil(InAppIMRoute.parse(URL(string: "https://other.example/join?invitation_ref=publication")!, origin: origin))
        XCTAssertNil(InAppIMRoute.parse(origin.appendingPathComponent("join"), origin: origin))
    }

    private func makeUser(id: String = "user-1", ownerID: String = "owner-1") -> AuthUser {
        AuthUser(
            id: id,
            username: "alice",
            display_name: "Alice",
            owner_id: ownerID,
            locale: "zh",
            membership_status: "active",
            is_company_admin: false,
            owned_node_ids: [],
            created_at: "2026-01-01T00:00:00Z"
        )
    }

    private func makeAgentContact(ownerID: String?, workMode: String?) -> Contact {
        Contact(
            user_id: "u-agent-1",
            kind: "agent",
            display_name: "Family Health",
            agent_id: "family-health-assistant",
            owner_id: ownerID,
            owner_display_name: "Alice",
            node_name: "MacBook",
            status: "online",
            work_mode: workMode
        )
    }

    func testParseAllSupportedNativeRoutesAndStaticPrecedence() throws {
        XCTAssertEqual(InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/chat")), origin: origin), .chatList)
        XCTAssertEqual(InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/chat/")), origin: origin), .chatList)
        XCTAssertEqual(
            InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/chat/c_a3lezz")), origin: origin),
            .chat(id: "c_a3lezz", messageID: nil, threadRootID: nil)
        )

        let locatedRoute = InAppIMRoute.parse(
            try XCTUnwrap(URL(string: "https://im.nanoim.win/chat/c_a3lezz?message_id=m_99")),
            origin: origin
        )
        XCTAssertEqual(locatedRoute, .chat(id: "c_a3lezz", messageID: "m_99", threadRootID: nil))
        let location = try XCTUnwrap(locatedRoute?.chatMessageLocation)
        XCTAssertEqual(location.conversationID, "c_a3lezz")
        XCTAssertEqual(location.messageID, "m_99")
        XCTAssertNil(location.threadRootID)
        XCTAssertTrue(location.resolveThread)

        let threadLocatedRoute = InAppIMRoute.parse(
            try XCTUnwrap(URL(string: "https://im.nanoim.win/chat/c_a3lezz?message_id=m_99&thread=t_1")),
            origin: origin
        )
        XCTAssertEqual(threadLocatedRoute, .chat(id: "c_a3lezz", messageID: "m_99", threadRootID: "t_1"))
        XCTAssertEqual(threadLocatedRoute?.chatMessageLocation?.threadRootID, "t_1")
        XCTAssertEqual(threadLocatedRoute?.chatMessageLocation?.resolveThread, false)

        XCTAssertEqual(
            InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/chat/c_a3lezz?thread=t_1")), origin: origin),
            .chat(id: "c_a3lezz", messageID: nil, threadRootID: "t_1")
        )
        XCTAssertEqual(InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/tasks")), origin: origin), .taskOverview)
        XCTAssertEqual(
            InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/tasks/g_1?scope=s_2&node=n_3")), origin: origin),
            .task(id: "g_1", scope: "s_2", node: "n_3")
        )
        XCTAssertEqual(InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/settings")), origin: origin), .agentsList)
        XCTAssertEqual(InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/settings/agents")), origin: origin), .agentsList)

        // Static creation routes must take priority over `/settings/agents/:id`.
        XCTAssertEqual(
            InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/settings/agents/new")), origin: origin),
            .agentCreate(nodeID: nil)
        )
        XCTAssertEqual(
            InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/settings/nodes/node-mac-1/agents/new")), origin: origin),
            .agentCreate(nodeID: "node-mac-1")
        )

        XCTAssertEqual(
            InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/settings/agents/family-health-assistant")), origin: origin),
            .agentDetail(id: "family-health-assistant", requestedTab: .profile)
        )
        XCTAssertEqual(
            InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/settings/agents/family-health-assistant?view=work")), origin: origin),
            .agentDetail(id: "family-health-assistant", requestedTab: .work)
        )
        XCTAssertEqual(
            InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/settings/agents/family-health-assistant?view=events")), origin: origin),
            .agentDetail(id: "family-health-assistant", requestedTab: .events)
        )
        XCTAssertEqual(
            InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/settings/agents/family-health-assistant?view=channels")), origin: origin),
            .agentDetail(id: "family-health-assistant", requestedTab: .channels)
        )
        XCTAssertEqual(
            InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/settings/agents/family-health-assistant?view=other")), origin: origin),
            .agentDetail(id: "family-health-assistant", requestedTab: .profile)
        )

        XCTAssertEqual(
            InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/settings/nodes")), origin: origin),
            .settingsNodes(pairBrowser: false)
        )
        XCTAssertEqual(
            InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/settings/nodes?pair_browser=1")), origin: origin),
            .settingsNodes(pairBrowser: true)
        )
        XCTAssertEqual(InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/settings/models")), origin: origin), .settingsModels)
        XCTAssertEqual(InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/settings/company")), origin: origin), .settingsCompany)
        XCTAssertEqual(InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/settings/policies")), origin: origin), .settingsPolicies)
        XCTAssertEqual(InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/settings/account")), origin: origin), .settingsAccount)
        XCTAssertEqual(InAppIMRoute.parse(try XCTUnwrap(URL(string: "https://im.nanoim.win/me")), origin: origin), .settingsAccount)
    }

    func testParseRejectsCrossOriginCredentialsAndNonNativePaths() throws {
        let rejected = [
            "https://other.nanoim.win/chat/c_a3lezz",
            "https://example.com/settings/agents/a1",
            "http://im.nanoim.win/chat/c_a3lezz",
            "https://im.nanoim.win:8443/chat/c_a3lezz",
            "https://user:pass@im.nanoim.win/chat/c_a3lezz",
            "https://user@im.nanoim.win/settings/nodes",
            "https://im.nanoim.win/",
            "https://im.nanoim.win/about",
            "https://im.nanoim.win/blog/post-1",
            "https://im.nanoim.win/people",
            "https://im.nanoim.win/onboarding",
            "https://im.nanoim.win/bind/confirm",
            "https://im.nanoim.win/im/v1/health",
            "https://im.nanoim.win/chat/c_a3lezz/extra",
            "https://im.nanoim.win/settings/unknown",
        ]
        for raw in rejected {
            let url = try XCTUnwrap(URL(string: raw))
            XCTAssertNil(InAppIMRoute.parse(url, origin: origin), "Expected nil for \(raw)")
        }
    }

    func testEffectiveAgentTabEnforcesOwnerAndGlobalModeGuards() {
        let user = makeUser(id: "user-1", ownerID: "owner-1")

        let ownedGlobal = makeAgentContact(ownerID: "owner-1", workMode: "global")
        XCTAssertTrue(InAppIMRoute.canManageAgent(ownedGlobal, user: user))
        XCTAssertEqual(InAppIMRoute.effectiveAgentTab(requested: .profile, contact: ownedGlobal, user: user), .profile)
        XCTAssertEqual(InAppIMRoute.effectiveAgentTab(requested: .work, contact: ownedGlobal, user: user), .work)
        XCTAssertEqual(InAppIMRoute.effectiveAgentTab(requested: .events, contact: ownedGlobal, user: user), .events)
        XCTAssertEqual(InAppIMRoute.effectiveAgentTab(requested: .channels, contact: ownedGlobal, user: user), .channels)

        let ownedSingle = makeAgentContact(ownerID: "user-1", workMode: "single_thread")
        XCTAssertTrue(InAppIMRoute.canManageAgent(ownedSingle, user: user))
        XCTAssertEqual(InAppIMRoute.effectiveAgentTab(requested: .channels, contact: ownedSingle, user: user), .channels)
        XCTAssertEqual(InAppIMRoute.effectiveAgentTab(requested: .work, contact: ownedSingle, user: user), .profile)
        XCTAssertEqual(InAppIMRoute.effectiveAgentTab(requested: .events, contact: ownedSingle, user: user), .profile)

        let colleagueGlobal = makeAgentContact(ownerID: "other-owner", workMode: "global")
        XCTAssertFalse(InAppIMRoute.canManageAgent(colleagueGlobal, user: user))
        XCTAssertEqual(InAppIMRoute.effectiveAgentTab(requested: .work, contact: colleagueGlobal, user: user), .work)
        XCTAssertEqual(InAppIMRoute.effectiveAgentTab(requested: .channels, contact: colleagueGlobal, user: user), .profile)
        XCTAssertEqual(InAppIMRoute.effectiveAgentTab(requested: .events, contact: colleagueGlobal, user: user), .profile)

        var personal = colleagueGlobal
        personal.role = "personal"
        personal.owner_id = user.owner_id
        personal.owner_user_id = "other-user"
        XCTAssertFalse(InAppIMRoute.canManageAgent(personal, user: user))
        XCTAssertEqual(InAppIMRoute.effectiveAgentTab(requested: .work, contact: personal, user: user), .profile)

        let colleagueSingle = makeAgentContact(ownerID: "other-owner", workMode: "single_thread")
        XCTAssertEqual(InAppIMRoute.effectiveAgentTab(requested: .work, contact: colleagueSingle, user: user), .profile)
        XCTAssertEqual(InAppIMRoute.effectiveAgentTab(requested: .channels, contact: colleagueSingle, user: user), .profile)
        XCTAssertEqual(InAppIMRoute.effectiveAgentTab(requested: .events, contact: colleagueSingle, user: user), .profile)
    }

    func testFriendlyLabelsMatchDesignTableInChineseAndEnglishWithTruncation() {
        let empty = InAppLinkDirectory()
        let longTitle = "这是一个超过二十四个字符的超级长群聊标题测试名称溢出部分"
        let populated = InAppLinkDirectory(
            conversationTitles: [
                "c1": "产品评审群",
                "c_long": longTitle,
            ],
            agentNames: [
                "a1": "健康助手",
                "a_long": "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234",
            ]
        )

        // Fallbacks (empty directory)
        XCTAssertEqual(InAppIMRoute.chatList.friendlyLabel(directory: empty, locale: "zh"), "消息列表")
        XCTAssertEqual(InAppIMRoute.chatList.friendlyLabel(directory: empty, locale: "en"), "Chats")
        XCTAssertEqual(InAppIMRoute.chat(id: "c1", messageID: nil, threadRootID: nil).friendlyLabel(directory: empty, locale: "zh"), "打开会话")
        XCTAssertEqual(InAppIMRoute.chat(id: "c1", messageID: nil, threadRootID: nil).friendlyLabel(directory: empty, locale: "en"), "Open chat")
        XCTAssertEqual(InAppIMRoute.chat(id: "c1", messageID: "m1", threadRootID: nil).friendlyLabel(directory: empty, locale: "zh"), "查看原消息")
        XCTAssertEqual(InAppIMRoute.chat(id: "c1", messageID: "m1", threadRootID: nil).friendlyLabel(directory: empty, locale: "en"), "View message")
        XCTAssertEqual(InAppIMRoute.chat(id: "c1", messageID: nil, threadRootID: "t1").friendlyLabel(directory: empty, locale: "zh"), "查看话题")
        XCTAssertEqual(InAppIMRoute.chat(id: "c1", messageID: nil, threadRootID: "t1").friendlyLabel(directory: empty, locale: "en"), "View thread")
        XCTAssertEqual(InAppIMRoute.taskOverview.friendlyLabel(directory: empty, locale: "zh"), "任务列表")
        XCTAssertEqual(InAppIMRoute.taskOverview.friendlyLabel(directory: empty, locale: "en"), "Tasks")
        XCTAssertEqual(InAppIMRoute.task(id: "g1", scope: nil, node: nil).friendlyLabel(directory: empty, locale: "zh"), "查看任务")
        XCTAssertEqual(InAppIMRoute.task(id: "g1", scope: nil, node: nil).friendlyLabel(directory: empty, locale: "en"), "View task")
        XCTAssertEqual(InAppIMRoute.agentsList.friendlyLabel(directory: empty, locale: "zh"), "助手列表")
        XCTAssertEqual(InAppIMRoute.agentsList.friendlyLabel(directory: empty, locale: "en"), "Agents")
        XCTAssertEqual(InAppIMRoute.agentCreate(nodeID: nil).friendlyLabel(directory: empty, locale: "zh"), "新建助手")
        XCTAssertEqual(InAppIMRoute.agentCreate(nodeID: "n1").friendlyLabel(directory: empty, locale: "en"), "New agent")
        XCTAssertEqual(InAppIMRoute.agentDetail(id: "a1", requestedTab: .profile).friendlyLabel(directory: empty, locale: "zh"), "助手设置")
        XCTAssertEqual(InAppIMRoute.agentDetail(id: "a1", requestedTab: .profile).friendlyLabel(directory: empty, locale: "en"), "Agent settings")
        XCTAssertEqual(InAppIMRoute.agentDetail(id: "a1", requestedTab: .work).friendlyLabel(directory: empty, locale: "zh"), "工作记录")
        XCTAssertEqual(InAppIMRoute.agentDetail(id: "a1", requestedTab: .work).friendlyLabel(directory: empty, locale: "en"), "Agent work")
        XCTAssertEqual(InAppIMRoute.agentDetail(id: "a1", requestedTab: .events).friendlyLabel(directory: empty, locale: "zh"), "事件源")
        XCTAssertEqual(InAppIMRoute.agentDetail(id: "a1", requestedTab: .events).friendlyLabel(directory: empty, locale: "en"), "Event sources")
        XCTAssertEqual(InAppIMRoute.agentDetail(id: "a1", requestedTab: .channels).friendlyLabel(directory: empty, locale: "zh"), "外部通道")
        XCTAssertEqual(InAppIMRoute.agentDetail(id: "a1", requestedTab: .channels).friendlyLabel(directory: empty, locale: "en"), "Channels")
        XCTAssertEqual(InAppIMRoute.settingsNodes(pairBrowser: false).friendlyLabel(directory: empty, locale: "zh"), "节点管理")
        XCTAssertEqual(InAppIMRoute.settingsNodes(pairBrowser: false).friendlyLabel(directory: empty, locale: "en"), "Nodes")
        XCTAssertEqual(InAppIMRoute.settingsNodes(pairBrowser: true).friendlyLabel(directory: empty, locale: "zh"), "连接日常 Chrome")
        XCTAssertEqual(InAppIMRoute.settingsNodes(pairBrowser: true).friendlyLabel(directory: empty, locale: "en"), "Connect Daily Chrome")
        XCTAssertEqual(InAppIMRoute.settingsModels.friendlyLabel(directory: empty, locale: "zh"), "模型服务")
        XCTAssertEqual(InAppIMRoute.settingsModels.friendlyLabel(directory: empty, locale: "en"), "Model services")
        XCTAssertEqual(InAppIMRoute.settingsCompany.friendlyLabel(directory: empty, locale: "zh"), "成员管理")
        XCTAssertEqual(InAppIMRoute.settingsCompany.friendlyLabel(directory: empty, locale: "en"), "Team members")
        XCTAssertEqual(InAppIMRoute.settingsPolicies.friendlyLabel(directory: empty, locale: "zh"), "存储容量")
        XCTAssertEqual(InAppIMRoute.settingsPolicies.friendlyLabel(directory: empty, locale: "en"), "Storage capacity")
        XCTAssertEqual(InAppIMRoute.settingsAccount.friendlyLabel(directory: empty, locale: "zh"), "账号设置")
        XCTAssertEqual(InAppIMRoute.settingsAccount.friendlyLabel(directory: empty, locale: "en"), "Account settings")

        // Local entity hits
        XCTAssertEqual(InAppIMRoute.chat(id: "c1", messageID: nil, threadRootID: nil).friendlyLabel(directory: populated, locale: "zh"), "产品评审群")
        XCTAssertEqual(InAppIMRoute.chat(id: "c1", messageID: "m1", threadRootID: nil).friendlyLabel(directory: populated, locale: "zh"), "产品评审群 · 原消息")
        XCTAssertEqual(InAppIMRoute.chat(id: "c1", messageID: "m1", threadRootID: nil).friendlyLabel(directory: populated, locale: "en"), "产品评审群 · Original message")
        XCTAssertEqual(InAppIMRoute.chat(id: "c1", messageID: nil, threadRootID: "t1").friendlyLabel(directory: populated, locale: "zh"), "产品评审群 · 话题")
        XCTAssertEqual(InAppIMRoute.chat(id: "c1", messageID: nil, threadRootID: "t1").friendlyLabel(directory: populated, locale: "en"), "产品评审群 · Thread")
        XCTAssertEqual(InAppIMRoute.agentDetail(id: "a1", requestedTab: .profile).friendlyLabel(directory: populated, locale: "zh"), "健康助手 · 设置")
        XCTAssertEqual(InAppIMRoute.agentDetail(id: "a1", requestedTab: .profile).friendlyLabel(directory: populated, locale: "en"), "健康助手 · Settings")
        XCTAssertEqual(InAppIMRoute.agentDetail(id: "a1", requestedTab: .work).friendlyLabel(directory: populated, locale: "zh"), "健康助手 · 工作记录")
        XCTAssertEqual(InAppIMRoute.agentDetail(id: "a1", requestedTab: .work).friendlyLabel(directory: populated, locale: "en"), "健康助手 · Work")
        XCTAssertEqual(InAppIMRoute.agentDetail(id: "a1", requestedTab: .events).friendlyLabel(directory: populated, locale: "zh"), "健康助手 · 事件源")
        XCTAssertEqual(InAppIMRoute.agentDetail(id: "a1", requestedTab: .events).friendlyLabel(directory: populated, locale: "en"), "健康助手 · Event sources")
        XCTAssertEqual(InAppIMRoute.agentDetail(id: "a1", requestedTab: .channels).friendlyLabel(directory: populated, locale: "zh"), "健康助手 · 外部通道")
        XCTAssertEqual(InAppIMRoute.agentDetail(id: "a1", requestedTab: .channels).friendlyLabel(directory: populated, locale: "en"), "健康助手 · Channels")

        // 24-character truncation + ellipsis
        let truncatedChat = InAppIMRoute.chat(id: "c_long", messageID: nil, threadRootID: nil).friendlyLabel(directory: populated, locale: "zh")
        XCTAssertEqual(truncatedChat, String(longTitle.prefix(24)) + "…")
        let truncatedAgent = InAppIMRoute.agentDetail(id: "a_long", requestedTab: .profile).friendlyLabel(directory: populated, locale: "en")
        XCTAssertEqual(truncatedAgent, "ABCDEFGHIJKLMNOPQRSTUVWX… · Settings")
    }

    func testBareURLScannerHandlesChinesePunctuationAndBalancedParentheses() throws {
        let cjkInput = "聊天：https://im.nanoim.win/chat/c_a3lezz，设置：https://im.nanoim.win/settings/agents/a1。"
        let cjkSegments = InAppIMLinkScanner.splitText(cjkInput)
        XCTAssertEqual(cjkSegments, [
            .plain("聊天："),
            .url(raw: "https://im.nanoim.win/chat/c_a3lezz", resolved: try XCTUnwrap(URL(string: "https://im.nanoim.win/chat/c_a3lezz"))),
            .plain("，设置："),
            .url(raw: "https://im.nanoim.win/settings/agents/a1", resolved: try XCTUnwrap(URL(string: "https://im.nanoim.win/settings/agents/a1"))),
            .plain("。"),
        ])

        let parenInput = "See (https://en.wikipedia.org/wiki/Swift_(programming_language))!"
        let parenSegments = InAppIMLinkScanner.splitText(parenInput)
        XCTAssertEqual(parenSegments, [
            .plain("See ("),
            .url(
                raw: "https://en.wikipedia.org/wiki/Swift_(programming_language)",
                resolved: try XCTUnwrap(URL(string: "https://en.wikipedia.org/wiki/Swift_(programming_language)"))
            ),
            .plain(")!"),
        ])

        // Mid-ASCII-word token is ignored.
        XCTAssertEqual(InAppIMLinkScanner.splitText("foohttps://im.nanoim.win/chat/c1"), [.plain("foohttps://im.nanoim.win/chat/c1")])

        // Chinese curly quotes and immediately following Han characters must not be swallowed.
        let quotedSegments = InAppIMLinkScanner.splitText("详情见“https://im.nanoim.win/chat/c_a3lezz”")
        XCTAssertEqual(quotedSegments, [
            .plain("详情见“"),
            .url(raw: "https://im.nanoim.win/chat/c_a3lezz", resolved: try XCTUnwrap(URL(string: "https://im.nanoim.win/chat/c_a3lezz"))),
            .plain("”"),
        ])

        let hanSuffixSegments = InAppIMLinkScanner.splitText("点击https://im.nanoim.win/chat/c_a3lezz看看")
        XCTAssertEqual(hanSuffixSegments, [
            .plain("点击"),
            .url(raw: "https://im.nanoim.win/chat/c_a3lezz", resolved: try XCTUnwrap(URL(string: "https://im.nanoim.win/chat/c_a3lezz"))),
            .plain("看看"),
        ])
    }

    func testLinkResolverAndWebViewRelativeFileURLResolution() throws {
        XCTAssertEqual(
            InAppIMLinkResolver.resolveOpenURL("/chat/c_a3lezz?message_id=m1", origin: origin)?.absoluteString,
            "https://im.nanoim.win/chat/c_a3lezz?message_id=m1"
        )
        XCTAssertEqual(
            InAppIMLinkResolver.resolveOpenURL("https://example.com/docs", origin: origin)?.absoluteString,
            "https://example.com/docs"
        )
        XCTAssertNil(InAppIMLinkResolver.resolveOpenURL("//evil.com/chat/c1", origin: origin))
        XCTAssertNil(InAppIMLinkResolver.resolveOpenURL("javascript:alert(1)", origin: origin))
        XCTAssertNil(InAppIMLinkResolver.resolveOpenURL("file:///etc/passwd", origin: origin))

        let bundleRoot = URL(fileURLWithPath: "/AppBundle/NanoIM.app", isDirectory: true)
        let indexURL = URL(fileURLWithPath: "/AppBundle/NanoIM.app/IntelligentUI/index.html")

        // Relative in-app links resolved as `file:///...` by WebKit become connected-IM URLs.
        let resolvedChat = InteractiveWebContent.resolveNavigationURL(
            try XCTUnwrap(URL(string: "file:///chat/c_a3lezz?message_id=m1#msg")),
            indexURL: indexURL,
            bundleResourceURL: bundleRoot,
            origin: origin
        )
        XCTAssertEqual(resolvedChat?.absoluteString, "https://im.nanoim.win/chat/c_a3lezz?message_id=m1#msg")

        let resolvedAgent = InteractiveWebContent.resolveNavigationURL(
            try XCTUnwrap(URL(string: "file:///settings/agents/a1?view=work")),
            indexURL: indexURL,
            bundleResourceURL: bundleRoot,
            origin: origin
        )
        XCTAssertEqual(resolvedAgent?.absoluteString, "https://im.nanoim.win/settings/agents/a1?view=work")

        // Bundle files, indexURL, and non-route local paths must never be forwarded.
        XCTAssertNil(InteractiveWebContent.resolveNavigationURL(indexURL, indexURL: indexURL, bundleResourceURL: bundleRoot, origin: origin))
        XCTAssertNil(InteractiveWebContent.resolveNavigationURL(
            URL(fileURLWithPath: "/AppBundle/NanoIM.app/IntelligentUI/chat/c1"),
            indexURL: indexURL,
            bundleResourceURL: bundleRoot,
            origin: origin
        ))
        XCTAssertNil(InteractiveWebContent.resolveNavigationURL(
            URL(fileURLWithPath: "/AppBundle/NanoIM.app/Info.plist"),
            indexURL: indexURL,
            bundleResourceURL: bundleRoot,
            origin: origin
        ))
        XCTAssertNil(InteractiveWebContent.resolveNavigationURL(
            URL(fileURLWithPath: "/etc/passwd"),
            indexURL: indexURL,
            bundleResourceURL: bundleRoot,
            origin: origin
        ))
        XCTAssertNil(InteractiveWebContent.resolveNavigationURL(
            URL(fileURLWithPath: "/about"),
            indexURL: indexURL,
            bundleResourceURL: bundleRoot,
            origin: origin
        ))
    }

    func testSystemNoticeAttributedTextParsesEventSourceAndGenericLinksSafely() throws {
        let content = #"外部事件源「Nano 仓库新增 GitHub Issue」运行异常（gh exited with code 1）。请前往[事件源设置页](/settings/agents/nano-manager?view=events)检查或重试。"#
        let rendered = ChatText.systemNoticeAttributedText(content, participants: [], baseURL: origin)
        let links = rendered.runs.compactMap(\.link)
        XCTAssertEqual(links.map(\.absoluteString), ["https://im.nanoim.win/settings/agents/nano-manager?view=events"])
        XCTAssertEqual(
            InAppIMRoute.parse(try XCTUnwrap(links.first), origin: origin),
            .agentDetail(id: "nano-manager", requestedTab: .events)
        )

        let unsafe = ChatText.systemNoticeAttributedText("请点击[危险](javascript:alert(1))或[设置](/settings/nodes?pair_browser=1)", participants: [], baseURL: origin)
        let safeLinks = unsafe.runs.compactMap(\.link)
        XCTAssertEqual(safeLinks.map(\.absoluteString), ["https://im.nanoim.win/settings/nodes?pair_browser=1"])
    }

    func testPlainPreviewUnwrapsAllInAppAndTruncatedMarkdownLinks() {
        XCTAssertEqual(
            ChatText.plainPreview(
                "外部事件源异常。请前往[事件源设置页](/settings/agents/nano-manager?view=events)检查或重试。",
                participants: []
            ),
            "外部事件源异常。请前往事件源设置页检查或重试。"
        )
        XCTAssertEqual(
            ChatText.plainPreview(
                "查看[原消息](/chat/c_1?message_id=m_1)、[连接日常 Chrome](/settings/nodes?pair_browser=1)、[多设备与团队邀请](/settings/remote-access)、[同事资料](/people/u_1)与[设置](/settings)",
                participants: []
            ),
            "查看原消息、连接日常 Chrome、多设备与团队邀请、同事资料与设置"
        )
        XCTAssertEqual(
            ChatText.plainPreview(
                "请前往[事件源设置页](/settings/agents/nano-",
                participants: []
            ),
            "请前往事件源设置页"
        )
        XCTAssertEqual(
            ChatText.plainPreview("本地路径 [hosts](/etc/hosts) 原样保留", participants: []),
            "本地路径 [hosts](/etc/hosts) 原样保留"
        )
        XCTAssertEqual(
            ChatText.plainPreview("链接 [含空格](https://example.com/a b) 后面还有正文", participants: []),
            "链接 [含空格](https://example.com/a b) 后面还有正文"
        )
        XCTAssertEqual(
            ChatText.plainPreview("参考 [坏路径](/settings/invalid path) 说明", participants: []),
            "参考 [坏路径](/settings/invalid path) 说明"
        )
    }

    func testEventSourceProposalCardConfirmedSettingsURLRoutesToEventsTab() throws {
        let url = try XCTUnwrap(ChatEventSourceProposalCard.settingsURL(for: "nano-manager", origin: origin))
        XCTAssertEqual(url.absoluteString, "https://im.nanoim.win/settings/agents/nano-manager?view=events")
        XCTAssertEqual(
            InAppIMRoute.parse(url, origin: origin),
            .agentDetail(id: "nano-manager", requestedTab: .events)
        )
    }
}
