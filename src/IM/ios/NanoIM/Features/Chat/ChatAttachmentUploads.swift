import UIKit
import Foundation
import Observation

@MainActor @Observable
final class ChatAttachmentUploads {
    var attachments: [String: [ChatAttachment]] = [:]
    var draftPhotos: [String: [DraftPhoto]] = [:]
    var uploadDrafts: [String: [AttachmentUpload]] = [:]
    /// In-memory per-thread draft assets keyed by `"\(conversationID)::\(rootMessageID)"` so leaving/re-entering a thread preserves attachments & quotes without altering SQLite schema.
    var threadDraftPhotos: [String: [DraftPhoto]] = [:]
    var threadUploadedFiles: [String: [ChatAttachment]] = [:]
    var threadUploadDrafts: [String: [AttachmentUpload]] = [:]
    var threadReplies: [String: ChatReply] = [:]
    let localMediaImages = LocalMediaImageStore()

    @ObservationIgnored var photoUploadTasks: [UUID: (conversationID: String, task: Task<ChatAttachment, Error>)] = [:]

    func reset() {
        photoUploadTasks.values.forEach { $0.task.cancel() }
        photoUploadTasks.removeAll()
        localMediaImages.clear()
        attachments.removeAll()
        draftPhotos.removeAll()
        uploadDrafts.removeAll()
        threadDraftPhotos.removeAll()
        threadUploadedFiles.removeAll()
        threadUploadDrafts.removeAll()
        threadReplies.removeAll()
    }

    func clearThreadAssets(for id: String) {
        let scopePrefix = "\(id)::"
        for key in threadDraftPhotos.keys where key.hasPrefix(scopePrefix) {
            threadDraftPhotos[key] = nil
        }
        for key in threadUploadedFiles.keys where key.hasPrefix(scopePrefix) {
            threadUploadedFiles[key] = nil
        }
        for key in threadUploadDrafts.keys where key.hasPrefix(scopePrefix) {
            threadUploadDrafts[key] = nil
        }
        for key in threadReplies.keys where key.hasPrefix(scopePrefix) {
            threadReplies[key] = nil
        }
    }

    func cacheLocalMedia(data: Data, url: String, conversationID: String) {
        guard let decoded = UIImage(data: data) else { return }
        localMediaImages.store(decoded, for: url, conversationID: conversationID)
    }

    func cancelDraftPhotoUploads(for conversationID: String) {
        let draftIDs = Set((draftPhotos[conversationID] ?? []).map(\.id))
        for photoID in draftIDs {
            if let entry = photoUploadTasks.removeValue(forKey: photoID) {
                entry.task.cancel()
            }
        }
    }

    func cancelAllPhotoUploads(for conversationID: String) {
        let matching = photoUploadTasks.filter { $0.value.conversationID == conversationID }.map(\.key)
        for photoID in matching {
            if let entry = photoUploadTasks.removeValue(forKey: photoID) {
                entry.task.cancel()
            }
        }
    }

    func uploadFailureReason(for error: Error) -> (reason: String, retryable: Bool) {
        let api = error as? APIError
        switch api?.status {
        case 413: return (L("文件超过服务允许的大小。", "The file exceeds the server's size limit."), false)
        case 415: return (L("不支持此文件格式。", "This file format is not supported."), false)
        case 507: return (L("暂时无法上传附件。", "Attachments cannot be uploaded right now."), true)
        case 429: return (L("上传过于频繁，请稍后重试。", "Uploads are temporarily rate limited. Try again later."), true)
        default: return (L("图片上传失败，请重试。", "Image upload failed. Please retry."), true)
        }
    }
}

@MainActor
protocol ChatMediaSession: AnyObject {
    var sendEpoch: UUID { get }
    var errors: [String: String] { get set }
    var conversationUpdates: ChatConversationUpdates { get }
    func revokeConversation(_ id: String, reason: ChatRevokeReason?) async
}

@MainActor
struct ChatMediaActions {
    let session: any ChatMediaSession
    let client: IMClient
    let uploads: ChatAttachmentUploads
    let outbox: ChatOutbox
    let access: ChatAccessRecovery
    let inbox: ChatConversationSync

