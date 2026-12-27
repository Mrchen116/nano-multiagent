import XCTest
@testable import NanoIM

extension ChatLocalFirstTests {
    func testHandshakeStartsReceivePumpWithoutWaitingForBusinessEvents() async throws {
        let (fixture, _) = try await makeStore()
        let socket = ReadDrivenHandshakeSocket(autoPong: true)
        let stream = UserStream(client: fixture.client, makeSocket: { _ in socket })
        let completed = expectation(description: "receive-driven pong completes without a business frame")
        let connect = Task {
            do { _ = try await stream.connect(after: 42) }
            catch { XCTFail("Unexpected connection error: \(error)") }
            completed.fulfill()
        }
        await fulfillment(of: [completed], timeout: 3)
        XCTAssertTrue(socket.receiveRegistered)
        let resume = try JSONDecoder().decode(JSONValue.self, from: Data(try XCTUnwrap(socket.resumeFrame).utf8))
        XCTAssertEqual(resume, .object(["op": .string("resume"), "after_event_id": .number(42)]))
        connect.cancel(); await stream.stop(); await connect.value
        fixture.resetProjection(); try await fixture.repository?.close()
    }

    func testResumeForwardsSyncRevisionAndAcceptsBothFormsOfContactsChanged() async throws {
        let (store, _) = try await makeStore()
        let sync = try JSONDecoder().decode(SyncSnapshot.self, from: Data(#"{"items":[],"max_event_id":9,"contacts_revision":"opaque"}"#.utf8))
        let socket = ReadDrivenHandshakeSocket(autoPong: true)
        let stream = UserStream(client: store.client, makeSocket: { _ in socket })
        let events = try await stream.connect(after: sync.max_event_id, contactsRevision: sync.contacts_revision)
        let resume = try JSONDecoder().decode(JSONValue.self, from: Data(try XCTUnwrap(socket.resumeFrame).utf8))
        XCTAssertEqual(resume["contacts_revision"], .string("opaque"))
        var iterator = events.makeAsyncIterator()
        socket.enqueue(.string(#"{"op":"event","event_type":"contacts.changed","data":{},"contact_delta":{"upserts":[{"kind":"agent","user_id":"u1","agent_id":"a","display_name":"New"}],"removed_user_ids":[]}}"#))
        let first = try await iterator.next()
        await store.consume(try XCTUnwrap(first))
        XCTAssertEqual(store.directory.agentContacts["a"]?.display_name, "New")
        socket.enqueue(.string(#"{"op":"event","event_type":"contacts.changed","data":{}}"#))
        let second = try await iterator.next()
        await store.consume(try XCTUnwrap(second))
        XCTAssertTrue(store.directory.agentContacts.isEmpty)
        await stream.stop()
        store.resetProjection()
        try await store.repository?.close()
    }

    func testEarlyBusinessEventIsBufferedUntilPongConfirmsReadiness() async throws {
        let (fixture, _) = try await makeStore()
        let ping = expectation(description: "ping awaiting pong")
        let read = expectation(description: "receive pump registered")
        let socket = ReadDrivenHandshakeSocket(autoPong: false, onPing: { ping.fulfill() }, onReceive: { read.fulfill() })
        socket.enqueue(.string(#"{"op":"event","event_type":"conversation.membership_changed","data":{"conversation_id":"c","event_id":17}}"#))
        let stream = UserStream(client: fixture.client, makeSocket: { _ in socket })
        var connected = false
        let received = expectation(description: "buffered event survives readiness")
        let connect = Task {
            do {
                let events = try await stream.connect(after: 16)
                connected = true
                var iterator = events.makeAsyncIterator()
                let event = try await iterator.next()
                XCTAssertEqual(event?.event_id, 17)
            } catch { XCTFail("Unexpected connection error: \(error)") }
            received.fulfill()
        }
        await fulfillment(of: [ping, read], timeout: 3)
        XCTAssertFalse(connected, "Receiving data alone must not publish online readiness")
        socket.deliverPong()
        await fulfillment(of: [received], timeout: 3)
        connect.cancel(); await stream.stop(); await connect.value
        fixture.resetProjection(); try await fixture.repository?.close()
    }

    func testMissingPongTimesOutAndCancelsReaderWithoutFoundationCallback() async throws {
        let (fixture, _) = try await makeStore()
        let ping = expectation(description: "ping registered")
        let timer = expectation(description: "deadline registered")
        let deadline = ControlledHandshakeDeadline(onEntered: { timer.fulfill() })
        let socket = ReadDrivenHandshakeSocket(autoPong: false, onPing: { ping.fulfill() })
        let timing = UserStreamHandshakeTiming(sleep: { delay in
            XCTAssertEqual(delay, .seconds(10))
            try await deadline.sleep()
        })
        let stream = UserStream(client: fixture.client, makeSocket: { _ in socket }, handshakeTiming: timing)
        let completed = expectation(description: "timeout returns even though cancel omits pong callback")
        let connect = Task {
            do { _ = try await stream.connect(after: 0); XCTFail("Missing pong must not succeed") }
            catch { XCTAssertEqual((error as? URLError)?.code, .timedOut) }
            completed.fulfill()
        }
        await fulfillment(of: [ping, timer], timeout: 3)
        deadline.fire()
        await fulfillment(of: [completed], timeout: 3)
        XCTAssertTrue(socket.isCancelled)
        socket.deliverPong() // A late callback must not resume the checked continuation twice.
        socket.deliverPong(URLError(.networkConnectionLost))
        connect.cancel(); await stream.stop(); await connect.value
        fixture.resetProjection(); try await fixture.repository?.close()
    }

    func testCancellingPendingPongDoesNotWaitForSocketCallbackOrTimeout() async throws {
        try await assertPendingPongEndsOnCancellation(stopOnly: false)
    }

    func testStoppingPendingPongDoesNotWaitForSocketCallbackOrTimeout() async throws {
        try await assertPendingPongEndsOnCancellation(stopOnly: true)
    }

    private func assertPendingPongEndsOnCancellation(stopOnly: Bool) async throws {
        let (fixture, _) = try await makeStore()
        let ping = expectation(description: "ping registered")
        let socket = ReadDrivenHandshakeSocket(autoPong: false, onPing: { ping.fulfill() })
        let stream = UserStream(client: fixture.client, makeSocket: { _ in socket })
        let completed = expectation(description: "cancellation completes without a pong callback")
        let connect = Task {
            do { _ = try await stream.connect(after: 0); XCTFail("Cancelled handshake must not succeed") }
            catch { XCTAssertTrue(error is CancellationError) }
            completed.fulfill()
        }
        await fulfillment(of: [ping], timeout: 3)
        if stopOnly { await stream.stop() } else { connect.cancel() }
        await fulfillment(of: [completed], timeout: 3)
        XCTAssertTrue(socket.isCancelled)
        socket.deliverPong()
        connect.cancel(); await stream.stop(); await connect.value
        fixture.resetProjection(); try await fixture.repository?.close()
    }

    func testStreamReadyConfirmsReadinessImmediatelyWithoutYieldingReadyFrame() async throws {
        let (fixture, _) = try await makeStore()
        let socket = ReadDrivenHandshakeSocket(autoPong: false)
        socket.enqueue(.string(#"{"op":"event","event_type":"stream.ready","data":{}}"#))
        socket.enqueue(.string(#"{"op":"event","event_type":"conversation.membership_changed","data":{"conversation_id":"c","event_id":21}}"#))
        let stream = UserStream(client: fixture.client, makeSocket: { _ in socket })
        let events = try await stream.connect(after: 20)
        XCTAssertFalse(socket.isCancelled, "stream.ready winning the readiness race must not cancel the live socket")
        var iterator = events.makeAsyncIterator()
        let first = try await iterator.next()
        XCTAssertEqual(first?.event_type, "conversation.membership_changed")
        XCTAssertEqual(first?.event_id, 21)
        await stream.stop()
        fixture.resetProjection(); try await fixture.repository?.close()
    }

    func testImmediateBusyCloseAbortsHandshakeWithClassifiedAPIError() async throws {
        let (fixture, _) = try await makeStore()
        let busyError = APIError(status: 503, detail: "Real-time stream temporarily busy", retryAfter: 30)
        let socket = ReadDrivenHandshakeSocket(autoPong: false, classifyFailure: { _ in busyError })
        socket.failReceive(URLError(.networkConnectionLost))
        let stream = UserStream(client: fixture.client, makeSocket: { _ in socket })
        do {
            _ = try await stream.connect(after: 0)
            XCTFail("Immediate busy close must fail handshake instead of waiting for timeout or marking online")
        } catch let api as APIError {
            XCTAssertEqual(api.status, 503)
            XCTAssertEqual(api.retryAfter, 30)
        }
        XCTAssertTrue(socket.isCancelled)
        await stream.stop()
        fixture.resetProjection(); try await fixture.repository?.close()
    }

    func testClassifyUserStreamFailureMapsHttp429And503AndClose1013() throws {
        let url = URL(string: "https://im.example/im/ws/user")!
        let resp429 = HTTPURLResponse(url: url, statusCode: 429, httpVersion: nil, headerFields: ["Retry-After": "18"])!
        let err429 = classifyUserStreamFailure(URLError(.badServerResponse), response: resp429, closeCodeRawValue: 0) as? APIError
        XCTAssertEqual(err429?.status, 429)
        XCTAssertEqual(err429?.retryAfter, 18)

        let resp503 = HTTPURLResponse(url: url, statusCode: 503, httpVersion: nil, headerFields: nil)!
        let err503 = classifyUserStreamFailure(URLError(.badServerResponse), response: resp503, closeCodeRawValue: 0) as? APIError
        XCTAssertEqual(err503?.status, 503)
        XCTAssertEqual(err503?.retryAfter, 30)

        let err1013 = classifyUserStreamFailure(URLError(.networkConnectionLost), response: nil, closeCodeRawValue: 1013) as? APIError
        XCTAssertEqual(err1013?.status, 503)
        XCTAssertEqual(err1013?.retryAfter, 30)

        let err4009 = classifyUserStreamFailure(URLError(.networkConnectionLost), response: nil, closeCodeRawValue: 4009) as? APIError
        XCTAssertEqual(err4009?.status, 409)
        XCTAssertEqual(err4009?.retryAfter, 30)
        XCTAssertEqual(err4009?.code, "stream_replaced")

        XCTAssertEqual(UserStreamCloseCode.allCases.map(\.rawValue).sorted(), [1001, 1003, 1008, 1009, 1013, 4009])
        for code in [1000, 1001, 1003, 1008, 1009, 4999] {
            let passthrough = classifyUserStreamFailure(URLError(.timedOut), response: nil, closeCodeRawValue: code)
            XCTAssertEqual((passthrough as? URLError)?.code, .timedOut)
        }
    }
}

/// Models a transport whose pong cannot be delivered before receive registration.
/// Cancel deliberately never invokes the pong callback, matching the missing-callback risk.
private final class ReadDrivenHandshakeSocket: UserStreamSocket, @unchecked Sendable {
    private let lock = NSLock()
    private let autoPong: Bool
    private let onPing: @Sendable () -> Void
    private let onReceive: @Sendable () -> Void
    private let failureClassifier: @Sendable (Error) -> Error
    private var pong: (@Sendable (Error?) -> Void)?
    private var receiver: CheckedContinuation<URLSessionWebSocketTask.Message, Error>?
    private var queued: [Result<URLSessionWebSocketTask.Message, Error>] = []
    private var registered = false
    private var cancelled = false
    private var frame: String?
    private var didAutoPong = false

    init(autoPong: Bool, onPing: @escaping @Sendable () -> Void = {}, onReceive: @escaping @Sendable () -> Void = {},
         classifyFailure: @escaping @Sendable (Error) -> Error = { $0 }) {
        self.autoPong = autoPong; self.onPing = onPing; self.onReceive = onReceive; self.failureClassifier = classifyFailure
    }
    var receiveRegistered: Bool { lock.withLock { registered } }
    var isCancelled: Bool { lock.withLock { cancelled } }
    var resumeFrame: String? { lock.withLock { frame } }
    func resume() {}
    func send(_ message: URLSessionWebSocketTask.Message) async throws {
        if case .string(let value) = message { lock.withLock { frame = value } }
    }
    func confirmHandshake() async throws {
        try await awaitWebSocketPong(sendPing: { callback in
            self.lock.withLock { self.pong = callback }
            self.onPing()
            self.deliverAutomaticPongIfReady()
        }, cancel: {})
    }
    func classifyFailure(_ error: Error) -> Error {
        failureClassifier(error)
    }
    func receive() async throws -> URLSessionWebSocketTask.Message {
        try await withCheckedThrowingContinuation { continuation in
            let first = lock.withLock {
                let first = !registered
                registered = true
                if cancelled { continuation.resume(throwing: CancellationError()) }
                else if !queued.isEmpty { continuation.resume(with: queued.removeFirst()) }
                else { receiver = continuation }
                return first
            }
            if first { onReceive() }
            deliverAutomaticPongIfReady()
        }
    }
    func enqueue(_ message: URLSessionWebSocketTask.Message) {
        let pending = lock.withLock {
            let pending = receiver; receiver = nil
            if pending == nil { queued.append(.success(message)) }
            return pending
        }
        pending?.resume(returning: message)
    }
    func failReceive(_ error: Error) {
        let pending = lock.withLock {
            let pending = receiver; receiver = nil
            if pending == nil { queued.append(.failure(error)) }
            return pending
        }
        pending?.resume(throwing: error)
    }
    func deliverPong(_ error: Error? = nil) {
        let callback = lock.withLock { pong }
        callback?(error)
    }
    private func deliverAutomaticPongIfReady() {
        let callback: (@Sendable (Error?) -> Void)? = lock.withLock {
            guard autoPong, registered, !didAutoPong, let pong else { return nil }
            didAutoPong = true
            return pong
        }
        callback?(nil)
    }
    func cancel() {
        let pending = lock.withLock {
            cancelled = true
            let pending = receiver; receiver = nil
            return pending
        }
        pending?.resume(throwing: CancellationError())
    }
}

/// Manual, cancellation-aware deadline; tests never wait ten wall-clock seconds.
private final class ControlledHandshakeDeadline: @unchecked Sendable {
    private let lock = NSLock()
    private let onEntered: @Sendable () -> Void
    private var callback: (@Sendable (Error?) -> Void)?
    private var cancelled = false
    init(onEntered: @escaping @Sendable () -> Void) { self.onEntered = onEntered }
    func sleep() async throws {
        try await awaitWebSocketPong(sendPing: { callback in
            let cancelled = self.lock.withLock { self.callback = callback; return self.cancelled }
            self.onEntered()
            if cancelled { callback(CancellationError()) }
        }, cancel: {
            let callback = self.lock.withLock { self.cancelled = true; return self.callback }
            callback?(CancellationError())
        })
    }
    func fire() {
        let pending: (@Sendable (Error?) -> Void)? = lock.withLock { self.callback }
        pending?(nil)
    }
}
