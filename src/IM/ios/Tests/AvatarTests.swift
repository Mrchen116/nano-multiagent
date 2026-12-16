import XCTest
import SwiftUI
@testable import NanoIM

final class AvatarTests: XCTestCase {
    func testSharedWebAndNativeAvatarCases() throws {
        struct Cases: Decodable { let agentSeeds: [String:Int]; let colors: [String:String] }
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "avatar-test-cases", withExtension: "json"))
        let cases = try JSONDecoder().decode(Cases.self, from: Data(contentsOf: url))
        for (id, variant) in cases.agentSeeds {
            XCTAssertEqual(PortraitPreview.defaultVariant(for: id), variant, id)
        }
        for (seed, background) in cases.colors {
            XCTAssertEqual(AvatarView.palette[AvatarView.paletteIndex(for: seed)].background, background, seed)
        }
    }

    func testReceiptsAndThreadParticipantsUseTheMessageSenderIdentityEvenAfterLeaving() throws {
        for (suffix, variant) in [("one", 0), ("two", 7)] {
            let id = "uuid-" + suffix
            let actor = ActorRef(type:"agent", id:"pa-" + suffix, display_name:"Milo", user_id:id, role:"personal", avatar_variant:variant)
            let receipt = try JSONDecoder().decode(MessageReceipt.self, from: Data("""
                {"recipient_id":"\(id)","display_name":"Milo","status":"read","recipient":
                 {"type":"agent","id":"pa-\(suffix)","display_name":"Milo","user_id":"\(id)","role":"personal","avatar_variant":\(variant)}}
                """.utf8))
            let thread = ThreadParticipant(actor:actor, id:id, display_name:"Milo")
            let directory = AvatarDirectory()
            let expected = AvatarFace.agent(id:actor.id, personal:true, variant:variant)
            for identity in [AvatarIdentity.actor(actor), .receipt(receipt), .threadParticipant(thread)] {
                XCTAssertEqual(identity.key, id)
                XCTAssertEqual(directory.resolve(identity), expected)
            }
            let current = Contact(user_id:id, kind:"agent", display_name:"Milo", agent_id:actor.id, role:"personal", avatar_variant:9)
            let updated = AvatarDirectory(contacts:[current])
            let legacy = MessageReceipt(recipient_id:id, display_name:"Milo", status:.read)
            XCTAssertEqual(updated.resolve(.receipt(legacy)), updated.resolve(.contact(current)))
            XCTAssertEqual(updated.resolve(.actor(actor)), .agent(id:actor.id, personal:true, variant:9))
        }
    }

    @MainActor
    func testMessageAndReceiptRenderTheSameSelectedFace() throws {
        func pixels(_ identity: AvatarIdentity, size: CGFloat) throws -> Data {
            let renderer = ImageRenderer(content: AvatarView(id: identity, size: size))
            renderer.scale = 1
            return try XCTUnwrap(renderer.uiImage?.pngData())
        }
        var previous: Data?
        for variant in [0, 7] {
            let id = "uuid-\(variant)"
            let actor = ActorRef(type: "agent", id: "pa-\(variant)", display_name: "Milo", user_id: id,
                                 role: "personal", avatar_variant: variant)
            let receipt = MessageReceipt(recipient: actor, recipient_id: id, display_name: "Milo", status: .read)
            let message = ChatMessage(id:"reply", conversation_id:"chat", sender:actor, sender_user_id:id, sender_type:"agent",
                                      content:"hello", attachments:[], delivery_status:"completed", created_at:"2026-11-26T01:00:00Z")
            for size: CGFloat in [24, 32] {
                XCTAssertEqual(try pixels(.receipt(receipt), size: size), try pixels(.sender(message), size: size))
            }
            let face = try pixels(.actor(actor), size: 32)
            XCTAssertNotEqual(previous, face)
            previous = face
        }
    }

    func testRenamedExternalSenderUsesTheLatestVisibleSnapshotRegardlessOfPageOrder() {
        let original = ActorRef(avatar_id:"external:peer", type:"user", id:"owner", display_name:"Lin", user_id:"owner")
        let first = ChatMessage(id:"first", conversation_id:"chat", sender:original, sender_user_id:"owner",
                                sender_type:"user", content:"one", attachments:[], delivery_status:"completed", created_at:"2026-11-25")
        var newer = first
        newer.id = "second"; newer.sender.display_name = "Milo"; newer.created_at = "2026-11-26"
        let directory = AvatarDirectory().includingHistory([newer, first])
        XCTAssertEqual(directory.resolve(.sender(first)), .person("Milo"))
        XCTAssertEqual(directory.resolve(.userID("external:peer")), .person("Milo"))
    }

    func testVisibleHistoryResolvesAnOlderNameOnlyReceiptAfterTheAgentLeaves() {
        let sender = ActorRef(type:"agent", id:"pa", display_name:"Milo", user_id:"uuid", role:"personal", avatar_variant:7)
        var message = ChatMessage(id:"reply", conversation_id:"chat", sender:sender, sender_user_id:"uuid", sender_type:"agent",
                                  content:"hello", attachments:[], delivery_status:"completed", created_at:"2026-11-25")
        let legacy = MessageReceipt(recipient_id:"uuid", display_name:"Milo", status:.read)
        message.receipts = [legacy]
        let directory = AvatarDirectory().includingHistory([message])
        XCTAssertEqual(directory.resolve(.receipt(legacy)), .agent(id:"pa", personal:true, variant:7))
    }

    func testPartialContactRefreshUpdatesExistingViewsByID() {
        var contacts: [String:Contact] = [:]
        var person = Contact(user_id:"user", kind:"human", display_name:"Lin")
        ContactDirectoryUpdate(userID:"me", contacts:[person], complete:true).apply(to:&contacts)
        let old = AvatarIdentity.contact(person)
        person.display_name = "Milo"
        ContactDirectoryUpdate(userID:"me", contacts:[person], complete:false).apply(to:&contacts)
        XCTAssertEqual(AvatarDirectory(contacts:Array(contacts.values)).resolve(old), .person("Milo"))
    }

    func testExternalDisplayIdentityDoesNotResolveToMirrorOwner() {
        let owner = Contact(user_id:"owner", kind:"human", display_name:"Ada", avatar_version:"owner-ver-1")
        let sender = ActorRef(avatar_id:"external:opaque", type:"user", id:"owner", display_name:"Lin", user_id:"owner", avatar_version:"owner-ver-1")
        XCTAssertEqual(AvatarDirectory(contacts:[owner]).resolve(.actor(sender)), .person("Lin", avatar: nil))
    }

    @MainActor
    func testHumanCustomAvatarResolutionMemberFallbackAndMemoryStoreEviction() throws {
        let pendingMember = SettingsMember(
            id: "u-pending",
            username: "pending",
            display_name: "赵敏",
            avatar_version: "ver-pending-1",
            membership_status: "pending",
            is_company_admin: false,
            node_count: 0,
            agent_count: 0
        )
        let directory = AvatarDirectory()
        XCTAssertEqual(
            directory.resolve(.member(pendingMember)),
            .person("赵敏", avatar: UserAvatarRef(userID: "u-pending", version: "ver-pending-1"))
        )

        let store = AvatarImageStore()
        let ref1 = UserAvatarRef(userID: "u-pending", version: "ver-pending-1")
        let ref2 = UserAvatarRef(userID: "u-pending", version: "ver-pending-2")
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let sample = UIGraphicsImageRenderer(size: CGSize(width: 64, height: 64), format: format).image { ctx in
            UIColor.systemBlue.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 64, height: 64))
        }

        // Before image loads: falls back to initials circle without crashing.
        let fallbackRenderer = ImageRenderer(
            content: AvatarView(id: .member(pendingMember), size: 36).environment(\.avatarImageStore, store)
        )
        fallbackRenderer.scale = 1
        let fallbackPixels = try XCTUnwrap(fallbackRenderer.uiImage?.pngData())

        store.installForTesting(sample, for: ref1)
        XCTAssertEqual(store.cachedCount, 1)
        let photoRenderer = ImageRenderer(
            content: AvatarView(id: .member(pendingMember), size: 36).environment(\.avatarImageStore, store)
        )
        photoRenderer.scale = 1
        let photoPixels = try XCTUnwrap(photoRenderer.uiImage?.pngData())
        XCTAssertNotEqual(photoPixels, fallbackPixels)

        // Evicting for new version removes old cached entry while keeping target version if present.
        store.installForTesting(sample, for: ref2)
        store.evict(userID: "u-pending", keepingVersion: "ver-pending-2")
        XCTAssertNil(store.image(for: ref1))
        XCTAssertNotNil(store.image(for: ref2))

        // Sign-out / account switch clears all memory entries immediately.
        store.clear()
        XCTAssertEqual(store.cachedCount, 0)
        XCTAssertNil(store.image(for: ref2))
    }

    func testAvatarImageProcessorRejectsGifAndDownscalesOversizedDimensions() throws {
        let gif = Data(base64Encoded: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")!
        XCTAssertThrowsError(try AvatarImageProcessor.prepareWorkingImage(from: gif)) { err in
            XCTAssertEqual(err as? AvatarImageProcessor.ValidationError, .unsupported)
        }

        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let huge = UIGraphicsImageRenderer(size: CGSize(width: 3000, height: 2000), format: format).pngData { ctx in
            UIColor.orange.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 3000, height: 2000))
        }
        let downscaled = try AvatarImageProcessor.prepareWorkingImage(from: huge)
        XCTAssertLessThanOrEqual(max(downscaled.size.width, downscaled.size.height), 2048)
        let (cropped, mime) = try AvatarImageProcessor.exportCroppedAvatar(source: downscaled, zoom: 1.2, pan: .zero)
        XCTAssertEqual(mime, "image/png")
        let decoded = try XCTUnwrap(UIImage(data: cropped))
        XCTAssertEqual(decoded.size, CGSize(width: 512, height: 512))
    }

    private func makeTestConversation(
        id: String,
        title: String,
        type: String,
        directKind: String?,
        isObserver: Bool?,
        participants: [ActorRef]
    ) -> Conversation {
        Conversation(
            id: id,
            title: title,
            participants: participants,
            participant_ids: participants.map { $0.user_id ?? $0.id },
            type: type,
            direct_kind: directKind,
            owner_id: "u-self",
            creator_id: "u-self",
            is_pinned: false,
            is_muted: false,
            unread_count: 0,
            last_message_preview: nil,
            last_message_sender_name: nil,
            last_message_card: nil,
            last_message_system_notice: nil,
            last_message_at: nil,
            created_at: "2026-12-09T00:00:00Z",
            run_state: nil,
            source_agent_id: nil,
            source_node_id: nil,
            external_source: nil,
            external_chat_id: nil,
            visibility: nil,
            dissolved_at: nil,
            is_member: nil,
            can_write: isObserver == true ? false : true,
            is_observer: isObserver,
            can_change_visibility: nil,
            execution_cleanup_revision: nil
        )
    }

    func testConversationIdentityResolvesPairForObserverAndAgentAgentChats() {
        let selfActor = ActorRef(type: "user", id: "u-self", display_name: "陈先生", user_id: "u-self")
        let pa = ActorRef(type: "agent", id: "pa-main", display_name: "Personal Agent", user_id: "u-pa", role: "personal", avatar_variant: 3)
        let health = ActorRef(type: "agent", id: "agent-health", display_name: "家庭健康助手", user_id: "u-health", avatar_variant: 1)
        let jenny = ActorRef(type: "user", id: "u-jenny", display_name: "jennywei", user_id: "u-jenny")
        let linxia = ActorRef(type: "user", id: "u-linxia", display_name: "林夏", user_id: "u-linxia", avatar_version: "ver-1")

        let directory = AvatarDirectory()

        // Agent ↔ Agent observer chat preserves participant order
        let agentCollab = makeTestConversation(
            id: "c-aa", title: "Personal Agent ↔ 家庭健康助手", type: "direct",
            directKind: "agent-agent", isObserver: true, participants: [pa, health]
        )
        XCTAssertEqual(
            directory.resolve(.conversation(agentCollab, selfID: "u-self")),
            .pair(.agent(id: "pa-main", personal: true, variant: 3), .agent(id: "agent-health", personal: false, variant: 1))
        )
        XCTAssertNil(agentCollab.directActivityAgentID)

        // Legacy agent-agent without is_observer still resolves pair and blocks directActivityAgentID
        let legacyAgentAgent = makeTestConversation(
            id: "c-aa-legacy", title: "Personal Agent ↔ 家庭健康助手", type: "direct",
            directKind: "agent-agent", isObserver: nil, participants: [pa, health]
        )
        XCTAssertEqual(
            directory.resolve(.conversation(legacyAgentAgent, selfID: "u-self")),
            .pair(.agent(id: "pa-main", personal: true, variant: 3), .agent(id: "agent-health", personal: false, variant: 1))
        )
        XCTAssertNil(legacyAgentAgent.directActivityAgentID)

        // Human ↔ PA and PA ↔ Human preserve title order
        let humanPa = makeTestConversation(
            id: "c-hp", title: "jennywei ↔ Personal Agent", type: "direct",
            directKind: "user-agent", isObserver: true, participants: [jenny, pa]
        )
        XCTAssertEqual(
            directory.resolve(.conversation(humanPa, selfID: "u-self")),
            .pair(.person("jennywei", avatar: nil), .agent(id: "pa-main", personal: true, variant: 3))
        )
        XCTAssertNil(humanPa.directActivityAgentID)

        let paHuman = makeTestConversation(
            id: "c-ph", title: "Personal Agent ↔ 林夏", type: "direct",
            directKind: "user-agent", isObserver: true, participants: [pa, linxia]
        )
        XCTAssertEqual(
            directory.resolve(.conversation(paHuman, selfID: "u-self")),
            .pair(.agent(id: "pa-main", personal: true, variant: 3), .person("林夏", avatar: UserAvatarRef(userID: "u-linxia", version: "ver-1")))
        )

        // Dynamic AvatarDirectory refresh updates BOTH members inside .pair
        let refreshedDirectory = AvatarDirectory(contacts: [
            Contact(user_id: "u-pa", kind: "agent", display_name: "Personal Agent", agent_id: "pa-main", role: "personal", avatar_variant: 9),
            Contact(user_id: "u-linxia", kind: "human", display_name: "林夏·更新", avatar_version: "ver-2"),
        ])
        XCTAssertEqual(
            refreshedDirectory.resolve(.conversation(paHuman, selfID: "u-self")),
            .pair(.agent(id: "pa-main", personal: true, variant: 9), .person("林夏·更新", avatar: UserAvatarRef(userID: "u-linxia", version: "ver-2")))
        )

        // Pure-agent group stays .group; normal direct-agent stays single .agent with directActivityAgentID; single-participant observer falls back to single
        let pureAgentGroup = makeTestConversation(
            id: "c-group", title: "多 Agent 巡检群", type: "group",
            directKind: nil, isObserver: true, participants: [pa, health]
        )
        XCTAssertEqual(directory.resolve(.conversation(pureAgentGroup, selfID: "u-self")), .group("c-group"))

        let normalDirectAgent = makeTestConversation(
            id: "c-direct", title: "Personal Agent", type: "direct",
            directKind: "user-agent", isObserver: false, participants: [selfActor, pa]
        )
        XCTAssertEqual(directory.resolve(.conversation(normalDirectAgent, selfID: "u-self")), .agent(id: "pa-main", personal: true, variant: 3))
        XCTAssertEqual(normalDirectAgent.directActivityAgentID, "pa-main")

        let singleObserver = makeTestConversation(
            id: "c-single", title: "Personal Agent", type: "direct",
            directKind: "agent-agent", isObserver: true, participants: [pa]
        )
        XCTAssertEqual(directory.resolve(.conversation(singleObserver, selfID: "u-self")), .agent(id: "pa-main", personal: true, variant: 3))
    }

    @MainActor
    func testPairAvatarRendersDistinctDiagonalOutputAndCutout() throws {
        let pa = ActorRef(type: "agent", id: "pa-main", display_name: "Personal Agent", user_id: "u-pa", role: "personal", avatar_variant: 3)
        let starAgent = ActorRef(type: "agent", id: "agent-star", display_name: "星标助手", user_id: "u-star", avatar_variant: 19) // concave 4-point star
        let jenny = ActorRef(type: "user", id: "u-jenny", display_name: "jennywei", user_id: "u-jenny")
        let linxia = ActorRef(type: "user", id: "u-linxia", display_name: "林夏", user_id: "u-linxia", avatar_version: "ver-photo-1")

        let store = AvatarImageStore()
        let photoRef = UserAvatarRef(userID: "u-linxia", version: "ver-photo-1")
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        let photoImage = UIGraphicsImageRenderer(size: CGSize(width: 64, height: 64), format: fmt).image { ctx in
            UIColor.systemTeal.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 64, height: 64))
        }
        store.installForTesting(photoImage, for: photoRef)

        func renderPNG(_ identity: AvatarIdentity, size: CGFloat = 42, presence: AgentPresenceDot? = nil) throws -> Data {
            let view = AvatarView(id: identity, size: size, presence: presence)
                .environment(\.avatarImageStore, store)
            let renderer = ImageRenderer(content: view)
            renderer.scale = 2
            return try XCTUnwrap(renderer.uiImage?.pngData())
        }

        let pairAA = AvatarIdentity.pair(.actor(pa), .actor(starAgent))
        let pairAAReversed = AvatarIdentity.pair(.actor(starAgent), .actor(pa))
        let pairHumanPa = AvatarIdentity.pair(.actor(jenny), .actor(pa))
        let pairPaHumanPhoto = AvatarIdentity.pair(.actor(pa), .actor(linxia))
        let pairPaHumanInitials = AvatarIdentity.pair(.actor(pa), .actor(ActorRef(type: "user", id: "u-lx2", display_name: "林夏", user_id: "u-lx2")))

        let singlePaPixels = try renderPNG(.actor(pa))
        let aaPixels = try renderPNG(pairAA)
        let aaOnlinePixels = try renderPNG(pairAA, presence: .online)
        let aaReversedPixels = try renderPNG(pairAAReversed)
        let humanPaPixels = try renderPNG(pairHumanPa)
        let paHumanPhotoPixels = try renderPNG(pairPaHumanPhoto)
        let paHumanInitialsPixels = try renderPNG(pairPaHumanInitials)

        XCTAssertNotEqual(aaPixels, singlePaPixels)
        XCTAssertEqual(aaPixels, aaOnlinePixels, "PairAvatar should not overlay a single online status dot")
        XCTAssertNotEqual(aaPixels, aaReversedPixels, "PairAvatar must respect participant order")
        XCTAssertNotEqual(humanPaPixels, singlePaPixels)
        XCTAssertNotEqual(paHumanPhotoPixels, paHumanInitialsPixels)

        // Optional visual sheet export for review evidence when env var is explicitly set
        if let outPath = ProcessInfo.processInfo.environment["PAIR_AVATAR_VERIFY_OUT"], !outPath.isEmpty {
            let dropletPa = ActorRef(type: "agent", id: "pa-drop", display_name: "Personal Agent", user_id: "u-pa-drop", role: "personal", avatar_variant: 21)
            let sheet = VStack(alignment: .leading, spacing: 14) {
                Text("iOS AvatarView .pair (SwiftUI ImageRenderer 2x)")
                    .font(.headline)
                ForEach([("White #FFFFFF", Color.white), ("Selected #F1F1F1", Color(red: 0.945, green: 0.945, blue: 0.945))], id: \.0) { label, bg in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(label).font(.caption).foregroundStyle(.secondary)
                        HStack(spacing: 18) {
                            AvatarView(id: pairAA, size: 42)
                            AvatarView(id: .pair(.actor(dropletPa), .actor(starAgent)), size: 42)
                            AvatarView(id: pairHumanPa, size: 42)
                            AvatarView(id: pairPaHumanInitials, size: 42)
                            AvatarView(id: pairPaHumanPhoto, size: 42)
                            AvatarView(id: pairAA, size: 64)
                        }
                        .padding(14)
                        .background(bg, in: RoundedRectangle(cornerRadius: 12))
                    }
                }
            }
            .padding(20)
            .background(Color(red: 0.96, green: 0.96, blue: 0.97))
            .environment(\.avatarImageStore, store)

            let sheetRenderer = ImageRenderer(content: sheet)
            sheetRenderer.scale = 2
            if let data = sheetRenderer.uiImage?.pngData() {
                try data.write(to: URL(fileURLWithPath: outPath))
            }
        }
    }
}
