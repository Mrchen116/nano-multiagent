import Foundation
import Testing
@testable import NanoIM

struct WorkStopAndPersonalReconnectTests {
    private let sampleStopTarget = WorkStopTarget(
        session_id: "main",
        turn_id: "turn-1",
        native_turn: 2,
        segment_id: "seg-1",
        node_epoch: 7
    )

    @Test func workStopSurfacesOfflineFailureInsteadOfMaskingAsPendingAndReusesOperationID() async {
        var seenOperationIDs: [String] = []
        let outcome = await AgentWorkTurnView.performWorkStop(target: sampleStopTarget) { request in
            seenOperationIDs.append(request.operation_id)
            throw URLError(.notConnectedToInternet)
        }
        #expect(seenOperationIDs.count == 2)
        #expect(seenOperationIDs.first == seenOperationIDs.last)
        switch outcome {
        case .success(let reply):
            Issue.record("Expected offline failure, got reply: \(reply.status)")
        case .failure(let error):
            let formatted = agentError(error)
            #expect(!formatted.isEmpty)
            #expect(formatted != WorkStopReply(status: "pending").feedback)
        }
    }

    @Test func workStopDoesNotRetryDeterministicClientErrorsAndSurfacesForbiddenMessage() async {
        var attempts = 0
        let outcome = await AgentWorkTurnView.performWorkStop(target: sampleStopTarget) { _ in
            attempts += 1
            throw APIError(status: 403, detail: "not_agent_owner")
        }
        #expect(attempts == 1)
        switch outcome {
        case .success(let reply):
            Issue.record("Expected 403 failure, got reply: \(reply.status)")
        case .failure(let error):
            let formatted = agentError(error)
            #expect(formatted.contains("not_agent_owner"))
            #expect(formatted != WorkStopReply(status: "pending").feedback)
        }
    }

    @Test func workStopRecoversOnTransientFirstErrorWithSameOperationID() async throws {
        var seenOperationIDs: [String] = []
        let outcome = await AgentWorkTurnView.performWorkStop(target: sampleStopTarget) { request in
            seenOperationIDs.append(request.operation_id)
            if seenOperationIDs.count == 1 {
                throw URLError(.networkConnectionLost)
            }
            return WorkStopReply(status: "stopped")
        }
        #expect(seenOperationIDs.count == 2)
        #expect(seenOperationIDs[0] == seenOperationIDs[1])
        let reply = try outcome.get()
        #expect(reply.status == "stopped")
        #expect(reply.feedback == L("本轮已停止", "Turn stopped"))
    }

    @Test func workStopPreservesServerConfirmedPendingWhenFollowUpCheckDropsOffline() async throws {
        var seenOperationIDs: [String] = []
        let outcome = await AgentWorkTurnView.performWorkStop(target: sampleStopTarget) { request in
            seenOperationIDs.append(request.operation_id)
            if seenOperationIDs.count == 1 {
                return WorkStopReply(status: "pending")
            }
            throw URLError(.timedOut)
        }
        #expect(seenOperationIDs.count == 2)
        #expect(seenOperationIDs[0] == seenOperationIDs[1])
        let reply = try outcome.get()
        #expect(reply.status == "pending")
        #expect(reply.feedback == L("停止结果待确认", "Stop result unconfirmed"))
    }

    @Test func personalAssistantEntryRecoversWhenConnectionTransitionsToOnlineAfterOfflineLaunch() async {
        var personal: NativePersonalAgentState? = nil

        // 1. Cold launch while offline fails and keeps personal == nil.
        personal = await ChatListView.resolvePersonalState(existing: personal) {
            throw URLError(.notConnectedToInternet)
        }
        #expect(personal == nil)
        #expect(!ChatListView.shouldRecoverPersonalState(isOnline: false, personal: personal))

        // 2. UserStream transitions to online while personal == nil -> recovery triggers.
        #expect(ChatListView.shouldRecoverPersonalState(isOnline: true, personal: personal))
        let expected = NativePersonalAgentState(
            binding: .init(
                agent_id: "pa-1",
                display_name: "Personal Assistant",
                status: "active",
                node_id: "node-1",
                conversation_id: "conv-pa"
            ),
            creation: nil
        )
        personal = await ChatListView.resolvePersonalState(existing: personal) {
            expected
        }
        #expect(personal?.binding?.conversation_id == "conv-pa")

        // 3. Once loaded, online checks do not re-poll, transient blips keep existing state, and 403 clears it.
        #expect(!ChatListView.shouldRecoverPersonalState(isOnline: true, personal: personal))
        personal = await ChatListView.resolvePersonalState(existing: personal) {
            throw URLError(.timedOut)
        }
        #expect(personal?.binding?.agent_id == "pa-1")

        personal = await ChatListView.resolvePersonalState(existing: personal) {
            throw APIError(status: 403, detail: "forbidden")
        }
        #expect(personal == nil)
    }
}
