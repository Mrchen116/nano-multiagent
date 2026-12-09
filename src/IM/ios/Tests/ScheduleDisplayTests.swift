import XCTest
@testable import NanoIM

final class ScheduleDisplayTests: XCTestCase {
    private struct Vectors: Decodable {
        struct Visibility: Decodable {
            let status: String
            let visible: Bool
            let showsNextRun: Bool
        }
        struct Case: Decodable {
            let name: String
            let schedule: [String: JSONValue]
            let recurring: Bool
            let rawRule: String?
            let zh: String
            let en: String
        }
        let visibility: [Visibility]
        let cases: [Case]
    }

    func testSharedWebAndNativeScheduleDisplayVectors() throws {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "schedule-display-vectors", withExtension: "json"))
        let vectors = try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: url))

        for item in vectors.visibility {
            XCTAssertEqual(ScheduleDisplay.isVisible(status: item.status), item.visible, item.status)
            XCTAssertEqual(ScheduleDisplay.showsNextRun(status: item.status), item.showsNextRun, item.status)
        }

        for item in vectors.cases {
            let zh = ScheduleDisplay.format(schedule: item.schedule, language: "zh-CN")
            let en = ScheduleDisplay.format(schedule: item.schedule, language: "en-US")
            XCTAssertEqual(zh.recurring, item.recurring, "\(item.name) zh recurring")
            XCTAssertEqual(en.recurring, item.recurring, "\(item.name) en recurring")
            XCTAssertEqual(zh.rawRule, item.rawRule, "\(item.name) zh rawRule")
            XCTAssertEqual(en.rawRule, item.rawRule, "\(item.name) en rawRule")
            XCTAssertEqual(zh.rule, item.zh, "\(item.name) zh rule")
            XCTAssertEqual(en.rule, item.en, "\(item.name) en rule")
        }
    }

    func testPausedRowSubtitleOmitsStaleTimestamp() {
        let schedule: [String: JSONValue] = [
            "kind": .string("rrule"),
            "rrule": .string("DTSTART;TZID=Asia/Shanghai:20260701T093000\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR"),
            "scheduledAt": .string("2020-01-01T00:00:00Z"),
        ]
        let pausedZh = ScheduleDisplay.rowSubtitle(schedule: schedule, status: "paused", language: "zh-CN")
        let pausedEn = ScheduleDisplay.rowSubtitle(schedule: schedule, status: "paused", language: "en-US")
        XCTAssertEqual(pausedZh, "每周周一、周三、周五 09:30（Asia/Shanghai）")
        XCTAssertEqual(pausedEn, "Weekly on Mon, Wed, Fri at 09:30 (Asia/Shanghai)")
        XCTAssertFalse(pausedZh.contains("2020"))
        XCTAssertFalse(pausedEn.contains("2020"))

        let activeEn = ScheduleDisplay.rowSubtitle(schedule: schedule, status: "active", language: "en-US", locale: Locale(identifier: "en_US_POSIX"))
        XCTAssertTrue(activeEn.contains("Weekly on Mon, Wed, Fri at 09:30 (Asia/Shanghai) · Next "))
    }

    func testAgentCronJobDecodesThreeStateStatus() throws {
        let payload = """
        [
          {"id":"s1","name":"Daily","schedule":{"kind":"rrule","rrule":"DTSTART;TZID=UTC:20260701T090000\\nRRULE:FREQ=DAILY","scheduledAt":"2026-07-01T09:00:00Z"},"instruction":"Check","status":"active","enabled":true,"delete_after_run":false},
          {"id":"s2","name":"Paused","schedule":{"kind":"rrule","rrule":"DTSTART;TZID=UTC:20260701T090000\\nRRULE:FREQ=DAILY","scheduledAt":"2020-01-01T09:00:00Z"},"instruction":"Check","status":"paused","enabled":false,"delete_after_run":false},
          {"id":"s3","name":"Ended","schedule":{"kind":"rrule","rrule":"DTSTART;TZID=UTC:20260701T090000\\nRRULE:FREQ=DAILY;COUNT=1","scheduledAt":"2020-01-01T09:00:00Z"},"instruction":"Done","status":"ended","enabled":false,"delete_after_run":false}
        ]
        """
        let jobs = try JSONDecoder().decode([AgentCronJob].self, from: Data(payload.utf8))
        let visible = jobs.filter { ScheduleDisplay.isVisible(status: $0.status) }
        XCTAssertEqual(visible.map(\.id), ["s1", "s2"])
        XCTAssertEqual(visible.map(\.status), ["active", "paused"])
    }
}
