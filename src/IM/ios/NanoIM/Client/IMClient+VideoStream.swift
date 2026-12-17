import Foundation
import SwiftUI
import UniformTypeIdentifiers

struct IMVideoStreamURL: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.mediaVideoStreamUrl]
    let url: String
    let expires_at: String
    let byte_size: Int
    let content_type: String
}

struct ResolvedVideoStream: Sendable {
    let url: URL
    let byteSize: Int
    let contentType: String
    let conversationID: String
}

/// Centralized temporary-file sweep and live-player revocation bus for protected media.
enum ProtectedMediaCleanup {
    static let maxFileUploadBytes = 25 * 1024 * 1024
    static let revokedNotification = Notification.Name("nano.protectedMedia.revoked")
    static let conversationIDKey = "conversationID"
    private static let tempPrefixes = ["nano-media-", "nano-picked-video-"]

    static func notifyRevoked(conversationID: String? = nil) {
        purgeAllTemporaryFiles()
        let userInfo: [AnyHashable: Any]? = conversationID.map { [conversationIDKey: $0] }
        if Thread.isMainThread {
            NotificationCenter.default.post(name: revokedNotification, object: nil, userInfo: userInfo)
        } else {
            DispatchQueue.main.async {
                NotificationCenter.default.post(name: revokedNotification, object: nil, userInfo: userInfo)
            }
        }
    }

    static func purgeAllTemporaryFiles() {
        let dir = FileManager.default.temporaryDirectory
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: dir,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        ) else {
            return
        }
        for url in entries {
            let name = url.lastPathComponent
            if tempPrefixes.contains(where: { name.hasPrefix($0) }) {
                try? FileManager.default.removeItem(at: url)
            }
        }
    }
}

enum PickedVideoError: LocalizedError {
    case tooLarge
    case unreadable

    var errorDescription: String? {
        switch self {
        case .tooLarge:
            return L("视频超过 25 MB 单文件上限，请裁剪或压缩后重试。", "Video exceeds the 25 MB file size limit.")
        case .unreadable:
            return L("无法读取所选视频，请重新选择。", "Unable to read the selected video. Please choose it again.")
        }
    }
}

/// File-backed PhotosPicker transferable that enforces the 25 MiB cap before copying or reading bytes.
struct PickedVideoTransferable: Transferable, Sendable {
    let tempURL: URL
    let fileName: String
    let contentType: String

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { received in
            let source = received.file
            let values = try? source.resourceValues(forKeys: [.fileSizeKey, .contentTypeKey])
            if let size = values?.fileSize, size > ProtectedMediaCleanup.maxFileUploadBytes {
                throw PickedVideoError.tooLarge
            }
            let ext = source.pathExtension.isEmpty ? "mov" : source.pathExtension.lowercased()
            let folder = FileManager.default.temporaryDirectory
                .appendingPathComponent("nano-picked-video-\(UUID().uuidString)", isDirectory: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let rawName = source.lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
            let safeName = rawName.isEmpty ? "video-\(UUID().uuidString.prefix(8)).\(ext)" : rawName
            let dest = folder.appendingPathComponent(safeName)
            do {
                try FileManager.default.copyItem(at: source, to: dest)
                let copiedSize = (try? dest.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
                if copiedSize <= 0 {
                    try? FileManager.default.removeItem(at: folder)
                    throw PickedVideoError.unreadable
                }
                if copiedSize > ProtectedMediaCleanup.maxFileUploadBytes {
                    try? FileManager.default.removeItem(at: folder)
                    throw PickedVideoError.tooLarge
                }
            } catch {
                try? FileManager.default.removeItem(at: folder)
                throw error
            }
            let mime = values?.contentType?.preferredMIMEType
                ?? ChatAttachment.canonicalVideoMime(fileName: safeName, contentType: nil)
                ?? "video/mp4"
            return PickedVideoTransferable(tempURL: dest, fileName: safeName, contentType: mime)
        }
    }
}

extension IMClient {
    /// Extract `(conversationID, resourceID)` strictly from a protected IM attachment URL.
    static func protectedAttachmentTarget(_ source: String, base: URL) -> (conversationID: String, resourceID: String)? {
        guard let url = try? ServerOrigin.resource(source, base: base),
              url.query == nil,
              url.fragment == nil else {
            return nil
        }
        let parts = url.pathComponents
        guard parts.count == 7,
              parts[0] == "/",
              parts[1] == "im",
              parts[2] == "v1",
              parts[3] == "conversations",
              parts[5] == "attachments",
              !parts[4].isEmpty,
              !parts[6].isEmpty else {
            return nil
        }
        return (parts[4], parts[6])
    }

    /// Mint a short-lived signed streaming URL for a protected video attachment.
    func videoStreamURL(_ source: String) async throws -> ResolvedVideoStream {
        guard let target = Self.protectedAttachmentTarget(source, base: baseURL) else {
            throw URLError(.unsupportedURL)
        }
        let path = "/im/v1/conversations/\(target.conversationID.pathComponent)/attachments/\(target.resourceID.pathComponent)/video-stream-url"
        let reply: IMVideoStreamURL = try await get(path)
        let resolved = try ServerOrigin.resource(reply.url, base: baseURL)
        return ResolvedVideoStream(
            url: resolved,
            byteSize: reply.byte_size,
            contentType: reply.content_type,
            conversationID: target.conversationID
        )
    }
}
