import Foundation

struct UserEvent: Decodable, Sendable {
    var op: String
    var event_type: String?
    var event_id: Int?
    var conversation_id: String?
    var data: JSONValue?
    var reason: String?
    var contact_delta: ContactDelta?
    var notification_hint: UserStreamNotificationHint?
}

/// The socket seam exercises the actual resume/ping ordering without opening a server.
protocol UserStreamSocket: Sendable {
    func resume()
    func send(_ message: URLSessionWebSocketTask.Message) async throws
    func receive() async throws -> URLSessionWebSocketTask.Message
    func confirmHandshake() async throws
    func cancel()
    func classifyFailure(_ error: Error) -> Error
}

extension UserStreamSocket {
    func classifyFailure(_ error: Error) -> Error { error }
}

/// Maps pre-upgrade HTTP 429/503, WebSocket Close(1013), and Close(4009) (`replaced`) into cooldown-aware `APIError`.
func classifyUserStreamFailure(
    _ error: Error,
    response: URLResponse?,
    closeCodeRawValue: Int
) -> Error {
    if error is CancellationError || error is APIError { return error }
    if let http = response as? HTTPURLResponse, http.statusCode == 429 || http.statusCode == 503 {
        let parsed = Double(http.value(forHTTPHeaderField: "Retry-After")?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "")
        let retryAfter = parsed.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } ?? 30
        return APIError(
            status: http.statusCode,
            detail: "Real-time stream temporarily busy",
            retryAfter: retryAfter
        )
    }
    switch UserStreamCloseCode(rawValue: closeCodeRawValue) {
    case .replaced:
        return APIError(
            status: 409,
            detail: "Real-time stream replaced by another active connection",
            retryAfter: 30,
            code: "stream_replaced"
        )
    case .tryAgainLater:
        return APIError(
            status: 503,
            detail: "Real-time stream temporarily busy",
            retryAfter: 30
        )
    case .goingAway, .unsupportedData, .policyViolation, .messageTooBig, nil:
        return error
    }
}

private struct LiveUserStreamSocket: UserStreamSocket {
    let task: URLSessionWebSocketTask
    func resume() { task.resume() }
    func send(_ message: URLSessionWebSocketTask.Message) async throws { try await task.send(message) }
    func receive() async throws -> URLSessionWebSocketTask.Message { try await task.receive() }
    func confirmHandshake() async throws {
        // Only stop waiting for pong when cancelled; socket cancellation is owned by UserStream.connect
        // so an admitted `stream.ready` winning the readiness race never tears down the live socket.
        try await awaitWebSocketPong(sendPing: { completion in task.sendPing(pongReceiveHandler: completion) },
                                     cancel: {})
    }
    func cancel() { task.cancel(with: .goingAway, reason: nil) }
    func classifyFailure(_ error: Error) -> Error {
        classifyUserStreamFailure(error, response: task.response, closeCodeRawValue: task.closeCode.rawValue)
    }
}

/// Waits for pong without depending on Foundation invoking its callback after cancellation.
func awaitWebSocketPong(
    sendPing: @Sendable (@escaping @Sendable (Error?) -> Void) -> Void,
    cancel: @Sendable () -> Void
) async throws {
    let waiter = PongWaiter()
    try await withTaskCancellationHandler {
        try await withCheckedThrowingContinuation { continuation in
            waiter.install(continuation)
            sendPing { error in
                waiter.resolve(error.map { .failure($0) } ?? .success(()))
            }
        }
        try Task.checkCancellation()
    } onCancel: {
        waiter.resolve(.failure(CancellationError()))
        cancel()
    }
}

/// Cancellation and pong can race, including cancellation before continuation installation.
private final class PongWaiter: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Void, Error>?
    private var result: Result<Void, Error>?

    func install(_ continuation: CheckedContinuation<Void, Error>) {
        let completed: Result<Void, Error>? = lock.withLock {
            if let result { return result }
            self.continuation = continuation
            return nil
        }
        if let completed { continuation.resume(with: completed) }
    }

    func resolve(_ result: Result<Void, Error>) {
        let pending: CheckedContinuation<Void, Error>? = lock.withLock {
            guard self.result == nil else { return nil }
            self.result = result
            let pending = continuation
            continuation = nil
            return pending
        }
        pending?.resume(with: result)
    }
}

