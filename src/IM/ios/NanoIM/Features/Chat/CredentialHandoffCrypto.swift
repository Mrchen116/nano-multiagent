import CryptoKit
import Foundation

/// Native Apple CryptoKit X25519 + HKDF-SHA256 + AES-256-GCM sealing for protected chat credential handoff.
enum CredentialHandoffCrypto {
    static let algorithm = "X25519-HKDF-SHA256-AES-256-GCM"
    static let hkdfInfo = Data("nano-multiagent/credential-handoff-v1".utf8)

    enum CryptoError: Error, LocalizedError {
        case invalidPublicKey
        case invalidRandomLength
        case encodingFailed

        var errorDescription: String? {
            switch self {
            case .invalidPublicKey:
                return L("节点加密公钥无效，请刷新页面后重试。", "Invalid node encryption public key. Refresh and retry.")
            case .invalidRandomLength, .encodingFailed:
                return L("本机加密失败，请重试。", "Local encryption failed. Please retry.")
            }
        }
    }

    static func canonicalJSON<T: Encodable>(_ value: T) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(value)
    }

    /// Seal credential field values to the target node's raw 32-byte X25519 public key.
    /// Optional `ephemeralPrivateKey`, `salt`, and `nonce` are provided strictly for deterministic cross-language tests.
    static func seal<AAD: Encodable>(
        nodePublicKeyBase64: String,
        values: [String: String],
        aad: AAD,
        purpose: NodeCredentialPurpose? = nil,
        ephemeralPrivateKey: Curve25519.KeyAgreement.PrivateKey? = nil,
        salt: Data? = nil,
        nonce: Data? = nil
    ) throws -> CredentialHandoffEnvelope {
        guard let pubData = Data(base64Encoded: nodePublicKeyBase64), pubData.count == 32 else {
            throw CryptoError.invalidPublicKey
        }
        let nodePublic = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: pubData)
        let ephPrivate = ephemeralPrivateKey ?? Curve25519.KeyAgreement.PrivateKey()
        let shared = try ephPrivate.sharedSecretFromKeyAgreement(with: nodePublic)

        let saltData = salt ?? randomBytes(count: 32)
        let nonceData = nonce ?? randomBytes(count: 12)
        guard saltData.count == 32, nonceData.count == 12 else {
            throw CryptoError.invalidRandomLength
        }

        let symmetricKey = shared.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: saltData,
            sharedInfo: purpose.map { Data("crewden/node-secret/v1/\($0.rawValue)".utf8) } ?? hkdfInfo,
            outputByteCount: 32
        )
        let aadData = try canonicalJSON(aad)
        let plaintextData = try canonicalJSON(values)
        let gcmNonce = try AES.GCM.Nonce(data: nonceData)
        let sealed = try AES.GCM.seal(plaintextData, using: symmetricKey, nonce: gcmNonce, authenticating: aadData)
        var combined = Data()
        combined.reserveCapacity(sealed.ciphertext.count + sealed.tag.count)
        combined.append(sealed.ciphertext)
        combined.append(sealed.tag)

        return CredentialHandoffEnvelope(
            version: purpose == nil ? 1 : 2,
            algorithm: algorithm,
            ephemeral_public_key: ephPrivate.publicKey.rawRepresentation.base64EncodedString(),
            salt: saltData.base64EncodedString(),
            nonce: nonceData.base64EncodedString(),
            ciphertext: combined.base64EncodedString()
        )
    }

    private static func randomBytes(count: Int) -> Data {
        var bytes = [UInt8](repeating: 0, count: count)
        let status = SecRandomCopyBytes(kSecRandomDefault, count, &bytes)
        if status == errSecSuccess {
            return Data(bytes)
        }
        var generator = SystemRandomNumberGenerator()
        for i in 0..<count { bytes[i] = UInt8.random(in: 0...255, using: &generator) }
        return Data(bytes)
    }
}
