import Foundation
import Testing
import UIKit
@testable import NanoIM

struct AgentWorkParityTests {
    private func decode<T: Decodable>(_ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    @Test func combinedHistoryUsesServerSequenceAcrossMainAndMaintenance() throws {
        func page(_ session: String, seq: Int, next: Int?) throws -> AgentWorkPage {
            let nextField = next.map { ",\"next_turn_seq\":\($0),\"next_turn_id\":\"reused\"" } ?? ""
            return try decode("""
            {"timeline":"combined","turns":[{"session_id":"\(session)","turn_id":"reused","seq":\(seq),"status":"completed","items":[]}]\(nextField)}
            """)
        }
        var history = AgentWorkHistory()
        history.merge(try page("main", seq: 50, next: 42))
        history.merge(try page("cron", seq: 38, next: nil))
        #expect(history.hasGap(after: history.turns[0], before: history.turns[1]))
        history.merge(try page("maintenance", seq: 42, next: 38), after: history.turns[0])
        #expect(history.turns.map(\.session_id) == ["main", "maintenance", "cron"])
        #expect(!history.hasGap(after: history.turns[0], before: history.turns[1]))
        #expect(!history.hasGap(after: history.turns[1], before: history.turns[2]))
    }

    @Test func focusPreservesTheExactTurnAndItsUnloadedNeighbors() throws {
        let page: AgentWorkPage = try decode(#"{"turns":[{"session_id":"root","turn_id":"latest","seq":100,"status":"running","items":[]}],"next_turn_id":"middle"}"#)
        let focus: AgentWorkFocus = try decode(#"{"turn":{"session_id":"root","turn_id":"delivered","seq":3,"status":"completed","items":[]},"newer_turn_id":"old","older_turn_id":"older"}"#)
        var history = AgentWorkHistory()
        history.merge(page)
        history.merge(focus)
        history.merge(page)
        #expect(history.turns.map(\.turn_id) == ["latest", "delivered"])
        #expect(history.hasGap(after: history.turns[0], before: history.turns[1]))
        #expect(history.hasEarlier(after: history.turns[1]))
    }

    @Test func knownMainActivityDoesNotInventChildCountsDuringRecovery() throws {
        let activity: AgentActivityPage = try decode(#"{"revision":2,"node_connection_state":"online","record_sync_state":"catching_up","main_execution":"running","latest_tool":{"name":"search","status":"running"},"running_count":null,"waiting_permission_count":null,"sessions":[],"next_cursor":null}"#)
        #expect(activity.main_execution == "running")
        #expect(activity.latest_tool?.name == "search")
        #expect(!activity.confirmedChildren)
    }

    @Test func onlyConfirmedChatDeliveriesCanPreviewAnOriginalMessage() throws {
        func delivery(_ payload: String) throws -> WorkDelivery? {
            let item: AgentWorkItem = try decode("""
            {"item_id":"call","seq":1,"kind":"tool","payload":\(payload)}
            """)
            return WorkDelivery(item)
        }
        #expect(try delivery(#"{"name":"send_message","status":"completed","input":{"text":"draft"}}"#) == nil)
        #expect(try delivery(#"{"work_facts":[{"type":"draft_withheld","target":"chat","message_id":"draft"}]}"#) == nil)
        #expect(try delivery(#"{"name":"send_message","detail":{"status":"sent","target":"chat","message_id":"sent"}}"#)?.message == "sent")
        #expect(try delivery(#"{"name":"send_message","detail":{"status":"sent","target":"external:example","message_id":"sent"}}"#) == nil)
        #expect(try delivery(#"{"work_facts":[{"type":"message_sent","conversation_id":"chat","message_id":"sent"}]}"#)?.conversation == "chat")
    }

    @Test func toolNavigationKeepsCreatedProfilesSeparateFromExecutionTargets() throws {
        let failed: AgentWorkItem = try decode(#"{"item_id":"call","seq":1,"kind":"tool","has_exact_child":true,"payload":{"name":"agent_creation","status":"failed","input":{"agent_id":"intended"},"detail":{"child_session_id":"unverified"}}}"#)
        #expect(failed.execution_links == nil)
        #expect(failed.createdAgentID == nil)

        let created: AgentWorkItem = try decode(#"{"item_id":"call","seq":2,"kind":"tool","payload":{"name":"agent_creation","status":"completed","detail":{"status":"created","agent":{"agent_id":"new-agent"},"urls":{"settings":"https://example.test/settings/agents/new-agent"}}}}"#)
        #expect(created.createdAgentID == "new-agent")
        #expect(created.execution_links == nil)

        let steps: AgentWorkItem = try decode(#"{"item_id":"call","seq":3,"kind":"tool","payload":{"name":"workflow"},"execution_links":[{"kind":"child","session_id":"first","title":"Review","turn_id":"8"},{"kind":"child","session_id":"second","title":"Build"}]}"#)
        #expect(steps.execution_links?.map(\.session_id) == ["first", "second"])
        #expect(steps.execution_links?.first?.turn_id == "8")
        #expect(steps.execution_links?.last?.kind == .child)

        let existing: AgentWorkItem = try decode(#"{"item_id":"call","seq":4,"kind":"tool","payload":{"name":"wait_agent"},"execution_links":[{"kind":"related","session_id":"first"}]}"#)
        #expect(existing.execution_links?.first?.kind == .related)
    }

    @Test func emptyEventsNeverBecomeTimestampOnlyRows() {
        func event(_ seq: Int, _ kind: String, _ payload: [String: JSONValue]) -> AgentWorkItem {
            AgentWorkItem(item_id: String(seq), seq: seq, kind: kind, observed_at: "2026-11-21T02:42:44Z", payload: payload)
        }
        let events = [
            event(1, "message", ["text": .string("  ")]),
            event(2, "tool", ["name": .string("inbox")]),
            event(3, "message", ["source_session_id": .string("child")]),
            event(4, "injection_consumed", ["user_message_count": .number(1)]),
            event(5, "message", ["background_returns": .array([])]),
            event(6, "message", ["text": .string("Done")])
        ]
        #expect(agentVisibleWorkItems(events).map(\.seq) == [2, 3, 4, 6])
    }

    @Test func delegationKeepsUnreportedUsageDistinctFromZero() throws {
        let page: AgentDelegationPage = try decode(#"{"from":"2026-11-18","until":"2026-11-21","revision":5,"node_connection_state":"offline","record_sync_state":"unknown","main_session_id":"main","nodes":[{"session_id":"child","parent_session_id":"main","status":"completed","usage":{"total_tokens":null,"reported_turns":0,"missing_turns":1}},{"session_id":"main","status":"idle","ancestor_only":true,"usage":{"total_tokens":0,"reported_turns":1,"missing_turns":1}},{"session_id":"starting","scope":"worker","status":"starting","runtime":"codex"}],"next_cursor":"child"}"#)
        #expect(page.nodes[0].usage?.total_tokens == nil)
        #expect(page.nodes[0].parent_session_id == "main")
        #expect(page.nodes[1].usage?.total_tokens == 0)
        #expect(page.nodes[1].usage?.turns == 2)
        #expect(page.nodes[2].usage == nil)
        #expect(!page.nodes[2].canOpenRecords)
        #expect(page.next_cursor == "child")
    }

    // Keep the process-wide nano.locale override synchronous on MainActor across suites.
    @Test @MainActor func activityHeadlineReflectsConfirmedBackgroundWorkInsteadOfIdle() throws {
        let previousLocale = UserDefaults.standard.string(forKey: "nano.locale")
        UserDefaults.standard.set("en", forKey: "nano.locale")
        defer {
            if let previousLocale { UserDefaults.standard.set(previousLocale, forKey: "nano.locale") }
            else { UserDefaults.standard.removeObject(forKey: "nano.locale") }
        }

        let native: AgentActivityPage = try decode(#"{"revision":1,"execution_mode":"native","node_connection_state":"online","record_sync_state":"current","main_execution":"idle","latest_tool":null,"running_count":1,"waiting_permission_count":1,"sessions":[],"next_cursor":null}"#)
        #expect(!native.showsAvatarCollaboration)
        #expect(AgentActivityPresentation.headline(for: native) == "The assistant is idle")
        #expect(AgentActivityPresentation.headline(for: native, inOverview: true) == "Delegated work awaits permission")

        let runningChild: AgentActivityPage = try decode(#"{"revision":1,"node_connection_state":"online","record_sync_state":"current","main_execution":"idle","latest_tool":null,"running_count":1,"waiting_permission_count":0,"sessions":[],"next_cursor":null}"#)
        #expect(runningChild.showsAvatarCollaboration)
        #expect(AgentActivityPresentation.headline(for: runningChild) == "Working in the background")

        let waitingChild: AgentActivityPage = try decode(#"{"revision":2,"node_connection_state":"online","record_sync_state":"current","main_execution":"idle","latest_tool":null,"running_count":1,"waiting_permission_count":1,"sessions":[],"next_cursor":null}"#)
        #expect(AgentActivityPresentation.headline(for: waitingChild) == "Delegated work awaits permission")

        let free: AgentActivityPage = try decode(#"{"revision":3,"node_connection_state":"online","record_sync_state":"current","main_execution":"idle","latest_tool":null,"running_count":0,"waiting_permission_count":0,"sessions":[],"next_cursor":null}"#)
        #expect(AgentActivityPresentation.headline(for: free) == "Free for a chat")

        let unconfirmed: AgentActivityPage = try decode(#"{"revision":4,"node_connection_state":"online","record_sync_state":"catching_up","main_execution":"idle","latest_tool":null,"running_count":null,"waiting_permission_count":null,"sessions":[],"next_cursor":null}"#)
        #expect(AgentActivityPresentation.headline(for: unconfirmed) == "The assistant is idle")

        let offline: AgentActivityPage = try decode(#"{"revision":5,"node_connection_state":"offline","record_sync_state":"unknown","main_execution":"idle","latest_tool":null,"running_count":null,"waiting_permission_count":null,"sessions":[],"next_cursor":null}"#)
        #expect(AgentActivityPresentation.headline(for: offline) == "Node offline. Activity is unavailable.")
    }

    @Test func activitySheetSizingFitsSingleItemAndOverflowsToLargeWhenNeeded() {
        let compact = AgentActivityPresentation.fittedSizing(contentHeight: 120)
        #expect(compact.height == AgentActivityPresentation.compactHeight)
        #expect(!compact.expandToLarge)

        let singleItem = AgentActivityPresentation.fittedSizing(contentHeight: 274.2)
        #expect(singleItem.height == 287)
        #expect(!singleItem.expandToLarge)

        let overflow = AgentActivityPresentation.fittedSizing(contentHeight: 520)
        #expect(overflow.expandToLarge)

        let accessibility = AgentActivityPresentation.fittedSizing(contentHeight: 200, isAccessibilitySize: true)
        #expect(accessibility.expandToLarge)
    }

    @Test func imageZoomGeometrySupportsTallDesignSheetsAndDismissThresholds() {
        let viewport = CGSize(width: 402, height: 874)
        let tallDesignSheet = CGSize(width: 2280, height: 6840)
        let fitted = ImageZoomGeometry.aspectFitSize(imageSize: tallDesignSheet, viewportSize: viewport)
        #expect(abs(fitted.height - 874) < 0.5)
        #expect(fitted.width < viewport.width)

        let maxScale = ImageZoomGeometry.maxZoomScale(imageSize: tallDesignSheet, viewportSize: viewport)
        #expect(maxScale >= 6.0)
        let doubleTapScale = ImageZoomGeometry.doubleTapZoomScale(imageSize: tallDesignSheet, viewportSize: viewport)
        #expect(doubleTapScale >= 2.75 && doubleTapScale <= maxScale)

        let rect = ImageZoomGeometry.zoomRect(scale: 3.0, center: CGPoint(x: 150, y: 200), viewportSize: viewport)
        #expect(abs(rect.midX - 150) < 0.5)
        #expect(abs(rect.midY - 200) < 0.5)

        #expect(ImageZoomGeometry.preservesAspectRatio(CGSize(width: 200, height: 400), CGSize(width: 1000, height: 2000)))
        #expect(!ImageZoomGeometry.preservesAspectRatio(CGSize(width: 200, height: 400), CGSize(width: 400, height: 400)))

        #expect(ImageZoomGeometry.shouldDismiss(translationY: 130, velocityY: 50))
        #expect(ImageZoomGeometry.shouldDismiss(translationY: 55, velocityY: 900))
        #expect(!ImageZoomGeometry.shouldDismiss(translationY: 30, velocityY: 120))

        #expect(ChatAttachment(url: "/a.png", content_type: "image/png").isRenderableRasterImage)
        #expect(ChatAttachment(url: "/b.heic", content_type: "image/heic").isRenderableRasterImage)
        #expect(!ChatAttachment(url: "/c.svg", content_type: "image/svg+xml").isRenderableRasterImage)
        #expect(!ChatAttachment(url: "/d.pdf", content_type: "application/pdf").isRenderableRasterImage)
    }

    @Test @MainActor func localMediaImageStoreEvictsByConversationAndBoundsLRU() {
        let store = LocalMediaImageStore(capacity: 2)
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4))
        let img1 = renderer.image { _ in }
        let img2 = renderer.image { _ in }
        let img3 = renderer.image { _ in }

        store.store(img1, for: "/u/1", conversationID: "c1")
        store.store(img2, for: "/u/2", conversationID: "c2")
        #expect(store.image(for: "/u/1") != nil)
        #expect(store.image(for: "/u/2") != nil)

        // LRU evicts /u/1 when capacity 2 is exceeded.
        store.store(img3, for: "/u/3", conversationID: "c1")
        #expect(store.image(for: "/u/1") == nil)
        #expect(store.image(for: "/u/2") != nil)
        #expect(store.image(for: "/u/3") != nil)

        // Revoking c1 removes only c1 entries.
        store.remove(conversationID: "c1")
        #expect(store.image(for: "/u/3") == nil)
        #expect(store.image(for: "/u/2") != nil)

        store.clear()
        #expect(store.image(for: "/u/2") == nil)
    }
}

extension AgentWorkParityTests {
    @Test func retryReplacesActivityOnlyWhileConfirmed() throws {
        let fixture = """
        {"revision":9,"node_connection_state":"online","record_sync_state":"current","main_execution":"running","sessions":[],
         "latest_tool":{"name":"pwsh","status":"completed"},
         "progress":{"session_id":"main","turn_id":"t","phase":"retrying","since_ms":2000,"server_ms":12000,"quiet":false,
          "retry":{"segment_id":"one","started_ms":2000,"retry_count":0,"last_retry_ms":null,"reason":"timeout"}}}
        """
        let page: AgentActivityPage = try decode(fixture)
        #expect(AgentActivityPresentation.headline(for: page) == L("正在重试", "Retrying"))
        #expect(page.latest_tool?.status == "completed")
        for invalid in [("online", "offline"), ("running", "waiting_permission")] {
            let stale: AgentActivityPage = try decode(fixture.replacingOccurrences(of: invalid.0, with: invalid.1))
            #expect(AgentActivityPresentation.headline(for: stale) != L("正在重试", "Retrying"))
        }
    }
}

extension AgentWorkParityTests {
    @Test func retryHistorySupersedesTheSameLiveSegmentAndFreezesElapsedTime() throws {
        let live: AgentWorkPage = try decode("""
        {"node_connection_state":"online","turns":[{"session_id":"main","turn_id":"t","status":"running","items":[]}],
         "progress":{"session_id":"main","turn_id":"t","phase":"retrying","since_ms":2000,"server_ms":12000,"quiet":false,
         "retry":{"segment_id":"one","started_ms":2000,"retry_count":0,"last_retry_ms":null,"reason":"unknown"},
         "stop_target":{"session_id":"main","turn_id":"t","segment_id":"one","native_turn":1,"node_epoch":11}}}
        """)
        var turn = try #require(live.turns.first)
        let progress = try #require(live.confirmedProgress(for: turn))
        #expect(progress.liveRetry(items: [])?.lastLabel == L("尚未开始", "Not started"))
        #expect(progress.liveRetry(items: [])?.retry_count == 0)
        turn.turn_id = "different"
        #expect(live.confirmedProgress(for: turn) == nil)
        let saved: AgentWorkItem = try decode("""
        {"item_id":"result","kind":"retry_summary","seq":11,"payload":{"segment_id":"one","started_ms":2000,
         "retry_count":100000,"last_retry_ms":9000,"reason":"connection","outcome":"recovered","ended_ms":12000}}
        """)
        #expect(progress.liveRetry(items: [saved]) == nil)
        let summary = try #require(saved.retrySummary)
        #expect(summary.duration(now: 86400000) == L("10 秒", "10 s"))
        #expect(summary.retry_count == 100000)
        #expect(summary.title == L("模型已恢复响应", "Model response resumed"))
        var other = saved
        other.payload["segment_id"] = .string("different")
        #expect(progress.liveRetry(items: [other]) != nil)
        let target = try #require(progress.stop_target)
        let request = WorkStopRequest(target: target)
        let sent = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(request))
        #expect(sent["operation_id"].stringValue == request.operation_id)
        #expect(sent["target"]["segment_id"].stringValue == "one")
        #expect(sent["target"]["node_epoch"].intValue == 11)
        #expect(Set(["stopped", "ended", "stale", "pending"].map { WorkStopReply(status: $0).feedback }).count == 4)
    }

    @Test func ordinaryWaitNeverInventsAnErrorOrDuplicatesAnActiveTool() throws {
        let progress: AgentWorkProgress = try decode(#"{"session_id":"main","turn_id":"t","phase":"tool","since_ms":0,"server_ms":180000,"quiet":true}"#)
        let item: AgentWorkItem = try decode(#"{"item_id":"tool","seq":1,"kind":"tool","payload":{"status":"running"}}"#)
        #expect(progress.step(items: [item]) == nil)
        #expect(progress.activityDetail(now: progress.server_ms) == L("3 分钟未收到新进展", "No new progress for 3 min"))
        let wait: ChatAgentWait = try decode(#"{"kind":"quiet","since_ms":0,"server_ms":61000}"#)
        #expect(wait.label(now: wait.server_ms + 60000) == L("仍在处理，已等待 2 分钟", "Still working. Waited 2 min"))
        #expect(wait.session_id == nil && wait.turn_id == nil)
    }

    @Test func decodesOfflineSkeletonFieldsAndRetainsEmptyOmittedMessageItems() throws {
        let omitted: AgentWorkItem = try decode(#"{"item_id":"m-1","seq":1,"kind":"message","offline_detail_omitted":true,"detail_source":"im_skeleton","payload":{"role":"assistant"}}"#)
        #expect(omitted.offline_detail_omitted == true)
        #expect(omitted.detail_source == "im_skeleton")
        let visible = agentVisibleWorkItems([omitted])
        #expect(visible.count == 1)
        #expect(visible[0].item_id == "m-1")
    }
}
