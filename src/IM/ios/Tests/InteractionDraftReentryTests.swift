import XCTest
@testable import NanoIM

extension InteractionDraftLifecycleTests {
    func testReattachingSavedCardRestoresRendererAndRejectsDetachedPage() async throws {
        let (runtime, _) = try await fixture()
        defer { runtime.chat.resetProjection() }
        let detached = runtime.webID
        runtime.leave()
        await runtime.load()
        let ready = try await runtime.webRequest(.object(["type": .string("ready")]), generation: runtime.webID)
        XCTAssertEqual(ready["state"]["$slot"], .string("wed"))
        try await edit(runtime, "thu")
        XCTAssertEqual(runtime.state["$slot"], .string("thu"))
        do {
            _ = try await runtime.webRequest(.object(["type": .string("ready")]), generation: detached)
            XCTFail("The detached page regained access after reattachment")
        } catch {}
        _ = await runtime.flush()
    }

    func testReattachingTransientCardKeepsLocalDraftAndAllowsRetry() async throws {
        try await checkUnresolvedReentry(status: 503)
    }

    func testReattachingAfterFailedConflictReadKeepsDraftUntilRefreshSucceeds() async throws {
        try await checkUnresolvedReentry(status: 409)
    }

    private func checkUnresolvedReentry(status: Int) async throws {
        let (runtime, transport) = try await fixture()
        defer { runtime.chat.resetProjection() }
        await transport.setStatus(status)
        if status == 409 { await transport.setReadStatus(503) }
        try await edit(runtime, "fri")
        _ = await runtime.flush()
        if status == 503 { await transport.gateNextSave(timestamp: "2026-11-01T10:00:00.002Z") }
        let detached = runtime.webID
        runtime.leave()
        await runtime.load()
        if status == 503 {
            let started = await transport.waitForGatedSave()
            XCTAssertTrue(started, "The save started by the detached row must still be in flight")
        }
        let ready = try await runtime.webRequest(.object(["type": .string("ready")]), generation: runtime.webID)
        XCTAssertEqual(ready["state"]["$slot"], .string("fri"), "Reattachment must not adopt the remote draft")
        XCTAssertEqual(ready["disabled"], .bool(status == 409))
        XCTAssertNotNil(runtime.chat.interactionDrafts.failure("chat"))
        XCTAssertTrue(runtime.chat.interactionDrafts.runtime("chat", messageID: "card") === runtime)
        do {
            _ = try await runtime.webRequest(.object(["type": .string("state"), "sequence": .number(100), "touched": .bool(true), "state": .object(["$slot": .string("wed")])]), generation: detached)
            XCTFail("A detached page replaced the unresolved local edit")
        } catch {}
        XCTAssertEqual(runtime.state["$slot"], .string("fri"))
        await transport.setStatus(200)
        if status == 409 {
            await transport.setReadStatus(200)
            await runtime.retrySaving()
            XCTAssertEqual(runtime.state["$slot"], .string("wed"))
        } else {
            // The pending request captured 503 before recovery. Retry must outlive that receipt.
            let release = Task { await transport.releaseSave() }
            await runtime.retrySaving()
            await release.value
            XCTAssertEqual(runtime.state["$slot"], .string("fri"))
            let events = await transport.events
            XCTAssertEqual(events.suffix(2), ["put:card", "saved:card"])
        }
        XCTAssertNil(runtime.chat.interactionDrafts.failure("chat"))
    }

    func testDetachingDuringActionSaveRejectsTheOldPageAndReleasesBusyState() async throws {
        let (runtime, transport) = try await fixture()
        defer { runtime.chat.resetProjection() }
        await transport.gateNextSave(timestamp: "2026-11-01T10:00:00.002Z")
        try await edit(runtime, "thu")
        let detached = runtime.webID
        let action = Task {
            try await runtime.webRequest(.object(["type": .string("action"), "event": .object(["type": .string("SendToChat"), "params": .object(["message": .string("do not send from a detached page")])])]), generation: detached)
        }
        let started = await transport.waitForGatedSave()
        XCTAssertTrue(started)
        XCTAssertTrue(runtime.busy)
        runtime.leave()
        await runtime.load()
        await transport.releaseSave()
        do {
            _ = try await action.value
            XCTFail("The detached page submitted its action after saving")
        } catch {}
        XCTAssertFalse(runtime.busy, "Revoking the renderer must not strand the draft operation's busy flag")
        XCTAssertFalse(runtime.composing)
        let ready = try await runtime.webRequest(.object(["type": .string("ready")]), generation: runtime.webID)
        XCTAssertEqual(ready["disabled"], .bool(false))
        let posts = await transport.posts
        XCTAssertTrue(posts.isEmpty)
    }

