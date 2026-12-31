import CryptoKit
import Foundation

enum NodeCredentialPurpose: String, Sendable { case model, channel }

enum NodeCredentialProtection: Sendable {
    case checking, sealed, legacy, unavailable

    static let routeDetermined = Notification.Name("crewden.nodeCredentials.routeDetermined")

    var warning: String? {
        switch self {
        case .checking, .sealed: return nil
        case .legacy: return L("当前使用旧版连接，升级后将自动启用端到端加密。", "This connection uses an older version. End-to-end encryption will turn on automatically after the upgrade.")
        case .unavailable: return NodeCredentialError.hint
        }
    }
}

struct NodeCredentialError: LocalizedError {
    let nodeID: String
    static var hint: String {
        L("无法确认节点加密能力。请检查团队服务和所选电脑是否在线并已更新，再重试。", "Unable to confirm encryption. Check that the team service and selected computer are online and up to date, then retry.")
    }
    var errorDescription: String? { "\(nodeID) · \(Self.hint)" }
}

struct NodeCredentialTarget: Decodable, Sendable {
    let node_id, owner_id, key_id, public_key, connection_id, challenge: String
    let node_epoch: Int

    func matches(nodeID: String, ownerID: String) -> Bool {
        guard node_id == nodeID, owner_id == ownerID, let raw = Data(base64Encoded: public_key), raw.count == 32 else { return false }
        return key_id == "sha256:" + SHA256.hash(data: raw).map { String(format: "%02x", $0) }.joined()
    }
}

private enum CredentialTargetReply: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.onboardingCredentialTarget]
    case sealed(NodeCredentialTarget), legacy
    private enum Keys: CodingKey { case mode }
    private enum Mode: String, Decodable { case sealed, legacy }

    init(from decoder: Decoder) throws {
        let mode = try decoder.container(keyedBy: Keys.self).decode(Mode.self, forKey: .mode)
        self = mode == .sealed ? .sealed(try NodeCredentialTarget(from: decoder)) : .legacy
    }
}

/// Persist only the minimum protocol already seen, never the challenge, key or draft.
struct NodeCredentialRoute: Sendable {
    let ownerID: String
    let generation: Int
    let team: String
    let nodeID: String
    let purpose: NodeCredentialPurpose
    let oldServer: Bool
    let target: NodeCredentialTarget?

    static func serverFlag(_ team: String) -> String { "crewden.credentials.server." + team }

    var sealedFlag: String {
        let parts = [team, ownerID, nodeID, purpose.rawValue].map { Data($0.utf8).base64EncodedString() }
        return "crewden.credentials.sealed." + parts.joined(separator: ".")
    }

    func validate() throws {
        if oldServer && UserDefaults.standard.bool(forKey: Self.serverFlag(team)) ||
            target == nil && UserDefaults.standard.bool(forKey: sealedFlag) {
            throw NodeCredentialError(nodeID: nodeID)
        }
    }
}

extension IMClient {
    func credentialProtection(nodeID: String, purpose: NodeCredentialPurpose) async -> NodeCredentialProtection {
        do {
            let route = try await credentialRoute(nodeID: nodeID, purpose: purpose)
            return route.target == nil ? .legacy : .sealed
        } catch { return .unavailable }
    }

    func credentialRoute(nodeID: String, purpose: NodeCredentialPurpose) async throws -> NodeCredentialRoute {
        let failure = NodeCredentialError(nodeID: nodeID)
        do {
            guard let (ownerID, generation, team) = await session.credentialIdentity() else { throw failure }
            let config = try await authConfig()
            let target: NodeCredentialTarget?
            if let policy = config.node_secret_policy {
                let reply: CredentialTargetReply = try await get("/im/v1/nodes/\(nodeID.pathComponent)/credential-target")
                switch reply {
                case .legacy:
                    guard policy == "compatible" else { throw failure }
                    target = nil
                case .sealed(let value):
                    guard value.matches(nodeID: nodeID, ownerID: ownerID) else { throw failure }
                    target = value
                }
            } else {
                target = nil
            }
            try Task.checkCancellation()
            let route = NodeCredentialRoute(ownerID: ownerID, generation: generation, team: team,
                                            nodeID: nodeID, purpose: purpose, oldServer: config.node_secret_policy == nil, target: target)
            try await session.checkCredentialRoute(route)
            if target != nil { UserDefaults.standard.set(true, forKey: route.sealedFlag) }
            // Use the latest negotiation even if a preview is still pending or the node just upgraded.
            let mode: NodeCredentialProtection = target == nil ? .legacy : .sealed
            await MainActor.run {
                NotificationCenter.default.post(name: NodeCredentialProtection.routeDetermined, object: self,
                                                userInfo: ["node": nodeID, "purpose": purpose.rawValue, "mode": mode])
            }
            return route
        } catch is CancellationError { throw CancellationError() }
        catch { throw failure }
    }
}
