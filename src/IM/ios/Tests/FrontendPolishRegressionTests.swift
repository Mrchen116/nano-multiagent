import XCTest
import SwiftUI
import UIKit
@testable import NanoIM

final class FrontendPolishRegressionTests: XCTestCase {
    private func rgba(_ color: Color, style: UIUserInterfaceStyle) -> (r: CGFloat, g: CGFloat, b: CGFloat, a: CGFloat) {
        let traits = UITraitCollection(userInterfaceStyle: style)
        let resolved = UIColor(color).resolvedColor(with: traits)
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        resolved.getRed(&r, green: &g, blue: &b, alpha: &a)
        return (r, g, b, a)
    }

    private func composite(_ fg: (r: CGFloat, g: CGFloat, b: CGFloat, a: CGFloat),
                           over bg: (r: CGFloat, g: CGFloat, b: CGFloat, a: CGFloat)) -> (r: CGFloat, g: CGFloat, b: CGFloat, a: CGFloat) {
        let alpha = fg.a
        return (
            r: fg.r * alpha + bg.r * (1 - alpha),
            g: fg.g * alpha + bg.g * (1 - alpha),
            b: fg.b * alpha + bg.b * (1 - alpha),
            a: 1
        )
    }

    private func luminance(_ c: (r: CGFloat, g: CGFloat, b: CGFloat, a: CGFloat)) -> CGFloat {
        func lin(_ v: CGFloat) -> CGFloat {
            v <= 0.03928 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
    }

    private func contrastRatio(fg: Color, bg: Color, base: Color = NanoTheme.surface, style: UIUserInterfaceStyle) -> CGFloat {
        let baseRGBA = rgba(base, style: style)
        let bgRGBA = composite(rgba(bg, style: style), over: baseRGBA)
        let fgRGBA = composite(rgba(fg, style: style), over: bgRGBA)
        let l1 = luminance(fgRGBA)
        let l2 = luminance(bgRGBA)
        return (max(l1, l2) + 0.05) / (min(l1, l2) + 0.05)
    }

    func testTaskStatusPalettesMeetReadableContrastInLightAndDarkMode() {
        let statuses = ["proposed", "todo", "doing", "waiting", "in_review", "backlog", "paused", "done", "closed"]
        for style in [UIUserInterfaceStyle.light, UIUserInterfaceStyle.dark] {
            let mode = style == .dark ? "dark" : "light"
            for status in statuses {
                let palette = TaskStatusPalette.forStatus(status)
                let ratio = contrastRatio(fg: palette.foreground, bg: palette.background, style: style)
                XCTAssertGreaterThanOrEqual(
                    ratio, 4.2,
                    "TaskStatusPalette(\(status)) contrast too low in \(mode) mode: \(String(format: "%.2f", ratio)):1"
                )
            }
        }
    }

    func testCrewdenStatusPillTonesMeetReadableContrastInLightAndDarkMode() {
        for style in [UIUserInterfaceStyle.light, UIUserInterfaceStyle.dark] {
            let mode = style == .dark ? "dark" : "light"
            for tone in [CrewdenIconTone.brand, .warm, .success, .danger, .neutral] {
                let ratio = contrastRatio(fg: tone.foreground, bg: tone.background, style: style)
                XCTAssertGreaterThanOrEqual(
                    ratio, 4.2,
                    "CrewdenIconTone(\(tone)) contrast too low in \(mode) mode: \(String(format: "%.2f", ratio)):1"
                )
            }
        }
    }

    func testAccentForegroundContrastMeetsWCAGInLightAndDarkMode() {
        for style in [UIUserInterfaceStyle.light, UIUserInterfaceStyle.dark] {
            let mode = style == .dark ? "dark" : "light"
            let ratio = contrastRatio(fg: NanoTheme.accentForeground, bg: NanoTheme.accent, style: style)
            XCTAssertGreaterThanOrEqual(
                ratio, 4.5,
                "NanoTheme.accentForeground on NanoTheme.accent contrast too low in \(mode) mode: \(String(format: "%.2f", ratio)):1"
            )
        }
    }

    /// feat-1188: butter hero keeps dark legible text, and the toggle "on" track stays distinct from its white thumb.
    func testHeroAndToggleOnStayReadableInLightAndDarkMode() {
        for style in [UIUserInterfaceStyle.light, UIUserInterfaceStyle.dark] {
            let mode = style == .dark ? "dark" : "light"
            let hero = contrastRatio(fg: NanoTheme.heroForeground, bg: NanoTheme.hero, style: style)
            XCTAssertGreaterThanOrEqual(hero, 4.5, "hero contrast too low in \(mode) mode: \(hero)")
            let thumb = contrastRatio(fg: Color.white, bg: NanoTheme.toggleOn, style: style)
            XCTAssertGreaterThanOrEqual(thumb, 2.5, "toggle thumb vs on-track contrast too low in \(mode) mode: \(thumb)")
        }
    }

    func testEditableTableNumericCellWithValueOver1000RemainsValid() {
        let columns: [JSONValue] = [
            .object(["props": .object(["header": .string("Budget"), "type": .string("number")])])
        ]
        let rows: [JSONValue] = [
            .object(["values": .array([.number(1250)])])
        ]
        XCTAssertFalse(
            InteractiveEditableTable.hasInvalidNumber(columns: columns, rows: rows),
            "Numeric value 1250 must not be flagged invalid due to locale thousands separator"
        )
        XCTAssertEqual(InteractiveEditableTable.editableCellText(.number(1250), numeric: true), "1250")
    }

    func testMediaImageDownsamplerCapsOversizedPhotosWhilePreservingTallScreenshots() throws {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1

        // 1. Oversized 4000x3000 camera photo (UIImage & raw JPEG Data) is downsampled to <= 2048px JPEG.
        let photoRenderer = UIGraphicsImageRenderer(size: CGSize(width: 4000, height: 3000), format: format)
        let hugePhoto = photoRenderer.image { ctx in
            UIColor.systemPurple.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 4000, height: 3000))
        }
        let preparedPhoto = try XCTUnwrap(MediaImageDownsampler.prepareChatPhoto(from: hugePhoto))
        let decodedPhoto = try XCTUnwrap(UIImage(data: preparedPhoto.data))
        XCTAssertEqual(preparedPhoto.contentType, "image/jpeg")
        XCTAssertLessThanOrEqual(max(decodedPhoto.size.width, decodedPhoto.size.height), 2048)