    func testReattachingDuringAnAdmittedActionReceiptDoesNotStrandTheNewPageBusy() async throws {
        var gate: ReentryActionReceiptGate!
        let (runtime, transport) = try await fixture(wrapping: { base in
            let wrapped = ReentryActionReceiptGate(base: base)
            gate = wrapped
            return wrapped
        })
        defer { runtime.chat.resetProjection() }
        let detached = runtime.webID
        let action = Task {
            try await runtime.webRequest(.object(["type": .string("action"), "event": .object(["type": .string("SendToChat"), "params": .object(["message": .string("already admitted before detaching")])])]), generation: detached)
        }
        let started = await gate.waitForRequest()
        XCTAssertTrue(started)
        XCTAssertTrue(runtime.busy)
        runtime.leave()
        await runtime.load()
        await gate.release()
        do {
            _ = try await action.value
            XCTFail("The detached page consumed the action receipt")
        } catch {}
        XCTAssertNil(runtime.chat.interactionAttempt("chat", sourceMessageID: "card"), "The real receipt has already settled the pending send")
        XCTAssertFalse(runtime.busy, "A clean reload must not strand the previous action's busy flag")
        XCTAssertTrue(runtime.submitted, "The native runtime records an accepted send even when the old page cannot consume its reply")
        let ready = try await runtime.webRequest(.object(["type": .string("ready")]), generation: runtime.webID)
        XCTAssertEqual(ready["disabled"], .bool(false))
        let posts = await transport.posts
        XCTAssertEqual(posts.count, 1, "The already admitted send is not cancelled or resent by row recycling")
    }

    func testReattachingDuringSavePreservesItsSuccessfulOwnershipWatermark() async throws {
        let (runtime, transport) = try await fixture()
        defer { runtime.chat.resetProjection() }
        let savedAt = "2026-11-01T10:00:00.002Z"
        await transport.gateNextSave(timestamp: savedAt)
        try await edit(runtime, "thu")
        let saving = Task { await runtime.flush() }
        let started = await transport.waitForGatedSave()
        XCTAssertTrue(started)
        let detached = runtime.webID
        runtime.leave()
        await runtime.load()
        do {
            let ready = try await runtime.webRequest(.object(["type": .string("ready")]), generation: runtime.webID)
            XCTAssertEqual(ready["state"]["$slot"], .string("thu"))
            do {
                _ = try await runtime.webRequest(.object(["type": .string("ready")]), generation: detached)
                XCTFail("The old page remained active during the pending save")
            } catch {}
        } catch {
            await transport.releaseSave()
            _ = await saving.value
            throw error
        }
        await transport.releaseSave()
        _ = await saving.value
        XCTAssertEqual(runtime.chat.interactionDrafts.watermarks["chat"], savedAt, "Reattachment must not invalidate a real PUT acknowledgement")
        let discarded = await transport.discards
        XCTAssertTrue(discarded.isEmpty, "Recycling a row is not a conversation departure")
        XCTAssertNil(runtime.chat.interactionDrafts.failure("chat"))
    }
}

private actor ReentryActionReceiptGate: HTTPTransport {
    let base: DraftLifecycleTransport
    private var started = false, released = false
    private var requestStart: CheckedContinuation<Bool, Never>?
    private var responseRelease: CheckedContinuation<Void, Never>?
    init(base: DraftLifecycleTransport) { self.base = base }

    func waitForRequest() async -> Bool {
        if started { return true }
        return await withCheckedContinuation { continuation in
            requestStart = continuation
            Task { try? await Task.sleep(for: .seconds(2)); requestStart?.resume(returning: false); requestStart = nil }
        }
    }
    func release() { released = true; responseRelease?.resume(); responseRelease = nil }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        if request.httpMethod == "POST", request.url?.path.hasSuffix("/messages") == true, !released {
            await withCheckedContinuation { continuation in
                responseRelease = continuation; started = true
                requestStart?.resume(returning: true); requestStart = nil
            }
        }
        return try await base.data(for: request)
    }
}
