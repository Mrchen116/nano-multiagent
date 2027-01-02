import XCTest
import Observation
@testable import NanoIM

final class ChatConnectionContinuityTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 1_000)

    func testRetryStatesShareOneSilentPeriodUntilRealRecovery() {
        var policy = ChatConnectionContinuity()
        policy.updateTransport(.starting, now: start)
        XCTAssertNil(policy.presentation(surface: .list, now: start.addingTimeInterval(3), hasContent: true))
        policy.updateTransport(.offline(attempt: 1, nextRetryAt: nil), now: start.addingTimeInterval(3))
        policy.updateTransport(.syncing, now: start.addingTimeInterval(4))
        XCTAssertEqual(policy.presentation(surface: .list, now: start.addingTimeInterval(5), hasContent: true), .transport)
        XCTAssertNil(policy.presentation(surface: .list, now: start.addingTimeInterval(12), hasContent: false))
        policy.updateTransport(.online, now: start.addingTimeInterval(12))
        XCTAssertNil(policy.presentation(surface: .list, now: start.addingTimeInterval(12), hasContent: true))
        policy.updateTransport(.syncing, now: start.addingTimeInterval(13))
        XCTAssertNil(policy.presentation(surface: .list, now: start.addingTimeInterval(16), hasContent: true))
    }

    func testReadScopesAreIndependentAndNeverClearTransportPeriod() {
        var policy = ChatConnectionContinuity()
        policy.updateTransport(.online, now: start)
        policy.readFailed(.timeline("a"), failure: .offline, message: "timeout", now: start)
        policy.readFailed(.list, failure: .unavailable(status: 503), message: "service", now: start)
        XCTAssertNil(policy.presentation(surface: .conversation("b"), now: start.addingTimeInterval(6), hasContent: true))
        XCTAssertEqual(policy.presentation(surface: .conversation("a"), now: start.addingTimeInterval(6), hasContent: true), .read)
        policy.readSucceeded(.list)
        XCTAssertEqual(policy.presentation(surface: .conversation("a"), now: start.addingTimeInterval(6), hasContent: true), .read)
        policy.updateTransport(.offline(attempt: 0, nextRetryAt: nil), now: start)
        policy.readSucceeded(.timeline("a"))
        XCTAssertEqual(policy.presentation(surface: .conversation("a"), now: start.addingTimeInterval(6), hasContent: true), .transport)
    }

    func testRepeatedReadFailuresKeepFirstDeadlineAndTerminalClearsIt() {
        var policy = ChatConnectionContinuity()
        policy.updateTransport(.online, now: start)
        policy.readFailed(.detail("a"), failure: .offline, message: "one", now: start)
        policy.readFailed(.detail("a"), failure: .unavailable(status: 503), message: "two", now: start.addingTimeInterval(4))
        XCTAssertEqual(policy.nextDeadline(after: start), start.addingTimeInterval(5))
        XCTAssertEqual(policy.readFailures[.detail("a")]?.message, "two")
        XCTAssertNil(policy.nextDeadline(after: start.addingTimeInterval(5)))
        policy.updateTransport(.unauthorized, now: start.addingTimeInterval(6))
        XCTAssertNil(policy.presentation(surface: .conversation("a"), now: start.addingTimeInterval(10), hasContent: true))
        XCTAssertNil(policy.nextDeadline(after: start.addingTimeInterval(6)))
    }
}