    @discardableResult
    func addThreadDraftPhoto(conversationID id: String, rootMessageID rootID: String, data: Data, fileName: String, contentType: String) -> UUID? {
        guard access.canRead(id) else { return nil }
        let photo = DraftPhoto(data: data, fileName: fileName, contentType: contentType)
        uploads.cacheLocalMedia(data: data, url: "draft://\(photo.id.uuidString)", conversationID: id)
        let key = ChatStore.threadScopeKey(conversationID: id, rootMessageID: rootID)
        uploads.threadDraftPhotos[key, default: []].append(photo)
        return photo.id
    }

    func removeThreadDraftPhoto(conversationID id: String, rootMessageID rootID: String, photoID: UUID) {
        let key = ChatStore.threadScopeKey(conversationID: id, rootMessageID: rootID)
        uploads.threadDraftPhotos[key]?.removeAll { $0.id == photoID }
        if uploads.threadDraftPhotos[key]?.isEmpty == true { uploads.threadDraftPhotos[key] = nil }
    }

    func restoreThreadDraftPhotos(conversationID id: String, rootMessageID rootID: String, photos: [DraftPhoto]) {
        let key = ChatStore.threadScopeKey(conversationID: id, rootMessageID: rootID)
        for photo in photos {
            uploads.cacheLocalMedia(data: photo.data, url: "draft://\(photo.id.uuidString)", conversationID: id)
        }
        uploads.threadDraftPhotos[key] = photos.isEmpty ? nil : photos
    }

    func addThreadUpload(conversationID id: String, rootMessageID rootID: String, data: Data?, name: String, type: String, error: String? = nil) async {
        guard access.canRead(id),
              inbox.inspectedConversation?.id == id || inbox.conversations.contains(where: { $0.id == id }) else { return }
        let key = ChatStore.threadScopeKey(conversationID: id, rootMessageID: rootID)
        let item = AttachmentUpload(data: data, fileName: name, contentType: type, error: error, retryable: data != nil)
        uploads.threadUploadDrafts[key, default: []].append(item)
        if data != nil { await retryThreadUpload(conversationID: id, rootMessageID: rootID, uploadID: item.id) }
    }

    func removeThreadUpload(conversationID id: String, rootMessageID rootID: String, uploadID: UUID) {
        let key = ChatStore.threadScopeKey(conversationID: id, rootMessageID: rootID)
        uploads.threadUploadDrafts[key]?.removeAll { $0.id == uploadID && !$0.uploading }
        if uploads.threadUploadDrafts[key]?.isEmpty == true { uploads.threadUploadDrafts[key] = nil }
    }

    func retryThreadUpload(conversationID id: String, rootMessageID rootID: String, uploadID: UUID) async {
        let key = ChatStore.threadScopeKey(conversationID: id, rootMessageID: rootID)
        guard access.canRead(id),
              let index = uploads.threadUploadDrafts[key]?.firstIndex(where: { $0.id == uploadID }),
              let item = uploads.threadUploadDrafts[key]?[index], let data = item.data,
              item.retryable, !item.uploading, (item.retryAt ?? .distantPast) <= Date() else { return }
        uploads.threadUploadDrafts[key]?[index].uploading = true
        uploads.threadUploadDrafts[key]?[index].error = nil
        do {
            let attachment = try await client.upload(data, fileName: item.fileName, contentType: item.contentType, conversationID: id)
            guard !access.revokedChats.contains(id),
                  inbox.inspectedConversation?.id == id || inbox.conversations.contains(where: { $0.id == id }),
                  uploads.threadUploadDrafts[key]?.contains(where: { $0.id == uploadID }) == true else { return }
            uploads.threadUploadDrafts[key]?.removeAll { $0.id == uploadID }
            if uploads.threadUploadDrafts[key]?.isEmpty == true { uploads.threadUploadDrafts[key] = nil }
            uploads.threadUploadedFiles[key, default: []].append(attachment)
        } catch {
            guard let current = uploads.threadUploadDrafts[key]?.firstIndex(where: { $0.id == uploadID }) else { return }
            let api = error as? APIError
            if [403, 404].contains(api?.status ?? 0) {
                await session.revokeConversation(id, reason: .detailForbidden)
                session.errors[id] = L("你已无法访问此聊天。", "You no longer have access to this conversation.")
                await session.conversationUpdates.loadConversations()
                return
            }
            let reason: String
            switch api?.status {
            case 413: reason = L("文件超过服务允许的大小。", "The file exceeds the server's size limit.")
            case 415: reason = L("不支持此文件格式。", "This file format is not supported.")
            case 507: reason = L("暂时无法上传附件。", "Attachments cannot be uploaded right now.")
            case 429: reason = L("上传过于频繁，请稍后重试。", "Uploads are temporarily rate limited. Try again later.")
            default: reason = L("上传失败，请重试。", "Upload failed. Please retry.")
            }
            uploads.threadUploadDrafts[key]?[current].uploading = false
            uploads.threadUploadDrafts[key]?[current].error = reason
            uploads.threadUploadDrafts[key]?[current].retryable = ![413, 415].contains(api?.status ?? 0)
            let delay = max(api?.retryAfter ?? 0, api?.status == 429 ? 2 : 0)
            uploads.threadUploadDrafts[key]?[current].retryAt = delay > 0 ? Date().addingTimeInterval(delay) : nil
        }
    }