/// One-shot readiness signal shared between the receive pump and handshake confirmation.
private final class HandshakeReadiness: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Void, Error>?
    private var outcome: Result<Void, Error>?
    private var failure: Error?

    func wait() async throws {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                let immediate: Result<Void, Error>? = lock.withLock {
                    if let outcome { return outcome }
                    self.continuation = continuation
                    return nil
                }
                if let immediate { continuation.resume(with: immediate) }
            }
            try Task.checkCancellation()
        } onCancel: {
            resolve(.failure(CancellationError()))
        }
    }

    func markReady() {
        resolve(.success(()))
    }

    func markFailed(_ error: Error) {
        let pending: CheckedContinuation<Void, Error>? = lock.withLock {
            if failure == nil { failure = error }
            guard outcome == nil else { return nil }
            outcome = .failure(error)
            let pending = continuation
            continuation = nil
            return pending
        }
        pending?.resume(throwing: error)
    }

    var recordedFailure: Error? {
        lock.withLock { failure }
    }

    private func resolve(_ result: Result<Void, Error>) {
        let pending: CheckedContinuation<Void, Error>? = lock.withLock {
            guard outcome == nil else { return nil }
            outcome = result
            let pending = continuation
            continuation = nil
            return pending
        }
        pending?.resume(with: result)
    }
}

struct UserStreamHandshakeTiming: Sendable {
    var timeout: Duration = .seconds(10)
    var sleep: @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
}

