import Foundation

extension IMClient {
    static let sendMessageTimeout: TimeInterval = 15
    static let lookupAttemptTimeout: TimeInterval = 8
    static let interactionDraftTimeout: TimeInterval = 8

    func messages(_ id: String, before: String? = nil) async throws -> MessagePage {
        let query = IMQuery.chatListMessages(limit: "60", before_message_id: before)
        return try await get("/im/v1/conversations/\(id.pathComponent)/messages", query: query)
    }
    func latestMessageSummaries(_ id: String, limit: Int = 5) async throws -> MessagePage {
        let query = IMQuery.chatListMessages(limit: String(limit), view: "summary")
        return try await get("/im/v1/conversations/\(id.pathComponent)/messages", query: query)
    }
    func createConversation(title: String?, type: String, participants: [ActorRef], userID: String, visibility: String? = nil, confirmProjectContextShare: Bool = false) async throws -> Conversation {
        struct Body: Encodable, Sendable, IMHTTPBody {
            static let imRequests: Set<IMNativeOperation> = [.chatCreateConversation]
            let title: String?; let type: String; let participants: [ActorRef]; let visibility: String?; let confirm_project_context_share: Bool?
        }
        return try await send("/im/v1/conversations", body: Body(title: title, type: type,
            participants: [ActorRef(type: "user", id: userID)] + participants.filter { !($0.type == "user" && $0.id == userID) }, visibility: visibility, confirm_project_context_share: confirmProjectContextShare ? true : nil))
    }
    nonisolated func prepareMessage(_ draft: PendingSend, userID: String, participants: [ActorRef] = [], interaction: InteractionReplyInput? = nil) throws -> PendingSend {
        struct Body: Encodable, Sendable {
            let sender: ActorRef; let content: String; let sticker: MessageSticker?; let attachments: [ChatAttachment]?; let timezone: String
            let interaction_reply: InteractionReplyInput?
            let reply_to_message_id: String?
            let reply_quoted_text: String?
            let thread_root_message_id: String?
        }
        var frozen = draft
        if frozen.requestBody == nil {
            let isThreadWithoutAttachments = interaction == nil && draft.threadRootMessageID != nil && draft.attachments.isEmpty
            let replyQuotedText: String? = {
                guard interaction == nil,
                      draft.reply?.message_id != nil,
                      let raw = draft.reply?.quoted_text?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !raw.isEmpty
                else { return nil }
                return String(raw.prefix(1200))
            }()
            frozen.requestBody = try JSONEncoder().encode(Body(sender: ActorRef(type: "user", id: userID),
                content: draft.wireContent ?? ChatText.wire(draft.content, participants: participants),
                sticker: interaction == nil ? draft.sticker : nil,
                attachments: isThreadWithoutAttachments ? nil : draft.attachments,
                timezone: TimeZone.autoupdatingCurrent.identifier, interaction_reply: interaction,
                reply_to_message_id: interaction == nil ? draft.reply?.message_id : nil,
                reply_quoted_text: replyQuotedText,
                thread_root_message_id: interaction == nil ? draft.threadRootMessageID : nil))
        }
        return frozen
    }
    func threadMessages(_ id: String, root: String, before: String? = nil, fromCursor: String? = nil, limit: Int = 15) async throws -> ThreadPage {
        let query = IMQuery.chatRelayThread(limit: String(limit), before: before, from_cursor: fromCursor)
        return try await get("/im/v1/conversations/\(id.pathComponent)/threads/\(root.pathComponent)", query: query)
    }
    func unreadThreads(_ id: String) async throws -> UnreadThreadsResponse {
        try await get("/im/v1/conversations/\(id.pathComponent)/unread-threads")
    }
    func sendThread(_ id: String, root: String, text: String, userID: String, replyTo: String? = nil, idempotencyKey: String? = nil) async throws -> ChatMessage {
        let reply = replyTo.map { ChatReply(message_id: $0, sender: ActorRef(type: "user", id: userID), content: "", attachments: []) }
        let draft = PendingSend(key: idempotencyKey ?? UUID().uuidString, content: text, attachments: [], reply: reply, threadRootMessageID: root)
        return try await sendMessage(id, draft: draft, userID: userID)
    }
    func setThreadFollow(_ id: String, root: String, following: Bool) async throws {
        struct Body: Encodable, Sendable, IMHTTPBody {
            static let imRequests: Set<IMNativeOperation> = [.chatRelayFollow]
            let following: Bool
        }
        let _: [String: Bool] = try await send("/im/v1/conversations/\(id.pathComponent)/threads/\(root.pathComponent)/follow", body: Body(following: following))
    }
    func updateThreadTitle(_ id: String, root: String, title: String) async throws -> ThreadTitleUpdateReply {
        struct Body: Encodable, Sendable, IMHTTPBody {
            static let imRequests: Set<IMNativeOperation> = [.chatRelayUpdateThreadTitle]
            let title: String
        }
        return try await send("/im/v1/conversations/\(id.pathComponent)/threads/\(root.pathComponent)/title", method: "PATCH", body: Body(title: title))
    }
    func sendMessage(_ id: String, draft: PendingSend, userID: String, participants: [ActorRef] = []) async throws -> ChatMessage {
        let frozen = try prepareMessage(draft, userID: userID, participants: participants)
        do {
            return try await encodedRequest(.chatCreateMessage, "/im/v1/conversations/\(id.pathComponent)/messages",
                                     body: frozen.requestBody.map(IMHTTPPayload.json) ?? .none,
                                     idempotencyKey: frozen.key, timeout: Self.sendMessageTimeout)
        } catch let error as APIError where error.status == 422 && error.code == "interaction_background_too_large" {
            throw APIError(status: error.status, detail: L(
                "待发送的卡片背景过大，消息尚未发送。请缩减卡片内容后重试；如需清除待发背景，请在做过改动的设备上离开此聊天。正文和卡片编辑都会保留。",
                "Card background is too large; the message was not sent. Reduce card content and retry, or leave this chat on the devices where you edited cards to clear their pending backgrounds. Your message and card edits are kept."), code: error.code)
        }
    }
    /// Older servers and revoked conversations do not make leaving a chat fail visibly.
    func discardInteractionBackground(_ id: String, through: String) async throws -> Bool {
        do {
            let _: EmptyResponse = try await send("/im/v1/conversations/\(id.pathComponent)/interaction-background/discard", body: ["through": through])
            return true
        } catch let error as APIError where [404, 501].contains(error.status) { return false }
    }
    func lookupMessageAttempt(_ id: String, key: String) async throws -> ChatMessage? {
        do { return try await get("/im/v1/conversations/\(id.pathComponent)/message-attempts/\(key.pathComponent)", timeout: Self.lookupAttemptTimeout) }
        catch let error as APIError where error.status == 404 { return nil }
    }
    func retryProcessing(_ conversationID: String, noticeMessageID: String) async throws -> ChatMessage {
        try await send(
            "/im/v1/conversations/\(conversationID.pathComponent)/messages/\(noticeMessageID.pathComponent)/retry-processing",
            body: EmptyResponse()
        )
    }
    func hideConversation(_ id: String) async throws {
        let _: EmptyResponse = try await send("/im/v1/conversations/\(id.pathComponent)/hide", body: EmptyResponse())
    }
    func resolveMessagePreviews(_ references: [MessagePreviewRefInput]) async throws -> MessagePreviewsResponse {
        try await send("/im/v1/messages/previews", body: MessagePreviewsRequestBody(references: references))
    }
    func upload(_ data: Data, fileName: String, contentType: String, conversationID: String) async throws -> ChatAttachment {
        try await encodedRequest(.mediaUpload, "/im/v1/uploads", body: .binary(data, contentType: contentType),
                          query: IMQuery.mediaUpload(file_name: fileName, conversation_id: conversationID))
    }
    func submitCredentialRequest(requestID: String, credentialKeyID: String, envelope: CredentialHandoffEnvelope) async throws -> ChatCredentialRequest {
        struct Body: Encodable, Sendable, IMHTTPBody {
            static let imRequests: Set<IMNativeOperation> = [.chatSubmitCredentialRequest]
            let credential_key_id: String
            let envelope: CredentialHandoffEnvelope
        }
        let reply: ChatCredentialRequestReply = try await send(
            "/im/v1/credential-requests/\(requestID.pathComponent)/submit",
            body: Body(credential_key_id: credentialKeyID, envelope: envelope)
        )
        return reply.credential_request
    }
    func cancelCredentialRequest(requestID: String) async throws -> ChatCredentialRequest {
        struct Body: Encodable, Sendable, IMHTTPBody {
            static let imRequests: Set<IMNativeOperation> = [.chatCancelCredentialRequest]
        }
        let reply: ChatCredentialRequestReply = try await send(
            "/im/v1/credential-requests/\(requestID.pathComponent)/cancel",
            body: Body()
        )
        return reply.credential_request
    }
}

extension IMClient {
    func transcribe(_ audio: Data) async throws -> String {
        struct Transcript: Decodable, Sendable, IMHTTPReply {
            static let imReplies: Set<IMNativeOperation> = [.mediaTranscribeAudio]
            let text: String
        }
        let result: Transcript = try await encodedRequest(.mediaTranscribeAudio, "/im/v1/audio/transcriptions",
            body: .binary(audio, contentType: "audio/mp4"))
        return result.text
    }
}