    /// Add a picked or pasted photo to the compact composer strip and begin quiet background pre-upload.
    /// Pre-upload failures stay silent here; sending always succeeds or reports failure inside the outgoing bubble.
    @discardableResult
    func addDraftPhoto(_ id: String, data: Data, fileName: String, contentType: String) -> UUID? {
        guard access.canRead(id),
              inbox.inspectedConversation?.id == id || inbox.conversations.contains(where: { $0.id == id }) else { return nil }
        let photo = DraftPhoto(data: data, fileName: fileName, contentType: contentType)
        uploads.cacheLocalMedia(data: data, url: "draft://\(photo.id.uuidString)", conversationID: id)
        uploads.draftPhotos[id, default: []].append(photo)
        startQuietPreupload(photo, conversationID: id)
        return photo.id
    }

    /// Remove a photo from the composer strip and cancel any in-flight background pre-upload for it.
    func removeDraftPhoto(_ id: String, photoID: UUID) {
        if let existing = uploads.photoUploadTasks.removeValue(forKey: photoID) {
            existing.task.cancel()
        }
        uploads.draftPhotos[id]?.removeAll { $0.id == photoID }
        if uploads.draftPhotos[id]?.isEmpty == true { uploads.draftPhotos[id] = nil }
    }

    func startQuietPreupload(_ photo: DraftPhoto, conversationID id: String) {
        let token = session.sendEpoch
        let task = ensurePhotoUploadTask(photo, conversationID: id)
        Task { @MainActor [weak session, uploads, outbox, access, inbox] in
            guard let session else { return }
            do {
                let attachment = try await task.value
                guard token == session.sendEpoch, !access.revokedChats.contains(id),
                      inbox.inspectedConversation?.id == id || inbox.conversations.contains(where: { $0.id == id }) else { return }
                uploads.cacheLocalMedia(data: photo.data, url: attachment.url, conversationID: id)
                if let idx = uploads.draftPhotos[id]?.firstIndex(where: { $0.id == photo.id }) {
                    uploads.draftPhotos[id]?[idx].uploaded = attachment
                } else {
                    // Hand-off guard: pre-upload can finish after enqueueSend moved the photo into the outbox.
                    outbox.completePhoto(photo.id, with: attachment, in: id)
                }
            } catch {
                guard token == session.sendEpoch, !(error is CancellationError) else { return }
                if let api = error as? APIError, [403, 404].contains(api.status) {
                    await session.revokeConversation(id, reason: .detailForbidden)
                    session.errors[id] = L("你已无法访问此聊天。", "You no longer have access to this conversation.")
                    await session.conversationUpdates.loadConversations()
                }
                // Non-revocation pre-upload failures stay silent in the composer; the outgoing bubble handles retry/failure on send.
            }
        }
    }

