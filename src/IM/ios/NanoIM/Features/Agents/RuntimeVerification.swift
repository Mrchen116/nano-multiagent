import SwiftUI

struct RuntimeVerificationReply: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlVerifyRuntime]
    let status: String
    let ticket: String?
    let code: String?
}

struct RuntimeRestartReply: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlRestart]
    let ok: Bool
    let resumed: Bool?
    let message: String?
}

struct RuntimeCandidate: Equatable {
    let node: String
    let runtime: String
    let model: String
    let effort: String
    var setupOperationID: String?

    init(node: String, runtime: String, model: String, effort: String = "", setupOperationID: String? = nil) {
        self.node = node; self.runtime = runtime; self.model = model; self.effort = effort
        self.setupOperationID = setupOperationID
    }

    init(node: String, draft: AgentDraft) {
        self.init(node: node, runtime: draft.main_runtime, model: draft.default_model, effort: draft.reasoning_effort)
    }

    var path: String { "/im/v1/nodes/\(agentSegment(node))/runtime-verification" }

    func label(_ engines: [WorkerRuntimeCatalogItem]?, defaultModel: String?) -> String {
        let engine = runtime == "dsh" ? L("内置 API", "Built-in API") : WorkerRuntimeOrder.displayName(runtime, catalog: engines)
        let entry = engines?.first { $0.runtime == runtime }
        let fallback = runtime == "dsh" ? defaultModel : entry?.default_model
        let name = model.isEmpty ? (fallback ?? "") : model
        let display = entry?.models.first { $0.id == name }?.display_name ?? name
        return engine + " · " + (display.isEmpty ? L("默认模型", "Default model") : display)
    }

    func request(_ id: String) -> [String: JSONValue] {
        var body: [String: JSONValue] = ["action":.string("verify"), "verification_id":.string(id), "main_runtime":.string(runtime)]
        if !model.isEmpty { body["default_model"] = .string(model) }
        if !effort.isEmpty { body["reasoning_effort"] = .string(effort) }
        if let setupOperationID, runtime == "dsh" { body["setup_operation_id"] = .string(setupOperationID) }
        return body
    }
}

func runtimeRecoveryReason(_ code: String?) -> String {
    switch code {
    case "node_updating": return L("所属电脑正在更新，请等更新完成后重试。", "The computer is updating. Retry when the update finishes.")
    case "config_operation_pending": return L("正在应用配置，请等配置生效后重试。", "Configuration is being applied. Retry when it finishes.")
    case "agent_disabled": return L("助手未启用，请先启用助手再重试。", "Enable the assistant before retrying.")
    case "agent_node_offline": return L("所属电脑已离线，请等电脑上线后重试。", "The computer is offline. Retry when it reconnects.")
    case "recovery_failed": return L("无法重置当前会话，请检查电脑上的引擎是否正常运行后重试。", "Could not reset the current session. Check that the engine is running on the computer and retry.")
    case "cli_runtime_unready": return L("所选引擎尚未就绪，请在所属电脑上检查安装和登录状态。", "The selected engine is not ready. Check its installation and sign-in on the computer.")
    case "runtime_verification_failed": return L("未能验证回复，请检查模型设置后重试。", "Could not verify a reply. Check the model settings and retry.")
    case "verification_timeout": return L("验证超时，请检查模型服务后重试。", "Verification timed out. Check the model service and retry.")
    case "upstream_server_error": return L("模型服务暂时不可用，请稍后重试或切换服务。", "The model service is unavailable. Try again later or switch services.")
    case "access_denied": return L("模型服务拒绝访问，请检查账号权限。", "The service denied access. Check your account permissions.")
    case "endpoint_not_found": return L("找不到模型服务接口，请检查服务地址。", "Model endpoint not found. Check the service URL.")
    case "invalid_request": return L("模型服务拒绝了验证请求，请检查模型和接口设置。", "The service rejected the verification request. Check the model and API settings.")
    case "agent_busy": return L("助手还有工作在进行，请等它完成后重试。", "The assistant is still working. Wait for it to finish and retry.")
    case "runtime_verification_expired": return L("验证已过期，请重新验证。", "Verification expired. Verify again.")
    case "agent_unavailable": return L("请确认助手已启用且电脑在线，再重试。", "Check that the assistant is enabled and the computer is online, then retry.")
    case "auth_failed": return L("登录或密钥无效，请重新登录或检查密钥。", "Check your API key or sign in again.")
    case "quota_or_rate_limited": return L("额度不足或请求过于频繁，请检查额度或稍后重试。", "Check your quota or retry after the rate limit clears.")
    case "model_not_found": return L("找不到该模型，请重新选择。", "Model not found. Choose another model.")
    case "network_unreachable": return L("无法连接模型服务，请检查电脑的网络和服务地址。", "Check the computer’s network and the service URL.")
    case "empty_response": return L("模型没有返回内容，请重试或换一个模型。", "No reply from the model. Retry or choose another model.")
    case "connection_failed": return L("引擎连接失败，请检查引擎设置后重试。", "Could not connect. Check the engine settings and retry.")
    default: return L("请检查电脑连接和模型设置后重试。", "Check the computer and model settings, then retry.")
    }
}

