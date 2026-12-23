import Foundation

@MainActor
final class ChatEventProcessor {
    var notifiedDedupeKeys: [String] = []

    var cursor: Int?

    var dirtyChats: Set<String> = []

    var needsList = false
    var pendingPersistedCursor: Int?
    var refreshTask: Task<Void, Never>?

    var notificationFloor = 0

    func stop() {
        refreshTask?.cancel()
        refreshTask = nil
    }

    func reset() {
        stop()
        notifiedDedupeKeys.removeAll()
        cursor = nil
        needsList = false
        pendingPersistedCursor = nil
        dirtyChats.removeAll()
    }

    func admit(_ event: UserEvent) -> Int? {
        guard let eventID = event.event_id, eventID > (cursor ?? 0) else { return nil }
        cursor = eventID
        return eventID
    }

    func takeRefresh() -> (chats: Set<String>, list: Bool) {
        let batch = (dirtyChats, needsList)
        dirtyChats.removeAll()
        needsList = false
        return batch
    }

    private static let nonListStreamingEventTypes: Set<String> = [
        "message.delta",
        "thinking.segment",
        "reply_process.updated",
        "reply_process.upserted",
        "tool_call.upserted",
        "tool_call.completed",
    ]

    static func isPureStreamingDeltaEvent(_ event: UserEvent) -> Bool {
        guard let type = event.event_type, nonListStreamingEventTypes.contains(type) else { return false }
        return event.notification_hint == nil
    }

    static func shouldRefreshConversationList(for event: UserEvent, hasLoadedList: Bool) -> Bool {
        if !hasLoadedList { return true }
        return !isPureStreamingDeltaEvent(event)
    }

    func rememberDedupeKey(_ key: String) {
        guard !key.isEmpty else { return }
        if notifiedDedupeKeys.count >= 128 { notifiedDedupeKeys.removeFirst() }
        notifiedDedupeKeys.append(key)
    }
}

extension ChatStore {
    func retryProcessing(_ conversationID: String, noticeMessageID: String) async throws {
        let updated = try await client.retryProcessing(conversationID, noticeMessageID: noticeMessageID)
        if var items = history.timelines[conversationID],
           let idx = items.firstIndex(where: { $0.message?.id == updated.id }) {
            items[idx].message = updated
            history.timelines[conversationID] = items
        } else {
            journal.dirtyChats.insert(conversationID)
            scheduleRefresh()
        }
    }