    func ensurePhotoUploadTask(_ photo: DraftPhoto, conversationID id: String) -> Task<ChatAttachment, Error> {
        if let existing = uploads.photoUploadTasks[photo.id] {
            return existing.task
        }
        let client = self.client
        let uploadTask = Task<ChatAttachment, Error> {
            try await client.upload(photo.data, fileName: photo.fileName, contentType: photo.contentType, conversationID: id)
        }
        uploads.photoUploadTasks[photo.id] = (conversationID: id, task: uploadTask)
        let token = session.sendEpoch
        Task { @MainActor [weak session, uploads, outbox, access] in
            if let attachment = try? await uploadTask.value, let session,
               token == session.sendEpoch, !access.revokedChats.contains(id) {
                uploads.cacheLocalMedia(data: photo.data, url: attachment.url, conversationID: id)
                outbox.completePhoto(photo.id, with: attachment, in: id)
            }
            if uploads.photoUploadTasks[photo.id]?.task == uploadTask {
                uploads.photoUploadTasks.removeValue(forKey: photo.id)
            }
        }
        return uploadTask
    }

    func addUpload(_ id: String, data: Data?, name: String, type: String, error: String? = nil) async {
        guard access.canRead(id),
              inbox.inspectedConversation?.id == id || inbox.conversations.contains(where: { $0.id == id }) else { return }
        let item = AttachmentUpload(data: data, fileName: name, contentType: type, error: error, retryable: data != nil)
        uploads.uploadDrafts[id, default: []].append(item)
        if data != nil { await retryUpload(id, uploadID: item.id) }
    }
    func removeUpload(_ id: String, uploadID: UUID) {
        uploads.uploadDrafts[id]?.removeAll { $0.id == uploadID && !$0.uploading }
    }
    func retryUpload(_ id: String, uploadID: UUID) async {
        guard access.canRead(id),
              let index = uploads.uploadDrafts[id]?.firstIndex(where: { $0.id == uploadID }),
              let item = uploads.uploadDrafts[id]?[index], let data = item.data,
              item.retryable, !item.uploading, (item.retryAt ?? .distantPast) <= Date() else { return }
        uploads.uploadDrafts[id]?[index].uploading = true
        uploads.uploadDrafts[id]?[index].error = nil
        do {
            // The server applies its current policy; a fixed client limit would reject valid files.
            let attachment = try await client.upload(data, fileName: item.fileName, contentType: item.contentType, conversationID: id)
            // Stream suspension keeps uploads alive; clear/revoke remove this UUID before a late reply.
            guard !access.revokedChats.contains(id),
                  inbox.inspectedConversation?.id == id || inbox.conversations.contains(where: { $0.id == id }),
                  uploads.uploadDrafts[id]?.contains(where: { $0.id == uploadID }) == true else { return }
            uploads.uploadDrafts[id]?.removeAll { $0.id == uploadID }
            uploads.attachments[id, default: []].append(attachment)
        } catch {
            guard let current = uploads.uploadDrafts[id]?.firstIndex(where: { $0.id == uploadID }) else { return }
            let api = error as? APIError
            if [403,404].contains(api?.status ?? 0) {
                await session.revokeConversation(id, reason: .detailForbidden)
                session.errors[id] = L("你已无法访问此聊天。", "You no longer have access to this conversation.")
                await session.conversationUpdates.loadConversations()
                return
            }
            let reason: String
            switch api?.status {
            case 413: reason = L("文件超过服务允许的大小。", "The file exceeds the server's size limit.")
            case 415: reason = L("不支持此文件格式。", "This file format is not supported.")
            case 507: reason = L("暂时无法上传附件。", "Attachments cannot be uploaded right now.")
            case 429: reason = L("上传过于频繁，请稍后重试。", "Uploads are temporarily rate limited. Try again later.")
            default: reason = L("上传失败，请重试。", "Upload failed. Please retry.")
            }
            uploads.uploadDrafts[id]?[current].uploading = false
            uploads.uploadDrafts[id]?[current].error = reason
            uploads.uploadDrafts[id]?[current].retryable = ![413,415].contains(api?.status ?? 0)
            let delay = max(api?.retryAfter ?? 0, api?.status == 429 ? 2 : 0)
            uploads.uploadDrafts[id]?[current].retryAt = delay > 0 ? Date().addingTimeInterval(delay) : nil
        }
    }
}