/// One foreground connection. The owning feature controls resync and reconnection.
actor UserStream {
    private let client: IMClient
    private let transport: URLSession
    private var socket: (any UserStreamSocket)?
    private let makeSocket: (@Sendable (URLRequest) -> any UserStreamSocket)?
    private var generation = UUID()
    private var ping: Task<Void, Never>?
    private var reader: Task<Void, Never>?
    private var readiness: Task<Void, Error>?
    private let handshakeTiming: UserStreamHandshakeTiming
    init(client: IMClient, makeSocket: (@Sendable (URLRequest) -> any UserStreamSocket)? = nil,
         handshakeTiming: UserStreamHandshakeTiming = .init()) {
        transport = URLSession(configuration: client.session.binding == nil ? .ephemeral : LANTransport.configuration(), delegate: OriginRedirectDelegate(), delegateQueue: nil)
        self.client = client; self.makeSocket = makeSocket; self.handshakeTiming = handshakeTiming
    }

    func connect(after cursor: Int, contactsRevision: String? = nil) async throws -> AsyncThrowingStream<UserEvent, Error> {
        stop()
        let owner = generation
        struct Ticket: Decodable, Sendable, IMHTTPReply {
            static let imReplies: Set<IMNativeOperation> = [.chatRelayWsTicket]
            let ticket: String
        }
        let server = client.baseURL
        let ticket: Ticket = try await client.send("/im/v1/auth/ws-ticket", body: EmptyResponse())
        guard owner == generation else { throw CancellationError() }
        try Task.checkCancellation()
        try await client.session.verifyLANIdentity()
        guard owner == generation else { throw CancellationError() }
        guard client.baseURL == server else { throw CancellationError() }
        var url = URLComponents(url: server, resolvingAgainstBaseURL: false)!
        url.scheme = url.scheme == "https" ? "wss" : "ws"
        url.path = "/im/ws/user"; url.queryItems = IMQuery.chatRelayUserSocket(ticket: ticket.ticket).items
        try IMHTTPRoute.validateQuery(url: url.url!, method: "GET", template: url.path)
        var request = URLRequest(url: url.url!)
        request.setValue(server.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")), forHTTPHeaderField: "Origin")
        let connection = makeSocket?(request) ?? LiveUserStreamSocket(task: transport.webSocketTask(with: request))
        socket = connection; connection.resume()
        let (events, continuation) = AsyncThrowingStream<UserEvent, Error>.makeStream()
        var receiveTask: Task<Void, Never>?
        do {
            try await withTaskCancellationHandler {
                struct Resume: Encodable {
                    let op = "resume"
                    let after_event_id: Int
                    let contacts_revision: String?
                }
                let resume = Resume(after_event_id: cursor, contacts_revision: contactsRevision)
                let json = String(decoding: try JSONEncoder().encode(resume), as: UTF8.self)
                do {
                    try await connection.send(.string(try IMNativeValidator.shared.userFrame(json, outgoing: true)))
                } catch {
                    throw connection.classifyFailure(error)
                }
                try Task.checkCancellation()
                guard owner == generation else { throw CancellationError() }
                let readySignal = HandshakeReadiness()
                // Keep one receive pump active while confirming readiness (`stream.ready` or pong).
                // Early business events are buffered, and any immediate close/rejection aborts handshake at once.
                let task = Task {
                    do {
                        while !Task.isCancelled {
                            let message = try await connection.receive()
                            let data: Data
                            switch message {
                            case .data(let value): data = value
                            case .string(let value): data = Data(value.utf8)
                            @unknown default: continue
                            }
                            guard let json = String(data: data, encoding: .utf8) else { throw URLError(.cannotDecodeContentData) }
                            _ = try IMNativeValidator.shared.userFrame(json, outgoing: false)
                            var event = try JSONDecoder().decode(UserEvent.self, from: data)
                            if event.op == "event", event.event_type == "stream.ready" {
                                readySignal.markReady()
                                continue
                            }
                            if event.event_id == nil, let inner = event.data?["event_id"].doubleValue, inner > 0 {
                                event.event_id = Int(exactly: inner)
                            }
                            continuation.yield(event)
                        }
                        continuation.finish()
                    } catch {
                        let classified = connection.classifyFailure(error)
                        readySignal.markFailed(classified)
                        continuation.finish(throwing: classified)
                    }
                }
                receiveTask = task; reader = task
                continuation.onTermination = { _ in task.cancel(); connection.cancel() }
                let timing = handshakeTiming
                let confirmation = Task {
                    try await withThrowingTaskGroup(of: Void.self) { group in
                        defer { group.cancelAll() }
                        group.addTask {
                            try await readySignal.wait()
                            try Task.checkCancellation()
                        }
                        group.addTask {
                            do {
                                try await connection.confirmHandshake()
                            } catch {
                                throw connection.classifyFailure(error)
                            }
                            try Task.checkCancellation()
                        }
                        group.addTask {
                            try await timing.sleep(timing.timeout)
                            try Task.checkCancellation()
                            throw URLError(.timedOut)
                        }
                        _ = try await group.next()
                    }
                }
                readiness = confirmation
                try await withTaskCancellationHandler {
                    try await confirmation.value
                } onCancel: { confirmation.cancel(); connection.cancel() }
                if let failure = readySignal.recordedFailure { throw failure }
                try Task.checkCancellation()
                guard owner == generation else { throw CancellationError() }
                readiness = nil
            } onCancel: { connection.cancel() }
        } catch {
            let classified = connection.classifyFailure(error)
            receiveTask?.cancel()
            continuation.finish(throwing: classified)
            connection.cancel()
            if owner == generation { socket = nil; reader = nil; readiness = nil }
            throw classified
        }
        ping = Task {
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(20)); try await connection.send(.string(try IMNativeValidator.shared.userFrame("{\"op\":\"ping\"}", outgoing: true))) }
                catch { return }
            }
        }
        return events
    }
    func stop() {
        generation = UUID()
        readiness?.cancel(); readiness = nil
        reader?.cancel(); reader = nil
        ping?.cancel(); ping = nil
        socket?.cancel(); socket = nil
    }
}