/// A result is usable only while this page still owns the original request.
@MainActor @Observable final class RuntimeCheck {
    private var active: (id: String, path: String)?
    private var exception: (candidate: RuntimeCandidate, ticket: String)?
    private(set) var issue: String?
    private(set) var testPassed = false
    private(set) var applying = false
    private(set) var skipped = false
    var checking: Bool { active != nil }
    var canContinue: Bool { exception != nil }
    var busy: Bool { checking || applying }

    func cancel(_ client: IMClient) {
        if let active {
            self.active = nil
            Task {
                let _: RuntimeVerificationReply? = try? await client.send(active.path, body: [
                    "action": JSONValue.string("cancel"), "verification_id": .string(active.id)
                ])
            }
        }
        exception = nil; issue = nil; testPassed = false
    }

    func finish() { applying = false; skipped = false }

    private func verify(_ client: IMClient, candidate: RuntimeCandidate) async -> RuntimeVerificationReply? {
        exception = nil; issue = nil; testPassed = false
        let id = UUID().uuidString
        active = (id, candidate.path)
        let reply: RuntimeVerificationReply
        do {
            reply = try await client.send(candidate.path, body: candidate.request(id), timeout: 50)
        } catch {
            reply = RuntimeVerificationReply(status: "failed", ticket: nil, code: (error as? APIError)?.code)
        }
        guard active?.id == id else { return nil }
        active = nil
        guard !Task.isCancelled else { return nil }
        return reply
    }

    /// A saved-model check cannot authorize a configuration change.
    func testModel(_ client: IMClient, candidate: RuntimeCandidate) async {
        guard !busy, let reply = await verify(client, candidate: candidate) else { return }
        switch reply.status {
        case "verified": testPassed = true
        case "unsupported": issue = L("此引擎不支持标准验证，请检查引擎设置。", "This engine cannot verify replies. Check its settings.")
        case "timeout": issue = runtimeRecoveryReason("verification_timeout")
        default: issue = runtimeRecoveryReason(reply.code)
        }
    }

    func authorize(_ client: IMClient, candidate: RuntimeCandidate, allow: Bool) async -> JSONValue? {
        guard !busy else { return nil }
        if allow {
            guard let exception, exception.candidate == candidate else { return nil }
            self.exception = nil; issue = nil; applying = true; skipped = true
            return .object(["ticket":.string(exception.ticket), "allow_unverified":.bool(true)])
        }
        guard let reply = await verify(client, candidate: candidate) else { return nil }
        if let ticket = reply.ticket {
            if reply.status == "verified" {
                applying = true
                return .object(["ticket":.string(ticket)])
            }
            if reply.status == "timeout" || reply.status == "unsupported" {
                exception = (candidate,ticket)
                issue = reply.status == "timeout" ? L("验证超时。","Verification timed out.") : L("此引擎不支持标准验证。","This engine cannot verify replies.")
                return nil
            }
        }
        issue = L("验证失败。","Verification failed. ") + runtimeRecoveryReason(reply.code)
        return nil
    }
}

struct RuntimeFeedback: View {
    enum Intent { case create, change, test }
    let client: IMClient
    let check: RuntimeCheck
    let intent: Intent
    let target: String
    var current: String? = nil
    var startsNewSession = false
    var proceed: (() -> Void)? = nil

    private var applying: String {
        switch intent {
        case .create: L("正在创建…","Creating…")
        case .change: L("正在切换…","Switching…")
        case .test: ""
        }
    }

    private var hint: String {
        let preview = L("将验证 ", "Check that ") + target + L(" 能否回复，可能使用少量额度。", " can reply. This may use a small amount of credit.")
        if intent == .test { return preview + L("仅测试已保存的配置，不会中断当前工作。", " Only the saved configuration is tested. Work will continue uninterrupted.") }
        let handoff = startsNewSession ? L("新引擎将从近期对话摘要开始，保留历史记录。", "The new engine starts from a recent summary. Your history is preserved.") : ""
        return intent == .create ? preview : preview + handoff + L("通过后可能中断当前处理。", " This may interrupt work in progress.")
    }

    private var progress: String {
        let prefix = check.skipped ? L("未验证，", "Unverified. ") : L("已验证，", "Verified. ")
        return prefix + applying + " " + target
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if check.checking {
                HStack {
                    ProgressView().controlSize(.small)
                    Text(L("正在验证 ","Checking ") + target + "…")
                    Spacer(minLength: 4)
                    Button(L("取消验证","Cancel verification")) { check.cancel(client) }
                }
            } else if check.testPassed {
                Text(L("模型测试通过。", "Model test passed. ") + target)
            } else if check.applying {
                Text(progress)
            } else if let issue = check.issue {
                Text(target + " · " + issue).foregroundStyle(.red)
                if let current {
                    Text(L("当前配置仍为 ","Current configuration is still ") + current)
                } else if intent == .create {
                    Text(L("尚未创建。","Nothing created."))
                }
                if check.canContinue, let proceed {
                    Text(L("可重试。继续后模型可能无法回复。","Retry or continue knowing the model may not reply.") +
                         (intent == .create ? "" : L("也可能中断当前处理。"," Ongoing work may be interrupted.")))
                    Button(intent == .create ? L("仍然创建","Create anyway") : L("仍然切换","Switch anyway"), action: proceed)
                }
            } else {
                Text(hint)
            }
        }
        .font(.footnote)
        .foregroundStyle(NanoTheme.muted)
        .buttonStyle(.borderless)
        .tint(NanoTheme.accent)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
