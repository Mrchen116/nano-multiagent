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

extension ChatStore {
    @discardableResult
    func addThreadDraftPhoto(conversationID id: String, rootMessageID rootID: String, data: Data, fileName: String, contentType: String) -> UUID? {
        guard access.canRead(id) else { return nil }
        let photo = DraftPhoto(data: data, fileName: fileName, contentType: contentType)
        uploads.cacheLocalMedia(data: data, url: "draft://\(photo.id.uuidString)", conversationID: id)
        let key = Self.threadScopeKey(conversationID: id, rootMessageID: rootID)
        uploads.threadDraftPhotos[key, default: []].append(photo)
        return photo.id
    }

    func removeThreadDraftPhoto(conversationID id: String, rootMessageID rootID: String, photoID: UUID) {
        let key = Self.threadScopeKey(conversationID: id, rootMessageID: rootID)
        uploads.threadDraftPhotos[key]?.removeAll { $0.id == photoID }
        if uploads.threadDraftPhotos[key]?.isEmpty == true { uploads.threadDraftPhotos[key] = nil }
    }

    func restoreThreadDraftPhotos(conversationID id: String, rootMessageID rootID: String, photos: [DraftPhoto]) {
        let key = Self.threadScopeKey(conversationID: id, rootMessageID: rootID)
        for photo in photos {
            uploads.cacheLocalMedia(data: photo.data, url: "draft://\(photo.id.uuidString)", conversationID: id)
        }
        uploads.threadDraftPhotos[key] = photos.isEmpty ? nil : photos
    }

    func addThreadUpload(conversationID id: String, rootMessageID rootID: String, data: Data?, name: String, type: String, error: String? = nil) async {
        guard access.canRead(id),
              inbox.inspectedConversation?.id == id || inbox.conversations.contains(where: { $0.id == id }) else { return }
        let key = Self.threadScopeKey(conversationID: id, rootMessageID: rootID)
        let item = AttachmentUpload(data: data, fileName: name, contentType: type, error: error, retryable: data != nil)
        uploads.threadUploadDrafts[key, default: []].append(item)
        if data != nil { await retryThreadUpload(conversationID: id, rootMessageID: rootID, uploadID: item.id) }
    }

    func removeThreadUpload(conversationID id: String, rootMessageID rootID: String, uploadID: UUID) {
        let key = Self.threadScopeKey(conversationID: id, rootMessageID: rootID)
        uploads.threadUploadDrafts[key]?.removeAll { $0.id == uploadID && !$0.uploading }
        if uploads.threadUploadDrafts[key]?.isEmpty == true { uploads.threadUploadDrafts[key] = nil }
    }

    func retryThreadUpload(conversationID id: String, rootMessageID rootID: String, uploadID: UUID) async {
        let key = Self.threadScopeKey(conversationID: id, rootMessageID: rootID)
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
                await revokeConversation(id, reason: .detailForbidden)
                errors[id] = L("你已无法访问此聊天。", "You no longer have access to this conversation.")
                await loadConversations()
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
        let token = sendEpoch
        let task = ensurePhotoUploadTask(photo, conversationID: id)
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let attachment = try await task.value
                guard token == self.sendEpoch, !self.access.revokedChats.contains(id),
                      self.inbox.inspectedConversation?.id == id || self.inbox.conversations.contains(where: { $0.id == id }) else { return }
                self.uploads.cacheLocalMedia(data: photo.data, url: attachment.url, conversationID: id)
                if let idx = self.uploads.draftPhotos[id]?.firstIndex(where: { $0.id == photo.id }) {
                    self.uploads.draftPhotos[id]?[idx].uploaded = attachment
                } else if let optIdx = self.optimisticMessages.firstIndex(where: { opt in
                    opt.conversationID == id && opt.pendingPhotos.contains(where: { $0.id == photo.id })
                }), let pIdx = self.optimisticMessages[optIdx].pendingPhotos.firstIndex(where: { $0.id == photo.id }) {
                    // Hand-off guard: pre-upload can finish after enqueueSend moved the photo into the outbox.
                    self.optimisticMessages[optIdx].pendingPhotos[pIdx].uploaded = attachment
                    self.optimisticMessages[optIdx].uploadingPhotoIDs.remove(photo.id)
                    self.optimisticMessages[optIdx].failedPhotoIDs.remove(photo.id)
                }
            } catch {
                guard token == self.sendEpoch, !(error is CancellationError) else { return }
                if let api = error as? APIError, [403, 404].contains(api.status) {
                    await self.revokeConversation(id, reason: .detailForbidden)
                    self.errors[id] = L("你已无法访问此聊天。", "You no longer have access to this conversation.")
                    await self.loadConversations()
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
        let token = sendEpoch
        Task { @MainActor [weak self] in
            if let attachment = try? await uploadTask.value, let self,
               token == self.sendEpoch, !self.access.revokedChats.contains(id) {
                self.uploads.cacheLocalMedia(data: photo.data, url: attachment.url, conversationID: id)
                if let optIdx = self.optimisticMessages.firstIndex(where: {
                    $0.conversationID == id && $0.pendingPhotos.contains(where: { $0.id == photo.id })
                }), let pIdx = self.optimisticMessages[optIdx].pendingPhotos.firstIndex(where: { $0.id == photo.id }) {
                    self.optimisticMessages[optIdx].pendingPhotos[pIdx].uploaded = attachment
                    self.optimisticMessages[optIdx].uploadingPhotoIDs.remove(photo.id)
                    self.optimisticMessages[optIdx].failedPhotoIDs.remove(photo.id)
                }
            }
            if self?.uploads.photoUploadTasks[photo.id]?.task == uploadTask {
                self?.uploads.photoUploadTasks.removeValue(forKey: photo.id)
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
                await revokeConversation(id, reason: .detailForbidden)
                errors[id] = L("你已无法访问此聊天。", "You no longer have access to this conversation.")
                await loadConversations()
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
