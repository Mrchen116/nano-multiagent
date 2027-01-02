import XCTest
@testable import NanoIM

final class PermissionPresentationParityTests: XCTestCase {
    private struct VectorFile: Decodable {
        let version: Int
        let cases: [VectorCase]
    }

    private struct VectorCase: Decodable {
        let name: String
        let input: ChatPermissionInput
        let expected: LocalizedExpected
    }

    private struct ChatPermissionInput: Decodable {
        let tool_name: String?
        let tool_input: JSONValue?
        let question: String?
        let action_kind: String?
        let action_title: String?
        let locations: [String]?
        let reason_code: String?
        let request_reason: String?
        let decision_reason: String?
        let reason: String?
        let status: String?
        let decision: String?
    }

    private struct LocalizedExpected: Decodable {
        let zh: ExpectedPresentation
        let en: ExpectedPresentation
    }

    private struct ExpectedPresentation: Decodable {
        let category: String
        let title: String
        let target: String?
        let contextReason: String?
        let decisionReason: String?
        let terminalOutcome: String?
        let statusLabel: String
        let statusTone: String
        let previewText: String
    }

    func testSharedPermissionPresentationVectorsMatchSwiftImplementation() throws {
        let url = try XCTUnwrap(
            Bundle(for: Self.self).url(forResource: "permission-presentation-vectors", withExtension: "json"),
            "Expected permission-presentation-vectors.json symlink in NanoIMTests bundle"
        )
        let decoded = try JSONDecoder().decode(VectorFile.self, from: Data(contentsOf: url))
        XCTAssertGreaterThanOrEqual(decoded.cases.count, 7)

        for item in decoded.cases {
            let perm = ChatPermission(
                request_id: item.name,
                tool_name: item.input.tool_name ?? "",
                tool_input: item.input.tool_input ?? .object([:]),
                question: item.input.question ?? "",
                options: [],
                status: item.input.status ?? "pending",
                decision: item.input.decision,
                reason: item.input.reason,
                action_kind: item.input.action_kind,
                action_title: item.input.action_title,
                locations: item.input.locations,
                reason_code: item.input.reason_code,
                request_reason: item.input.request_reason,
                decision_reason: item.input.decision_reason
            )

            for (locale, expected) in [("zh", item.expected.zh), ("en", item.expected.en)] {
                let actual = presentPermissionRequest(permission: perm, locale: locale)
                XCTAssertEqual(actual.category, expected.category, "\(item.name) [\(locale)] category")
                XCTAssertEqual(actual.title, expected.title, "\(item.name) [\(locale)] title")
                XCTAssertEqual(actual.target, expected.target, "\(item.name) [\(locale)] target")
                XCTAssertEqual(actual.contextReason, expected.contextReason, "\(item.name) [\(locale)] contextReason")
                XCTAssertEqual(actual.decisionReason, expected.decisionReason, "\(item.name) [\(locale)] decisionReason")
                XCTAssertEqual(actual.terminalOutcome, expected.terminalOutcome, "\(item.name) [\(locale)] terminalOutcome")
                XCTAssertEqual(actual.statusLabel, expected.statusLabel, "\(item.name) [\(locale)] statusLabel")
                XCTAssertEqual(actual.statusTone, expected.statusTone, "\(item.name) [\(locale)] statusTone")
                XCTAssertEqual(actual.previewText, expected.previewText, "\(item.name) [\(locale)] previewText")
            }
        }
    }

    func testChatPermissionDecodesBothSummaryTrimmedAndFullPayloads() throws {
        let trimmed = Data(#"{"request_id":"r1","call_id":"c1","status":"resolved","decision":"timed_out"}"#.utf8)
        let decodedTrimmed = try JSONDecoder().decode(ChatPermission.self, from: trimmed)
        XCTAssertEqual(decodedTrimmed.request_id, "r1")
        XCTAssertEqual(decodedTrimmed.status, "resolved")
        XCTAssertEqual(decodedTrimmed.decision, "timed_out")
        XCTAssertEqual(decodedTrimmed.tool_name, "")
        XCTAssertTrue(decodedTrimmed.options.isEmpty)

        let full = Data(#"{"request_id":"r2","tool_name":"write_file","action_kind":"edit","locations":["/tmp/a.md"],"request_reason":"upstream policy check","status":"resolved","decision":"deny","decision_reason":"先不写","worker":{"workerId":"w1","label":"Chair","runtime":"antigravity"}}"#.utf8)
        let decodedFull = try JSONDecoder().decode(ChatPermission.self, from: full)
        XCTAssertEqual(decodedFull.request_reason, "upstream policy check")
        XCTAssertEqual(decodedFull.decision_reason, "先不写")
        XCTAssertEqual(decodedFull.worker?.runtime, "antigravity")
    }

    func testFallbackContentDetectionAndToolApprovalLabels() throws {
        let perm = ChatPermission(
            request_id: "r-legacy",
            tool_name: "write_file",
            tool_input: .object(["kind": .string("edit"), "input": .object(["Path": .string("/tmp/brief.md")])]),
            question: #"write_file {"kind":"edit","input":{"Path":"/tmp/brief.md"}}"#,
            status: "resolved",
            decision: "timed_out"
        )
        XCTAssertTrue(isLegacyPermissionFallbackContent("\(perm.question)\n\n已超时", permissions: [perm]))
        XCTAssertTrue(isLegacyPermissionFallbackContent("[权限审批 · 已超时] 申请写入文件：/tmp/brief.md（未执行）", permissions: [perm]))
        XCTAssertFalse(isLegacyPermissionFallbackContent("我来先核对下路径。", permissions: [perm]))

        try AppLocaleOverride.$current.withValue("zh") {
            XCTAssertEqual(toolApprovalBadgeLabel("user_allow"), "已授权")
            XCTAssertEqual(toolApprovalBadgeLabel("user_deny"), "已拒绝")
            XCTAssertEqual(toolApprovalBadgeLabel("approval_timed_out"), "审批超时")
            XCTAssertEqual(toolApprovalBadgeLabel("approval_cancelled"), "审批已取消")
            XCTAssertEqual(toolApprovalBadgeLabel("approval_unavailable"), "审批失效")
        }
        try AppLocaleOverride.$current.withValue("en") {
            XCTAssertEqual(toolApprovalBadgeLabel("approval_timed_out"), "Approval timed out")
            XCTAssertEqual(toolApprovalBadgeLabel("approval_cancelled"), "Approval cancelled")
        }
    }
}