extension ChatLocalFirstTests {
    func testMalformedCorrectionFinishesLoadingWithoutReplacingBusinessErrors() async throws {
        let (store, stub) = try await seededStore(conversations: ["a"], messages: 0)
        store.connection = .online
        store.errors["a"] = "unsent business operation"
        store.inbox.listError = "failed pin operation"
        await stub.setMessages(Data("{}".utf8))
        await stub.setList(Data("{}".utf8))
        await store.loadChat("a")
        await store.conversationUpdates.loadConversations()
        XCTAssertEqual(store.timelinePhase("a"), .failed, "A malformed successful response is a completed failed read, not an endless spinner or network diagnosis")
        XCTAssertEqual(store.transport.continuity.readFailures[.timeline("a")]?.isTemporary, false)
        XCTAssertNotNil(store.transport.continuity.readFailures[.timeline("a")])
        XCTAssertNotNil(store.transport.continuity.readFailures[.list])
        XCTAssertEqual(store.connection, .online)
        XCTAssertEqual(store.errors["a"], "unsent business operation")
        XCTAssertEqual(store.inbox.listError, "failed pin operation")
        let chat = try conversation("a")
        await stub.setList(try JSONSerialization.data(withJSONObject: ["items": [JSONSerialization.jsonObject(with: wireFixture(chat))]]))
        await stub.setMessages(Data(#"{"items":[],"next_before_message_id":null}"#.utf8))
        await store.conversationUpdates.loadConversations()
        await store.loadChat("a")
        XCTAssertNil(store.transport.continuity.readFailures[.list])
        XCTAssertNil(store.transport.continuity.readFailures[.timeline("a")])
        XCTAssertEqual(store.timelinePhase("a"), .empty)
        XCTAssertEqual(store.errors["a"], "unsent business operation")
        XCTAssertEqual(store.inbox.listError, "failed pin operation")
        store.resetProjection()
        try await store.repository?.close()
    }

    func testHealthySocketReadFailureStaysScopedAndRetryClearsOnlyThatRead() async throws {
        let (store, stub) = try await seededStore(conversations: ["a"], messages: 1)
        store.connection = .online
        store.errors["a"] = "unsent business operation"
        await stub.failList(URLError(.timedOut))
        await stub.failMessages(URLError(.timedOut))
        await store.conversationUpdates.loadConversations()
        await store.loadChat("a")
        XCTAssertEqual(store.connection, .online)
        XCTAssertNil(store.inbox.listError)
        XCTAssertEqual(store.errors["a"], "unsent business operation")
        XCTAssertNotNil(store.transport.continuity.readFailures[.list])
        XCTAssertNotNil(store.transport.continuity.readFailures[.timeline("a")])
        await stub.failList(nil)
        await store.conversationUpdates.loadConversations()
        XCTAssertNil(store.transport.continuity.readFailures[.list])
        XCTAssertNotNil(store.transport.continuity.readFailures[.timeline("a")])
        await stub.failMessages(nil)
        await store.loadChat("a")
        XCTAssertEqual(store.connection, .online)
        XCTAssertNil(store.transport.continuity.readFailures[.timeline("a")])
        XCTAssertEqual(store.errors["a"], "unsent business operation", "a successful read must not consume a send failure")
        store.resetProjection()
        try await store.repository?.close()
    }
}


extension ChatLocalFirstTests {
    func testSurfaceRetryLoadsTheFailedEarlierPageAfterAHealthyLatestRead() async throws {
        let (store, stub) = try await seededStore(conversations: ["a"], messages: 0)
        store.connection = .online
        let latest = TimelineItem(type: "message", message: try message(2, conversation: "a"))
        let earlier = TimelineItem(type: "message", message: try message(1, conversation: "a"))
        await stub.setMessages(try wireFixture(MessagePage(items: [latest], next_before_message_id: latest.id)))
        await store.loadChat("a")
        await stub.setMessages(Data("{}".utf8), before: latest.id)
        await store.loadChat("a", older: true)
        await store.loadChat("a")
        XCTAssertEqual(store.transport.continuity.readFailures.count, 1)
        await stub.setMessages(try wireFixture(MessagePage(items: [earlier], next_before_message_id: nil)), before: latest.id)
        await store.retryConnectionReads(.conversation("a"))
        XCTAssertEqual(store.history.timelines["a"]?.map(\.id), [earlier.id, latest.id])
        XCTAssertTrue(store.transport.continuity.readFailures.isEmpty)
        store.resetProjection()
        try await store.repository?.close()
    }

    func testSurfaceRetryRecoversAuthorityBeforeTheFailedTimeline() async throws {
        let (store, stub) = try await seededStore(conversations: ["a"], messages: 1)
        store.connection = .online
        await stub.failMessages(URLError(.timedOut))
        await store.loadChat("a")
        await stub.setDetail(nil, status: 503)
        await store.consume(try JSONDecoder().decode(UserEvent.self, from: Data(#"{"op":"event","event_type":"conversation.membership_changed","data":{"conversation_id":"a"}}"#.utf8)))
        XCTAssertTrue(store.access.checkingAccess.contains("a"))
        await stub.failMessages(nil)
        await stub.setDetail(try wireFixture(try conversation("a")))
        await store.retryConnectionReads(.conversation("a"))
        XCTAssertFalse(store.access.checkingAccess.contains("a"))
        XCTAssertNil(store.transport.continuity.readFailures[.access("a")])
        XCTAssertNil(store.transport.continuity.readFailures[.timeline("a")])
        XCTAssertEqual(store.connection, .online)
        store.resetProjection()
        try await store.repository?.close()
    }

    func testOldReadCannotClearNewOwnersFailure() async throws {
        let (store, stub) = try await seededStore(conversations: ["a"], messages: 0)
        await stub.hold("/im/v1/conversations", body: Data(#"{"items":[]}"#.utf8))
        let old = Task { await store.conversationUpdates.loadConversations() }
        try await stub.waitUntilHeld()
        store.resetProjection()
        await stub.failList(URLError(.timedOut))
        await store.conversationUpdates.loadConversations()
        XCTAssertNotNil(store.transport.continuity.readFailures[.list])
        await stub.release()
        await old.value
        XCTAssertNotNil(store.transport.continuity.readFailures[.list])
        store.resetProjection()
        try await store.repository?.close()
    }

    func testLateTimelineFailureDoesNotReplaceNewerSuccessfulRead() async throws {
        let (store, stub) = try await seededStore(conversations: ["a"], messages: 0)
        store.connection = .online
        await stub.hold("/im/v1/conversations/a/messages", body: Data(), status: 503)
        let old = Task { await store.loadChat("a") }
        try await stub.waitUntilHeld()
        await store.loadChat("a")
        await stub.release()
        await old.value
        XCTAssertEqual(store.timelinePhase("a"), .empty)
        XCTAssertNil(store.transport.continuity.readFailures[.timeline("a")])
        store.resetProjection()
        try await store.repository?.close()
    }

    func testOnlineWaitsForPingWithoutWaitingForBusinessEvents() async throws {
        let (fixture, _) = try await makeStore()
        let gate = ContinuityGate()
        let socket = ControlledUserSocket(handshake: { try await gate.sleep(0) })
        let stream = UserStream(client: fixture.client, makeSocket: { _ in socket })
        let store = ChatStore(client: fixture.client, user: fixture.user, stream: stream)
        let run = Task { await store.run() }
        await gate.waitFor(0)
        XCTAssertNotEqual(store.connection, .online)
        XCTAssertEqual(socket.sent, ["resume", "protocol-ping"])
        let online = expectation(description: "confirmed stream becomes online without messages")
        withObservationTracking { _ = store.connection } onChange: { online.fulfill() }
        await gate.release(0)
        await fulfillment(of: [online], timeout: 3)
        XCTAssertEqual(store.connection, .online)
        XCTAssertTrue(store.transport.continuity.readFailures.isEmpty)
        run.cancel(); store.stop()
        await run.value
        await stream.stop()
        fixture.resetProjection()
        try await fixture.repository?.close()
    }

    func testRepeatedPingFailureKeepsBackoffAndContinuousTransportClock() async throws {
        let (fixture, _) = try await makeStore()
        let gate = ContinuityGate()
        let now = Date(timeIntervalSince1970: 1_000)
        let timing = ChatContinuityTiming(now: { now }, sleep: { try await gate.sleep($0) })
        let socket = ControlledUserSocket(handshake: { throw URLError(.networkConnectionLost) })
        let stream = UserStream(client: fixture.client, makeSocket: { _ in socket })
        let store = ChatStore(client: fixture.client, user: fixture.user, continuityTiming: timing, stream: stream,
                              reconnectSleep: { try await gate.sleep($0) })
        let run = Task { await store.run() }
        await gate.waitFor(1)
        XCTAssertEqual(store.transport.continuity.transportSince, now)
        XCTAssertNil(store.transport.continuity.readFailures[.list], "WS failure is not a failed list read")
        XCTAssertNotNil(store.lastFullAt, "HTTP sync still records successful content correction")
        await gate.release(1)
        await gate.waitFor(2)
        XCTAssertEqual(store.transport.continuity.transportSince, now)
        await gate.release(2)
        await gate.waitFor(4)
        XCTAssertEqual(store.transport.continuity.transportSince, now)
        let delays = await gate.delays
        XCTAssertEqual(delays.filter { $0 != 5 }, [1, 2, 4], "HTTP-only recovery never resets retry attempt")
        run.cancel(); store.stop()
        await gate.releaseAll()
        await run.value
        await stream.stop()
        fixture.resetProjection()
        try await fixture.repository?.close()
    }

    func testBusyAdmissionErrorStaysUnavailableAndHonorsRetryAfterUntilStreamReady() async throws {
        let (fixture, _) = try await makeStore()
        let gate = ContinuityGate()
        let now = Date(timeIntervalSince1970: 1_000)
        let timing = ChatContinuityTiming(now: { now }, sleep: { try await gate.sleep($0) })
        let attempts = AttemptCounter()
        let stream = UserStream(client: fixture.client, makeSocket: { _ in
            if attempts.next() == 1 {
                return ControlledUserSocket(handshake: {
                    throw APIError(status: 503, detail: "Real-time stream temporarily busy", retryAfter: 30)
                })
            }
            return ControlledUserSocket(handshake: {})
        })
        let store = ChatStore(client: fixture.client, user: fixture.user, continuityTiming: timing, stream: stream,
                              reconnectSleep: { try await gate.sleep($0) })
        let run = Task { await store.run() }
        await gate.waitFor(30)
        XCTAssertEqual(store.connection, .unavailable(status: 503))
        XCTAssertEqual(store.transport.continuity.transportSince, now)
        await gate.release(30)
        let deadline = ContinuousClock.now + .seconds(3)
        while store.connection != .online && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(store.connection, .online)
        XCTAssertNil(store.transport.continuity.transportSince)
        run.cancel(); store.stop()
        await gate.releaseAll()
        await run.value
        await stream.stop()
        fixture.resetProjection()
        try await fixture.repository?.close()
    }

    func testReplacedClosePausesWhenBackgroundedAndUsesCalmBackoffWhenForegrounded() async throws {
        let (fixture, _) = try await makeStore()
        let replacedError = APIError(
            status: 409,
            detail: "Real-time stream replaced by another active connection",
            retryAfter: 30,
            code: "stream_replaced"
        )

        // 1. Backgrounded app evicted with 4009 pauses cleanly without scheduling reconnect loops.
        let bgGate = ContinuityGate()
        let bgStream = UserStream(client: fixture.client, makeSocket: { _ in
            ControlledUserSocket(handshake: { throw replacedError })
        })
        let bgStore = ChatStore(client: fixture.client, user: fixture.user, stream: bgStream,
                                reconnectSleep: { try await bgGate.sleep($0) },
                                isForeground: { false })
        await bgStore.run()
        XCTAssertEqual(bgStore.connection, .unavailable(status: 409))
        let bgDelays = await bgGate.delays
        XCTAssertTrue(bgDelays.isEmpty, "Backgrounded stream replaced with 4009 must pause without reconnecting")
        await bgStream.stop()

        // 2. Foregrounded app evicted with 4009 waits calmly (30s) before reconnecting cleanly.
        let fgGate = ContinuityGate()
        let attempts = AttemptCounter()
        let fgStream = UserStream(client: fixture.client, makeSocket: { _ in
            if attempts.next() == 1 {
                return ControlledUserSocket(handshake: { throw replacedError })
            }
            return ControlledUserSocket(handshake: {})
        })
        let fgStore = ChatStore(client: fixture.client, user: fixture.user, stream: fgStream,
                                reconnectSleep: { try await fgGate.sleep($0) },
                                isForeground: { true })
        let fgRun = Task { await fgStore.run() }
        await fgGate.waitFor(30)
        XCTAssertEqual(fgStore.connection, .unavailable(status: 409))
        await fgGate.release(30)
        let deadline = ContinuousClock.now + .seconds(3)
        while fgStore.connection != .online && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(fgStore.connection, .online)
        fgRun.cancel(); fgStore.stop()
        await fgGate.releaseAll()
        await fgRun.value
        await fgStream.stop()
        fixture.resetProjection()
        try await fixture.repository?.close()
    }

    func testSelectedReadAndSocketReadinessDoNotWaitForEachOther() async throws {
        let (fixture, stub) = try await makeStore()
        let chat = try conversation("a")
        let row = TimelineItem(type: "message", message: try message(1, conversation: chat.id))
        let page = try wireFixture(MessagePage(items: [row], next_before_message_id: nil))
        let sync = try JSONSerialization.data(withJSONObject: [
            "items": [JSONSerialization.jsonObject(with: wireFixture(chat))],
            "max_event_id": 0
        ])
        await stub.setSync(sync)
        for handshakeSucceeds in [true, false] {
            let ping = ContinuityGate()
            let retry = ContinuityGate()
            let socket = ControlledUserSocket(handshake: {
                try await ping.sleep(0)
                if !handshakeSucceeds { throw URLError(.networkConnectionLost) }
            })
            let stream = UserStream(client: fixture.client, makeSocket: { _ in socket })
            let store = ChatStore(client: fixture.client, user: fixture.user, stream: stream,
                                  reconnectSleep: { try await retry.sleep($0) })
            store.selectedID = chat.id
            await stub.hold("/im/v1/conversations/a/messages", body: page)
            let run = Task { await store.run() }
            try await stub.waitUntilHeld()
            let ready = expectation(description: "socket handshake starts while selected read is held")
            let observePing = Task { await ping.waitFor(0); ready.fulfill() }
            await fulfillment(of: [ready], timeout: 3)
            let changed = expectation(description: "transport status publishes the handshake result")
            withObservationTracking { _ = store.connection } onChange: { changed.fulfill() }
            await ping.release(0)
            await fulfillment(of: [changed], timeout: 3)
            XCTAssertEqual(store.connection == .online, handshakeSucceeds)
            XCTAssertNil(store.history.timelines[chat.id])
            let loaded = expectation(description: "selected chat renders after releasing its HTTP response")
            withObservationTracking { _ = store.history.timelines } onChange: { loaded.fulfill() }
            await stub.release()
            await fulfillment(of: [loaded], timeout: 3)
            XCTAssertEqual(store.history.timelines[chat.id]?.map(\.id), [row.id])
            XCTAssertEqual(store.connection == .online, handshakeSucceeds)
            run.cancel(); store.stop()
            await retry.releaseAll()
            await run.value
            observePing.cancel()
            await stream.stop()
        }
        fixture.resetProjection()
        try await fixture.repository?.close()
    }

    func testNetworkOnlyVisitorHistorySurvivesAnotherFailedAccessCheck() async throws {
        let (fixture, stub) = try await makeStore()
        let chat = try conversation("visitor")
        let socket = ControlledUserSocket(handshake: {})
        let stream = UserStream(client: fixture.client, makeSocket: { _ in socket })
        let store = ChatStore(client: fixture.client, user: fixture.user, stream: stream)
        store.selectedID = chat.id
        let earlier = TimelineItem(type: "message", message: try message(1, conversation: chat.id))
        let latest = TimelineItem(type: "message", message: try message(2, conversation: chat.id))
        store.history.replaceWindow([earlier, latest], in: chat.id)
        store.history.before[chat.id] = earlier.id
        await stub.setDetail(nil, status: 503)
        await stub.setMessages(try wireFixture(MessagePage(items: [latest], next_before_message_id: latest.id)))
        await stub.hold("/im/v1/conversations/visitor", body: Data(), status: 503)
        let run = Task { await store.run() }
        try await stub.waitUntilHeld()
        await stub.release()
        let deadline = ContinuousClock.now + .seconds(3)
        while store.transport.continuity.readFailures[.access(chat.id)] == nil && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertNotNil(store.transport.continuity.readFailures[.access(chat.id)])
        await store.conversationUpdates.loadConversations()
        XCTAssertTrue(store.access.checkingAccess.contains(chat.id))
        XCTAssertFalse(store.access.revokedChats.contains(chat.id))
        XCTAssertEqual(store.history.timelines[chat.id]?.map(\.id), [earlier.id, latest.id])
        await stub.setDetail(try wireFixture(chat))
        await store.conversationUpdates.retryAccess(chat.id)
        XCTAssertFalse(store.access.checkingAccess.contains(chat.id))
        XCTAssertEqual(store.history.timelines[chat.id]?.map(\.id), [earlier.id, latest.id])
        XCTAssertEqual(store.history.before[chat.id], earlier.id)
        run.cancel(); store.stop()
        await run.value
        await stream.stop()
        fixture.resetProjection()
        try await fixture.repository?.close()
    }

    func testNetworkOnlyVisitorDetailCanWaitWithoutBlockingTheSocket() async throws {
        let (fixture, stub) = try await makeStore()
        let chat = try conversation("visitor")
        let ping = ContinuityGate()
        let socket = ControlledUserSocket(handshake: { try await ping.sleep(0) })
        let stream = UserStream(client: fixture.client, makeSocket: { _ in socket })
        let store = ChatStore(client: fixture.client, user: fixture.user, stream: stream)
        store.selectedID = chat.id
        let earlier = TimelineItem(type: "message", message: try message(1, conversation: chat.id))
        let latest = TimelineItem(type: "message", message: try message(2, conversation: chat.id))
        store.history.replaceWindow([earlier, latest], in: chat.id)
        store.history.before[chat.id] = earlier.id
        await stub.setMessages(try wireFixture(MessagePage(items: [latest], next_before_message_id: latest.id)))
        let messageReads = await stub.messageReadCount()
        await stub.hold("/im/v1/conversations/visitor", body: try wireFixture(chat))
        let run = Task { await store.run() }
        try await stub.waitUntilHeld()
        XCTAssertTrue(store.access.checkingAccess.contains(chat.id))
        let ready = expectation(description: "socket starts while the visitor's detail is held")
        let observePing = Task { await ping.waitFor(0); ready.fulfill() }
        await fulfillment(of: [ready], timeout: 3)
        let connectionChanged = expectation(description: "pong confirms live transport")
        withObservationTracking { _ = store.connection } onChange: { connectionChanged.fulfill() }
        await ping.release(0)
        await fulfillment(of: [connectionChanged], timeout: 3)
        XCTAssertTrue(store.connection.isOnline)
        XCTAssertTrue(store.access.checkingAccess.contains(chat.id))
        XCTAssertEqual(store.history.timelines[chat.id]?.map(\.id), [earlier.id, latest.id])
        let checked = expectation(description: "the detail response resolves visitor access")
        withObservationTracking { _ = store.access.checkingAccess } onChange: { checked.fulfill() }
        await stub.release()
        await fulfillment(of: [checked], timeout: 3)
        XCTAssertFalse(store.access.checkingAccess.contains(chat.id))
        XCTAssertFalse(store.access.revokedChats.contains(chat.id))
        XCTAssertEqual(store.history.timelines[chat.id]?.map(\.id), [earlier.id, latest.id])
        XCTAssertEqual(store.history.before[chat.id], earlier.id)
        for _ in 0..<100 {
            if await stub.messageReadCount() > messageReads { break }
            await Task.yield()
        }
        let readCount = await stub.messageReadCount()
        XCTAssertEqual(readCount - messageReads, 1)
        run.cancel(); store.stop()
        await run.value
        observePing.cancel()
        await stream.stop()
        fixture.resetProjection()
        try await fixture.repository?.close()
    }

    func testDeadlinePublishesPersistentFeedbackWithoutPolling() async throws {
        let (fixture, _) = try await makeStore()
        let clock = ContinuityClock()
        let gate = ContinuityGate()
        let store = ChatStore(client: fixture.client, user: fixture.user,
                              continuityTiming: ChatContinuityTiming(now: { clock.now }, sleep: { try await gate.sleep($0) }))
        store.inbox.listPhase = .loaded
        store.connection = .syncing
        await gate.waitFor(5)
        XCTAssertNil(store.connectionPresentation(.list))
        let visible = expectation(description: "one deadline wake publishes persistent feedback")
        withObservationTracking { _ = store.connectionPresentation(.list) } onChange: { visible.fulfill() }
        clock.advance(5)
        await gate.release(5)
        await fulfillment(of: [visible], timeout: 3)
        XCTAssertEqual(store.connectionPresentation(.list), .transport)
        XCTAssertNil(store.transport.continuityDeadline, "no repeated tick after feedback is visible")
        store.resetProjection(); fixture.resetProjection()
        try await fixture.repository?.close()
    }

    func testStoppedAndResetDeadlineCannotPublishIntoNewOwner() async throws {
        let (fixture, _) = try await makeStore()
        let clock = ContinuityClock()
        let gate = ContinuityGate()
        let timing = ChatContinuityTiming(now: { clock.now }, sleep: { try await gate.sleep($0) })
        let socket = ControlledUserSocket(handshake: { try await gate.sleep(0) })
        let stream = UserStream(client: fixture.client, makeSocket: { _ in socket })
        let store = ChatStore(client: fixture.client, user: fixture.user, continuityTiming: timing, stream: stream)
        store.inbox.listPhase = .loaded
        store.connection = .syncing
        await gate.waitFor(5)
        XCTAssertNotNil(store.transport.continuityDeadline)
        store.stop()
        XCTAssertNil(store.transport.continuityDeadline)
        let run = Task { await store.run() }
        await gate.waitFor(0)
        XCTAssertEqual(store.transport.continuityDeadline, clock.now.addingTimeInterval(5), "new run re-registers the still relevant deadline")
        run.cancel(); store.resetProjection()
        let staleWake = expectation(description: "old timer cannot publish into reset owner")
        staleWake.isInverted = true
        withObservationTracking { _ = store.connectionPresentation(.list) } onChange: { staleWake.fulfill() }
        clock.advance(10)
        await gate.releaseAll() // Simulate a scheduler that delivers an already cancelled wake.
        await run.value
        await stream.stop()
        await fulfillment(of: [staleWake], timeout: 0.1)
        XCTAssertTrue(store.transport.continuity.readFailures.isEmpty)
        XCTAssertNil(store.transport.continuity.transportSince)
        XCTAssertNil(store.transport.continuityDeadline)
        XCTAssertNil(store.connectionPresentation(.list))
        fixture.resetProjection()
        try await fixture.repository?.close()
    }
}

private final class ContinuityClock: @unchecked Sendable {
    private let lock = NSLock()
    private var date = Date(timeIntervalSince1970: 1_000)
    var now: Date { lock.withLock { date } }
    func advance(_ seconds: TimeInterval) { lock.withLock { date.addTimeInterval(seconds) } }
}

private final class AttemptCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    func next() -> Int {
        lock.withLock {
            count += 1
            return count
        }
    }
}

private actor ContinuityGate {
    private(set) var delays: [TimeInterval] = []
    private var sleeps: [TimeInterval: [CheckedContinuation<Void, Never>]] = [:]
    private var observers: [TimeInterval: [CheckedContinuation<Void, Never>]] = [:]
    func sleep(_ delay: TimeInterval) async throws {
        delays.append(delay)
        await withCheckedContinuation { continuation in
            sleeps[delay, default: []].append(continuation)
            observers.removeValue(forKey: delay)?.forEach { $0.resume() }
        }
        try Task.checkCancellation()
    }
    func waitFor(_ delay: TimeInterval) async {
        if sleeps[delay]?.isEmpty == false { return }
        await withCheckedContinuation { observers[delay, default: []].append($0) }
    }
    func release(_ delay: TimeInterval) { sleeps.removeValue(forKey: delay)?.forEach { $0.resume() } }
    func releaseAll() {
        let pending = sleeps; sleeps = [:]
        for values in pending.values { values.forEach { $0.resume() } }
    }
}

private final class ControlledUserSocket: UserStreamSocket, @unchecked Sendable {
    private let lock = NSLock()
    private var operations: [String] = []
    private var reader: CheckedContinuation<URLSessionWebSocketTask.Message, Error>?
    private var cancelled = false
    private let handshake: @Sendable () async throws -> Void
    init(handshake: @escaping @Sendable () async throws -> Void) { self.handshake = handshake }
    var sent: [String] { lock.withLock { operations } }
    func resume() { lock.withLock { cancelled = false } }
    func send(_ message: URLSessionWebSocketTask.Message) async throws {
        lock.withLock { operations.append("resume") }
    }
    func confirmHandshake() async throws {
        lock.withLock { operations.append("protocol-ping") }
        try await handshake()
    }
    func receive() async throws -> URLSessionWebSocketTask.Message {
        try await withCheckedThrowingContinuation { continuation in
            lock.withLock {
                if cancelled { continuation.resume(throwing: CancellationError()) }
                else { reader = continuation }
            }
        }
    }
    func cancel() {
        lock.withLock {
            cancelled = true
            reader?.resume(throwing: CancellationError()); reader = nil
        }
    }
}
