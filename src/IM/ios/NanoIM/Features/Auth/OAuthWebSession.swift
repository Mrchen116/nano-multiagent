import AuthenticationServices
import Foundation
import UIKit

enum OAuthCallbackOutcome: Equatable, Sendable {
    case loginCode(String)
    case linked(provider: String?)
    case failed(code: String, provider: String?)
}

enum OAuthSessionError: Error, LocalizedError, Equatable {
    case cancelled
    case invalidCallback
    case presentationUnavailable

    var errorDescription: String? {
        switch self {
        case .cancelled:
            return L("已取消第三方登录。", "Third-party sign-in was cancelled.")
        case .invalidCallback:
            return L("第三方授权回调无效，请重试。", "Invalid authorization callback. Please try again.")
        case .presentationUnavailable:
            return L("无法打开授权窗口，请重试。", "Unable to open the authorization window. Please try again.")
        }
    }
}

enum OAuthCallbackParser {
    static let callbackScheme = "crewden"

    static func parse(_ url: URL) throws -> OAuthCallbackOutcome {
        guard url.scheme?.lowercased() == callbackScheme,
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            throw OAuthSessionError.invalidCallback
        }
        let items = components.queryItems ?? []
        let query = Dictionary(items.compactMap { item in item.value.map { (item.name, $0) } }, uniquingKeysWith: { _, last in last })
        if let errorCode = query["error"], !errorCode.isEmpty {
            return .failed(code: errorCode, provider: query["provider"])
        }
        if url.host == "auth" && url.path == "/link" && query["status"] == "ok" {
            return .linked(provider: query["provider"])
        }
        if url.host == "auth" && url.path == "/callback", let code = query["code"], !code.isEmpty {
            return .loginCode(code)
        }
        throw OAuthSessionError.invalidCallback
    }
}

/// Runs Google/GitHub OAuth in the system `ASWebAuthenticationSession` without third-party OAuth SDKs.
@MainActor
final class OAuthWebSession: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var activeSession: ASWebAuthenticationSession?

    func run(url: URL, callbackScheme: String = OAuthCallbackParser.callbackScheme) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: callbackScheme) { [weak self] callbackURL, error in
                self?.activeSession = nil
                if let error {
                    let nsError = error as NSError
                    if nsError.domain == ASWebAuthenticationSessionErrorDomain &&
                        nsError.code == ASWebAuthenticationSessionError.canceledLogin.rawValue {
                        continuation.resume(throwing: OAuthSessionError.cancelled)
                    } else {
                        continuation.resume(throwing: error)
                    }
                    return
                }
                guard let callbackURL else {
                    continuation.resume(throwing: OAuthSessionError.invalidCallback)
                    return
                }
                continuation.resume(returning: callbackURL)
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false
            self.activeSession = session
            if !session.start() {
                self.activeSession = nil
                continuation.resume(throwing: OAuthSessionError.presentationUnavailable)
            }
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let activeScene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        if let window = activeScene?.windows.first(where: \.isKeyWindow) ?? activeScene?.windows.first {
            return window
        }
        return ASPresentationAnchor()
    }
}
