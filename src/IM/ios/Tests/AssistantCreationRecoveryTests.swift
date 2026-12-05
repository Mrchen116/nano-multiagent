import XCTest
@testable import NanoIM

final class AssistantCreationRecoveryTests: XCTestCase {
    private func pending(avatar: Int? = 4) -> NativePersonalAgentState {
        .init(binding: .init(agent_id: "pa", display_name: "研究助手", status: "pending", node_id: "old",
                             avatar_variant: avatar, collaboration_scope: "owner_only"),
              creation: .object(["request_key": .string("old-key")]))
    }

    func testSwitchingAPendingAssistantKeepsIdentityAndRetriesTheReplacementKey() throws {
        let devices = AssistantOnboarding(nodes: [
            .init(node_id: "old", node_name: "Old", alias: nil, status: "offline"),
            .init(node_id: "new", node_name: "New", alias: nil, status: "online")
        ], install: .init(available: false, command: ""))
        let personal = pending()
        var draft = AssistantCreationDraft(requestKey: "old-key")
        draft.selectAvailableComputer(devices, binding: personal.binding)
        XCTAssertEqual(draft.nodeID, "old")
        draft.nodeID = "new"
        draft.selectAvailableComputer(devices, binding: personal.binding)
        let request = draft.submission(for: personal)
        XCTAssertEqual(request["node_id"], .string("new"))
        XCTAssertNotEqual(draft.requestKey, "old-key")
        XCTAssertEqual(request["request_key"], .string(draft.requestKey))
        XCTAssertEqual(request["display_name"], .string("研究助手"))
        XCTAssertEqual(request["collaboration_scope"], .string("owner_only"))
        XCTAssertEqual(request["avatar_variant"], .number(4))
        XCTAssertEqual(draft.submission(for: personal), request)
        XCTAssertEqual(draft.submission(for: .init()), request)
    }

    func testResumingOnOriginalNodeUsesTheServerKeyAndDoesNotInventAnAvatar() {
        var draft = AssistantCreationDraft(nodeID: "old", variant: 17, requestKey: "other-device")
        let request = draft.submission(for: pending(avatar: nil))
        XCTAssertEqual(request["request_key"], .string("old-key"))
        XCTAssertNil(request["avatar_variant"])
    }

    func testRetryOfOwnStrandedDraftKeepsLocallySelectedAvatarWhenServerHasNone() {
        var draft = AssistantCreationDraft(nodeID: "new", variant: 7, requestKey: "old-key")
        let personal = pending(avatar: nil)
        let first = draft.submission(for: personal)
        XCTAssertEqual(first["avatar_variant"], .number(7))
        XCTAssertEqual(draft.submission(for: personal), first)
    }

    func testPresenceOverridesAnOlderInFlightDirectoryReadAndTransientFailureKeepsRows() {
        var directory = CreationNodeDirectory()
        let old = AgentNode(node_id: "pc", owner_id: "owner", node_name: "PC", status: "offline")
        directory.beginRead()
        directory.updateStatus(id: "pc", status: "online")
        directory.finishRead([old])
        XCTAssertEqual(directory.nodes.first?.status, "online")
        directory.beginRead()
        directory.failedRead(URLError(.networkConnectionLost))
        XCTAssertEqual(directory.nodes.first?.status, "online")
        directory.beginRead()
        directory.failedRead(APIError(status: 403, detail: "access revoked"))
        XCTAssertTrue(directory.nodes.isEmpty)
    }

    func testCatalogReconnectPreservesDraftAndExplicitDisabledOptions() {
        var draft = AgentDraft()
        draft.display_name = "Draft"
        draft.initial_role = "Existing role"
        let dream = AgentFeature(key: "dreaming", label_i18n: "dreaming", help_i18n: "", default_on: true,
                                 available: true, requires: .init(features: [], tools: [], skills: []))
        let catalog = AgentCapabilities(node_id: "pc", models: [.init(name: "model")], skills: [.init(name: "charts")],
                                       tools: [.init(name: "bash", default_on: true)], features: [dream])
        draft.applyCreationCapabilities(catalog, preserveSelection: false)
        XCTAssertEqual(draft.features["dreaming"], true)
        draft.features["dreaming"] = false
        draft.tool_allowlist = []
        draft.skills = ["charts"]
        draft.default_model = "model"
        draft.applyCreationCapabilities(catalog, preserveSelection: true)
        XCTAssertEqual(draft.display_name, "Draft")
        XCTAssertEqual(draft.initial_role, "Existing role")
        XCTAssertEqual(draft.default_model, "model")
        XCTAssertEqual(draft.features["dreaming"], false)
        XCTAssertEqual(draft.tool_allowlist, [])
        XCTAssertEqual(draft.skills, ["charts"])
    }
}