    func consume(_ event: UserEvent,
                 writeCleanup: @Sendable (ChatRepository, UserEvent, ChatWriteContext) async throws -> ChatEventResult = {
                     try await $0.applyEvent($1, write: $2)
                 }) async {
        let data = event.data ?? .null
        if event.event_type == "contacts.changed" {
            // Revoke visibility before any network read. Only full invalidations also signal hosting changes.
            previews.invalidateMessagePreviews()
            directory.contactsChanged(event.contact_delta)
            if event.contact_delta == nil { _ = try? await client.session.updateUser() }
            return
        }
        if ["team.settings_changed", "team.join_requests_changed"].contains(event.event_type) {
            _ = try? await client.session.updateUser()
        }
        if event.event_type == "team.join_requests_changed" { joinRequestsRevision += 1 }
        if ["agent.status_changed", "agent.lifecycle.changed"].contains(event.event_type) {
            directory.applyAgentStatusEvent(data)
            NotificationCenter.default.post(name: .crewdenContactStatus, object: client, userInfo: ["data": data])
        }
        if event.event_type == "node.status_changed", let id = data["node_id"].stringValue, let status = data["status"].stringValue {
            NotificationCenter.default.post(name: .crewdenNodeStatusChanged, object: client, userInfo: ["node_id": id, "status": status])
        }
        if ["agent.work.updated", "agent.status_changed", "agent.lifecycle.changed"].contains(event.event_type),
           let id = data["agent_id"].stringValue {
            NotificationCenter.default.post(name: .crewdenWorkUpdated, object: client, userInfo: ["agent_id": id])
        }
        if event.event_type == "task_graph.changed" || data["system_notice"]["kind"].stringValue == "task_graph" {
            taskCardsRevision += 1
            let graphID = data["graph_id"].stringValue ?? data["system_notice"]["graph_id"].stringValue ?? ""
            NotificationCenter.default.post(name: .nanoTaskGraphChanged, object: client, userInfo: ["graph_id": graphID])
            if event.event_type == "task_graph.changed", event.event_id == nil { return }
        }
        let chat = data["conversation_id"].stringValue
        if event.event_type == "conversation.execution_cleanup" {
            if let eventID = event.event_id { journal.cursor = max(journal.cursor ?? 0, eventID) }
            if let chat {
                let token = epoch, target = repository
                let advanced = observeExecutionCleanup(chat, revision: data["execution_cleanup_revision"].intValue ?? 0)
                if let target {
                    do {
                        // Another snapshot may supersede the context while this actor call is
                        // queued. Cleanup is monotonic: retry its qualification, not its authority.
                        while token == epoch, target === repository, !Task.isCancelled {
                            let context = try await target.writeContext()
                            guard token == epoch, target === repository, !Task.isCancelled else { return }
                            do { _ = try await writeCleanup(target, event, context); break }
                            catch ChatRepositoryError.staleWrite { continue }
                        }
                    } catch {
                        guard token == epoch, target === repository, !Task.isCancelled,
                              !(error is CancellationError) else { return }
                        // Only current, actual IO failures may degrade storage. An older owner
                        // cannot publish a failure into the partition that replaced it.
                        let reason = error.localizedDescription
                        if let storageController { storageController.reportStorageFailure(reason) }
                        else { storage = .degraded(reason: reason) }
                    }
                }
                guard token == epoch, !Task.isCancelled else { return }
                if advanced { journal.dirtyChats.insert(chat); journal.needsList = true; scheduleRefresh() }
            }
            return
        }
        if event.event_type == "conversation.membership_changed" || event.event_type == "conversation.deleted" {
            previews.invalidateMessagePreviews(conversationID: chat)
            NotificationCenter.default.post(name: .nanoTaskAccessReset, object: client)
            // The cursor-free frame also covers creation, rename and member addition, so the
            // event alone cannot tell "renamed" from "removed". Ask the server.
            if let chat { await verifyAccess(chat) } else { journal.needsList = true; scheduleRefresh() }
            return
        }
        if event.event_type == "user.profile_updated", let uid = data["user_id"].stringValue, !uid.isEmpty {
            previews.invalidateMessagePreviews()
            let nextName = data["display_name"].stringValue
            let hasAvatarKey = event.data?.objectValue?.keys.contains("avatar_version") == true
            let nextAvatar = data["avatar_version"].stringValue
            if let repository {
                if let updated = try? await repository.updateActorProfile(userID: uid, displayName: nextName, avatarVersion: nextAvatar, hasAvatarVersion: hasAvatarKey) {
                    inbox.conversations = inbox.normalizingDeletedActors(updated)
                }
            } else {
                inbox.conversations = inbox.conversations.map { item in
                    var copy = item
                    copy.participants = copy.participants.map { actor in
                        guard actor.type == "user", (actor.user_id ?? actor.id) == uid else { return actor }
                        var next = actor
                        if let nextName { next.display_name = nextName }
                        if hasAvatarKey { next.avatar_version = nextAvatar }
                        return next
                    }
                    return copy
                }
            }
            if let selectedID {
                let inParticipants = inbox.conversations.first(where: { $0.id == selectedID })?.participants.contains(where: { ($0.user_id ?? $0.id) == uid }) == true
                let inTimeline = (history.timelines[selectedID] ?? []).contains { item in
                    guard let message = item.message else { return false }
                    if message.sender_user_id == uid { return true }
                    return (message.receipts ?? []).contains { $0.recipient_id == uid }
                }
                if inParticipants || inTimeline {
                    journal.dirtyChats.insert(selectedID)
                    scheduleRefresh()
                }
            }
            let update = UserProfileUpdate(viewerUserID: user.id, userID: uid, displayName: nextName, avatarVersion: nextAvatar, hasAvatarVersion: hasAvatarKey)
            directory.updateProfile(update, for: uid)
            NotificationCenter.default.post(name: UserProfileUpdate.notification, object: client, userInfo: ["update": update])
            return
        }
        if event.event_type == "conversation.updated", let chat, let nextTitle = data["title"].stringValue, !nextTitle.isEmpty {
            previews.invalidateMessagePreviews(conversationID: chat)
            if let index = inbox.conversations.firstIndex(where: { $0.id == chat }) {
                inbox.conversations[index].title = nextTitle
                let updated = inbox.conversations[index]
                Task {
                    if let request = try? await readRequest() {
                        _ = try? await persistConversation(updated, request: request)
                    }
                }
            }
            if inbox.inspectedConversation?.id == chat {
                inbox.inspectedConversation?.title = nextTitle
            }
            return
        }
        if event.event_type == "conversation.read" || event.event_type == "conversation.preference_updated" {
            if let chat, let index = inbox.conversations.firstIndex(where: { $0.id == chat }) {
                if let unread = data["unread_count"].intValue { inbox.conversations[index].unread_count = max(0, unread) }
                if let mainUnread = data["main_unread_count"].intValue { inbox.conversations[index].main_unread_count = max(0, mainUnread) }
                if let threadUnread = data["unread_thread_count"].intValue { inbox.conversations[index].unread_thread_count = max(0, threadUnread) }
                if let muted = data["is_muted"].boolValue { inbox.conversations[index].is_muted = muted }
                if let pinned = data["is_pinned"].boolValue { inbox.conversations[index].is_pinned = pinned }
                let updated = inbox.conversations[index]
                Task {
                    if let request = try? await readRequest() {
                        _ = try? await persistConversation(updated, request: request)
                    }
                }
            }
            if event.event_type == "conversation.read", let chat, let readRoot = data["thread_root_message_id"].stringValue {
                let remaining = max(0, data["thread_unread_count"].intValue ?? 0)
                receipts.observeRead(chat, rootID: readRoot, remaining: remaining)
                if var list = unreadThreads[chat] {
                    if remaining == 0 {
                        list.removeAll { $0.root_message_id == readRoot }
                    } else if let idx = list.firstIndex(where: { $0.root_message_id == readRoot }) {
                        list[idx].unread_count = remaining
                    }
                    unreadThreads[chat] = list
                }
                if var items = history.timelines[chat] {
                    var patched = false
                    for i in items.indices where items[i].message?.id == readRoot {
                        if items[i].message?.thread != nil {
                            items[i].message?.thread?.unread_count = remaining
                            patched = true
                        }
                    }
                    if patched { history.timelines[chat] = items }
                }
                journal.dirtyChats.insert(chat)
            }
            journal.needsList = true
            scheduleRefresh()
            return
        }
        if event.event_type == "agent.work.updated" { return }
        // Transient receipt hints are not journal events and have no durable cursor.
        if event.event_type == "message.receipts_changed", event.event_id == nil {
            if let chat, chat == selectedID {
                journal.dirtyChats.insert(chat)
                scheduleRefresh()
            }
            return
        }
        guard let eventID = journal.admit(event) else { return }
        if event.event_type == "message.discarded", let id = data["message_id"].stringValue {
            if let chat { previews.invalidateMessagePreviews(conversationID: chat, messageID: id) }
            discardReadRevision = UUID()
            if !access.checkingAccess.isEmpty { scheduleAccessRecovery() }
            history.discard(id, in: chat)
            threadCache.removeDiscardedMessageFromThreadCache(conversationID: chat, messageID: id)
        }
        if event.event_type == "message.reconciled", let chat, let id = data["message_id"].stringValue {
            previews.invalidateMessagePreviews(conversationID: chat, messageID: id)
        }
        var convergedOwnEchoInPlace = false
        if event.event_type == "message.created",
           let chat,
           data["sender_user_id"].stringValue == user.id,
           let messageID = data["message_id"].stringValue,
           let clientKey = data["client_idempotency_key"].stringValue,
           let matched = outbox.optimisticMessages.first(where: { $0.key == clientKey }) {
            var projected = matched.projectedMessage(selfUser: user)
            projected.id = messageID
            projected.delivery_status = data["delivery_status"].stringValue ?? "sent"
            if let createdAt = data["created_at"].stringValue, !createdAt.isEmpty {
                projected.created_at = createdAt
            }
            if let content = data["content"].stringValue {
                projected.content = content
            }
            convergedOwnEchoInPlace = true
            await convergeOptimistic(key: clientKey, message: projected, cleanupRevision: history.executionCleanupRevisions[chat] ?? 0)
        }
        if let chat, !convergedOwnEchoInPlace { journal.dirtyChats.insert(chat) }
        let hasLoadedList = inbox.listPhase != .loadingFirst || !inbox.conversations.isEmpty || inbox.inspectedConversation != nil
        if ChatEventProcessor.shouldRefreshConversationList(for: event, hasLoadedList: hasLoadedList) {
            journal.needsList = true
        }
        if !convergedOwnEchoInPlace, let root = data["thread_root_message_id"].stringValue, root == openThreadRoot {
            threadRevision += 1
        }
        if let chat, chat == selectedID, let root = data["thread_root_message_id"].stringValue {
            scheduleThreadRefresh(chat, root: root)
        }
        let notifyUsers = data["thread_notify_user_ids"].arrayValue
        let shouldNotify = notifyUsers?.contains { $0.stringValue == user.id } ?? true

        if let hint = event.notification_hint {
            if let chat, chat != selectedID, let unread = hint.conversation_unread,
               let index = inbox.conversations.firstIndex(where: { $0.id == chat }) {
                inbox.conversations[index].unread_count = max(0, unread)
            }
            let effectiveMuted = chat.flatMap { id in inbox.conversations.first(where: { $0.id == id })?.is_muted } ?? hint.is_muted
            let targetRoot = hint.thread_root_message_id ?? data["thread_root_message_id"].stringValue
            let viewingTarget = chat != nil && chat == selectedID && (targetRoot == nil || targetRoot == openThreadRoot)
            if hint.eligible,
               hint.replayed != true,
               eventID > journal.notificationFloor,
               let chat,
               !viewingTarget,
               (!effectiveMuted || hint.mentions_viewer),
               !journal.notifiedDedupeKeys.contains(hint.dedupe_key),
               UserDefaults.standard.object(forKey: "nano.foregroundReminders") as? Bool ?? true {
                journal.rememberDedupeKey(hint.dedupe_key)
                banner = ChatBanner(
                    conversationID: chat,
                    threadRootID: targetRoot,
                    kind: hint.kind?.knownValue,
                    fallbackTitle: hint.conversation_title ?? hint.sender_name
                )
            }
        } else {
            // Fallback for synthetic unit-test frames without `notification_hint` (`ChatStateTests`).
            let newMessage = (event.event_type == "message.sent" && data["sender_type"].stringValue == "user")
                || (event.event_type == "message.created" && (data["sender_type"].stringValue != "user" || data["pa_agent_id"].stringValue != nil))
            if newMessage, shouldNotify, eventID > journal.notificationFloor,
               let chat, chat != selectedID, inbox.conversations.contains(where: { $0.id == chat && !$0.is_muted && $0.is_observer != true }),
               data["sender_user_id"].stringValue != user.id,
               UserDefaults.standard.object(forKey: "nano.foregroundReminders") as? Bool ?? true {
                banner = ChatBanner(conversationID: chat, threadRootID: data["thread_root_message_id"].stringValue)
            }
        }
        if ChatEventProcessor.isPureStreamingDeltaEvent(event) {
            journal.pendingPersistedCursor = max(journal.pendingPersistedCursor ?? 0, eventID)
        } else {
            if let pending = journal.pendingPersistedCursor, pending <= eventID {
                journal.pendingPersistedCursor = nil
            }
            await persistEvent(event)
        }
        let isExternalPeer = event.notification_hint?.eligible == true && data["sender_type"].stringValue == "user"
        if shouldNotify, event.event_type == "message.created", data["receipts_requested"].boolValue == true,
           (data["sender_user_id"].stringValue != user.id || isExternalPeer), let id = data["message_id"].stringValue {
            receipts.confirmMessageDelivery([id], client: client)
        }
        scheduleRefresh()
    }