        let rawHugeJPEG = try XCTUnwrap(hugePhoto.jpegData(compressionQuality: 0.9))
        let preparedRawHuge = try XCTUnwrap(MediaImageDownsampler.prepareChatPhoto(from: rawHugeJPEG))
        let decodedRawHuge = try XCTUnwrap(UIImage(data: preparedRawHuge.data))
        XCTAssertEqual(preparedRawHuge.contentType, "image/jpeg")
        XCTAssertLessThanOrEqual(max(decodedRawHuge.size.width, decodedRawHuge.size.height), 2048)

        // 2. Tall 1200x6000 PNG screenshot (<5MB) is preserved verbatim as lossless PNG without width blur.
        let tallRenderer = UIGraphicsImageRenderer(size: CGSize(width: 1200, height: 6000), format: format)
        let tallScreenshot = tallRenderer.image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 1200, height: 6000))
        }
        let rawPNG = try XCTUnwrap(tallScreenshot.pngData())
        XCTAssertLessThan(rawPNG.count, MediaImageDownsampler.maxDirectBytes)
        let preparedTall = try XCTUnwrap(MediaImageDownsampler.prepareChatPhoto(from: rawPNG))
        XCTAssertEqual(preparedTall.contentType, "image/png")
        XCTAssertEqual(preparedTall.data, rawPNG)

        // 3. Huge tall pasted UIImage (2400x5600) caps shortSide <= 1600 proportionally.
        let hugeTallRenderer = UIGraphicsImageRenderer(size: CGSize(width: 2400, height: 5600), format: format)
        let hugeTall = hugeTallRenderer.image { ctx in
            UIColor.systemBlue.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 2400, height: 5600))
        }
        let preparedHugeTall = try XCTUnwrap(MediaImageDownsampler.prepareChatPhoto(from: hugeTall))
        let decodedHugeTall = try XCTUnwrap(UIImage(data: preparedHugeTall.data))
        XCTAssertEqual(preparedHugeTall.contentType, "image/jpeg")
        XCTAssertLessThanOrEqual(min(decodedHugeTall.size.width, decodedHugeTall.size.height), 1600)

        // 4. Truncated/malformed image header returns nil instead of passing through corrupt bytes.
        let truncatedPNG = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
        XCTAssertNil(MediaImageDownsampler.prepareChatPhoto(from: truncatedPNG))
    }

    func testAvatarProcessorAcceptsLargeStaticPhotoOver5MBByDownscaling() throws {
        // Reproduces bug where prepareWorkingImage rejects normal >5MB iPhone camera photos BEFORE downscaling to 512x512.
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 2200, height: 2200))
        let image = renderer.image { ctx in
            for y in stride(from: 0, to: 2200, by: 20) {
                UIColor(hue: CGFloat(y % 360) / 360.0, saturation: 0.8, brightness: 0.9, alpha: 1).setFill()
                ctx.fill(CGRect(x: 0, y: y, width: 2200, height: 20))
            }
        }
        // Uncompressed PNG / padded JPEG exceeding 5MB:
        let rawPNG = try XCTUnwrap(image.pngData())
        var oversized = rawPNG
        if oversized.count <= 5 * 1024 * 1024 {
            // Pad TIFF/PNG ancillary or use higher-entropy noise? Create a 3000x3000 noisy image >5MB.
            let width = 1800, height = 1800
            var bytes = [UInt8](repeating: 0, count: width * height * 4)
            var seed: UInt32 = 0x12345678
            for i in 0..<(width * height) {
                seed = seed &* 1664525 &+ 1013904223
                bytes[i * 4] = UInt8((seed >> 16) & 0xFF)
                bytes[i * 4 + 1] = UInt8((seed >> 8) & 0xFF)
                bytes[i * 4 + 2] = UInt8(seed & 0xFF)
                bytes[i * 4 + 3] = 255
            }
            let provider = try XCTUnwrap(CGDataProvider(data: Data(bytes) as CFData))
            let cgImage = try XCTUnwrap(CGImage(
                width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32,
                bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent
            ))
            oversized = try XCTUnwrap(UIImage(cgImage: cgImage).pngData())
        }
        XCTAssertGreaterThan(oversized.count, 5 * 1024 * 1024)
        let working = try AvatarImageProcessor.prepareWorkingImage(from: oversized)
        let exported = try AvatarImageProcessor.exportCroppedAvatar(source: working, zoom: 1, pan: .zero, ringDiameter: 240)
        XCTAssertLessThanOrEqual(exported.0.count, 5 * 1024 * 1024)
    }

    private func focusItemJSON(_ graph: String, _ node: String, title: String, status: String = "doing") -> String {
        """
        {"graph_id":"\(graph)","root_node_id":"\(node)","node_id":"\(node)","revision":1,"updated_at":"2026-12-08T00:00:00Z","updated_by":"u1","relative_url":"/tasks/\(graph)","title":"\(title)","status":"\(status)","mode":"none","conversation":{"id":"c1","title":"Chat 1","visibility":"private","is_member":true,"can_write":true}}
        """
    }

    private func decodeFocus(needsYou: [String] = [], active: [String] = [], activeCursor: String? = nil) throws -> TaskFocusResponse {
        let cursorJSON = activeCursor.map { "\"\($0)\"" } ?? "null"
        let json = """
        {
          "needs_you": [\(needsYou.joined(separator: ","))],
          "stashed": [],
          "active": [\(active.joined(separator: ","))],
          "goals": [],
          "completed": [],
          "counts": {"needs_you":\(needsYou.count),"stashed":0,"active":\(active.count),"goals":0,"completed":0},
          "next_cursors": {"active":\(cursorJSON)}
        }
        """
        return try JSONDecoder().decode(TaskFocusResponse.self, from: Data(json.utf8))
    }

    func testTasksViewMergePolledPage1PreservesPaginatedTailWithoutResurrectingDeletions() throws {
        let n1 = focusItemJSON("g1", "n1", title: "Item 1")
        let n1Updated = focusItemJSON("g1", "n1", title: "Item 1 updated")
        let n2 = focusItemJSON("g2", "n2", title: "Item 2", status: "todo")
        let n3 = focusItemJSON("g3", "n3", title: "Item 3", status: "todo")

        // 1. Paginated section preserves page-2+ tail items and its page-3 cursor.
        let paginatedCurrent = try decodeFocus(active: [n1, n2], activeCursor: "cursor-page-3")
        let freshPage1 = try decodeFocus(active: [n1Updated], activeCursor: "cursor-page-2")
        let merged = TasksView.mergePolledPage1(
            current: paginatedCurrent,
            fresh: freshPage1,
            paginatedSections: ["active"],
            paginatedTailIDs: ["active": ["g2:n2"]]
        )
        XCTAssertEqual(merged.active.map(\.id), ["g1:n1", "g2:n2"])
        XCTAssertEqual(merged.active.first?.title, "Item 1 updated")
        XCTAssertEqual(merged.next_cursors.active, "cursor-page-3")

        // 2. Paginated section at the last page (oldCursor == nil) does NOT resurrect headCursor.
        let exhaustedCurrent = try decodeFocus(active: [n1, n2], activeCursor: nil)
        let mergedExhausted = TasksView.mergePolledPage1(
            current: exhaustedCurrent,
            fresh: freshPage1,
            paginatedSections: ["active"],
            paginatedTailIDs: ["active": ["g2:n2"]]
        )
        XCTAssertEqual(mergedExhausted.active.map(\.id), ["g1:n1", "g2:n2"])
        XCTAssertNil(mergedExhausted.next_cursors.active)

        // 3. Unpaginated section lets remotely completed/deleted page-1 items disappear immediately.
        let unpaginatedCurrent = try decodeFocus(active: [n1, n2], activeCursor: nil)
        let mergedUnpaginated = TasksView.mergePolledPage1(
            current: unpaginatedCurrent,
            fresh: freshPage1,
            paginatedSections: [],
            paginatedTailIDs: [:]
        )
        XCTAssertEqual(mergedUnpaginated.active.map(\.id), ["g1:n1"])

        // 4. Tail item moved into another section (e.g. needs_you) is deduplicated across sections.
        let movedFresh = try decodeFocus(needsYou: [n2], active: [n1Updated], activeCursor: "cursor-page-2")
        let currentWithN3 = try decodeFocus(active: [n1, n2, n3], activeCursor: nil)
        let mergedMoved = TasksView.mergePolledPage1(
            current: currentWithN3,
            fresh: movedFresh,
            paginatedSections: ["active"],
            paginatedTailIDs: ["active": ["g2:n2", "g3:n3"]]
        )
        XCTAssertEqual(mergedMoved.needs_you.map(\.id), ["g2:n2"])
        XCTAssertEqual(mergedMoved.active.map(\.id), ["g1:n1", "g3:n3"])
    }

    func testCompletedTailDropsReopenedTasksAndResetsAfterAccessChange() throws {
        var previous = try decodeFocus()
        previous.completed = try decodeFocus(active: [
            focusItemJSON("g1", "n1", title: "Reopen", status: "done"),
            focusItemJSON("g2", "n2", title: "Private", status: "done")
        ]).active
        previous.next_cursors.completed = "third"
        let latest = try decodeFocus(active: [focusItemJSON("g1", "n1", title: "Reopened")])
        let merged = TasksView.mergePolledPage1(current: previous, fresh: latest,
            paginatedSections: ["completed"], paginatedTailIDs: ["completed": ["g1:n1", "g2:n2"]])
        XCTAssertEqual(merged.completed.map(\.id), ["g2:n2"])
        XCTAssertEqual(merged.next_cursors.completed, "third")
        let reset = TasksView.mergePolledPage1(current: merged, fresh: latest,
            paginatedSections: [], paginatedTailIDs: [:])
        XCTAssertTrue(reset.completed.isEmpty)
        XCTAssertNil(reset.next_cursors.completed)
    }

    func testAgentWorkPresentationHeaderStatusReflectsActiveDelegatedWork() {
        let runningChild = AgentWorkSession(
            session_id: "child-1", scope: "worker", job_id: nil, trigger: nil,
            parent_session_id: "main", parent_tool_call_id: nil, child_agent_id: nil,
            description: "Worker", title: nil, status: "running"
        )
        let page = AgentWorkPage(
            root_agent_id: "a1", main_session_id: "main", revision: 1,
            node_connection_state: "online", main_execution: "idle",
            record_sync_state: "current", latest_main_usage: nil,
            other_executions: [runningChild], control_items: nil,
            turns: [], next_cursor: nil, next_turn_id: nil,
            catalog: nil, timeline: nil, next_turn_seq: nil, execution_links_revision: nil
        )
        let status = AgentWorkPresentation.headerStatus(root: page, online: true)
        XCTAssertNotEqual(status, agentWorkStatus("idle"))
        XCTAssertEqual(AgentWorkPresentation.headerStatus(root: page, online: false), L("离线", "Offline"))
    }
}
