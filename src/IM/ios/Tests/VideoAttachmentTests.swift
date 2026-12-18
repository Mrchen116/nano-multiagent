import XCTest
@testable import NanoIM

final class VideoAttachmentTests: XCTestCase {
    func testPlayableVideoClassificationMatchesSharedContracts() {
        let mp4 = ChatAttachment(url: "/im/v1/conversations/c1/attachments/a1", content_type: "video/mp4", file_name: "demo.mp4")
        XCTAssertTrue(mp4.isPlayableVideo)
        XCTAssertFalse(mp4.isRenderableRasterImage)

        let parameterized = ChatAttachment(url: "/im/v1/conversations/c1/attachments/a2", content_type: "video/mp4; codecs=\"avc1.42E01E\"", file_name: "clip.mp4")
        XCTAssertTrue(parameterized.isPlayableVideo)

        let movFallback = ChatAttachment(url: "/im/v1/conversations/c1/attachments/a3", content_type: "application/octet-stream", file_name: "iphone.MOV")
        XCTAssertTrue(movFallback.isPlayableVideo)

        let m4v = ChatAttachment(url: "/im/v1/conversations/c1/attachments/a4", content_type: "video/x-m4v", file_name: "movie.m4v")
        XCTAssertTrue(m4v.isPlayableVideo)

        let mkv = ChatAttachment(url: "/im/v1/conversations/c1/attachments/a5", content_type: "video/x-matroska", file_name: "raw.mkv")
        XCTAssertFalse(mkv.isPlayableVideo)

        let disguisedHtml = ChatAttachment(url: "/im/v1/conversations/c1/attachments/a6", content_type: "video/mp4", file_name: "evil.html")
        XCTAssertFalse(disguisedHtml.isPlayableVideo)

        let svg = ChatAttachment(url: "/im/v1/conversations/c1/attachments/a7", content_type: "image/svg+xml", file_name: "icon.svg")
        XCTAssertFalse(svg.isPlayableVideo)
    }

    func testProtectedAttachmentTargetParsingRejectsForeignAndNonAttachmentPaths() {
        let base = URL(string: "https://im.example.com")!
        let valid = IMClient.protectedAttachmentTarget("/im/v1/conversations/conv_1/attachments/res_2", base: base)
        XCTAssertEqual(valid?.conversationID, "conv_1")
        XCTAssertEqual(valid?.resourceID, "res_2")

        XCTAssertNil(IMClient.protectedAttachmentTarget("/im/v1/conversations/conv_1/images/img_1", base: base))
        XCTAssertNil(IMClient.protectedAttachmentTarget("https://evil.example/im/v1/conversations/conv_1/attachments/res_2", base: base))
        XCTAssertNil(IMClient.protectedAttachmentTarget("/im/v1/conversations/conv_1/attachments/res_2?foo=bar", base: base))
    }

    func testDraftAndReplySummariesIdentifyVideos() {
        XCTAssertEqual(ChatListView.draftSummary(text: nil, photoCount: 0, fileCount: 1, videoCount: 1), L("[视频]", "[Video]"))
        XCTAssertEqual(ChatListView.draftSummary(text: nil, photoCount: 1, fileCount: 1, videoCount: 1), L("[图片]", "[Image]"))
        XCTAssertEqual(ChatListView.draftSummary(text: nil, photoCount: 0, fileCount: 1, videoCount: 0), L("[文件]", "[File]"))

        let reply = ChatReply(
            message_id: "m1",
            sender: ActorRef(type: "user", id: "u1", display_name: "Alice", user_id: "u1"),
            content: "",
            attachments: [ChatAttachment(url: "/im/v1/conversations/c1/attachments/v1", content_type: "video/mp4", file_name: nil)]
        )
        XCTAssertEqual(reply.preview(participants: []), L("视频", "Video"))
    }

    func testProtectedMediaCleanupPurgesTemporaryMediaDirectories() throws {
        let tempRoot = FileManager.default.temporaryDirectory
        let mediaDir = tempRoot.appendingPathComponent("nano-media-test-\(UUID().uuidString)", isDirectory: true)
        let pickedDir = tempRoot.appendingPathComponent("nano-picked-video-test-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: mediaDir, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: pickedDir, withIntermediateDirectories: true)
        try Data("x".utf8).write(to: mediaDir.appendingPathComponent("clip.mp4"))
        try Data("y".utf8).write(to: pickedDir.appendingPathComponent("pick.mov"))

        ProtectedMediaCleanup.purgeAllTemporaryFiles()

        XCTAssertFalse(FileManager.default.fileExists(atPath: mediaDir.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: pickedDir.path))
    }
}