    private func persistEvent(_ event: UserEvent) async {
        guard let repository else { return }
        let token = epoch
        while token == epoch, repository === self.repository, !Task.isCancelled {
            do {
                let context = try await repository.writeContext()
                guard token == epoch, repository === self.repository, !Task.isCancelled else { return }
                _ = try await repository.applyEvent(event, write: context)
                return
            } catch ChatRepositoryError.staleWrite { continue }
            catch { return }
        }
    }

    func flushPendingCursor() async {
        guard let eventID = journal.pendingPersistedCursor else { return }
        journal.pendingPersistedCursor = nil
        guard let repository else { return }
        let token = epoch
        while token == epoch, repository === self.repository, !Task.isCancelled {
            do {
                let context = try await repository.writeContext()
                guard token == epoch, repository === self.repository, !Task.isCancelled else { return }
                try await repository.advanceCursor(eventID, write: context)
                return
            } catch ChatRepositoryError.staleWrite { continue }
            catch { return }
        }
    }

    func scheduleRefresh() {
        guard journal.refreshTask == nil else { return }
        let token = epoch
        journal.refreshTask = Task { [weak self] in
            guard let self else { return }
            defer { if token == self.epoch { self.journal.refreshTask = nil } }
            while !Task.isCancelled, token == self.epoch,
                  self.journal.needsList || !self.journal.dirtyChats.isEmpty || self.journal.pendingPersistedCursor != nil {
                try? await Task.sleep(for: .milliseconds(250))
                guard !Task.isCancelled, token == self.epoch else { return }
                let (chats, list) = self.journal.takeRefresh()
                await self.flushPendingCursor()
                guard !Task.isCancelled, token == self.epoch else { return }
                if list { await self.loadConversations() }
                if let id = self.selectedID, chats.contains(id), (self.inbox.conversations.contains(where: { $0.id == id }) || self.inbox.inspectedConversation?.id == id) { await self.loadChat(id) }
            }
        }
    }
}
