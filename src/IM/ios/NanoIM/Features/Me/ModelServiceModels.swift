import Foundation
import Observation

let allReasoningEffortLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
let geminiReasoningEffortLevels = ["minimal", "low", "medium", "high"]

func reasoningLevelLabel(_ level: String) -> String {
    switch level {
    case "off": return L("关闭", "Off")
    case "none": return L("无", "None")
    case "minimal": return L("极低", "Minimal")
    case "low": return L("低", "Low")
    case "medium": return L("中", "Medium")
    case "high": return L("高", "High")
    case "xhigh": return L("极高", "Extra high")
    case "max": return L("最高", "Maximum")
    default: return level
    }
}

struct ReasoningEffortRow: Equatable, Identifiable, Sendable {
    var id = UUID()
    var level: String
    var value: String

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.level == rhs.level && lhs.value == rhs.value
    }
}

enum ReasoningEffortsWire: Codable, Sendable, Equatable {
    case disabled
    case map([String: String?])

    init(from decoder: Decoder) throws {
        let single = try decoder.singleValueContainer()
        if single.decodeNil() {
            self = .disabled
            return
        }
        let dict = try single.decode([String: String?].self)
        self = .map(dict)
    }

    func encode(to encoder: Encoder) throws {
        switch self {
        case .disabled:
            var single = encoder.singleValueContainer()
            try single.encodeNil()
        case .map(let dict):
            var container = encoder.container(keyedBy: DynamicCodingKey.self)
            for (key, value) in dict {
                let codingKey = DynamicCodingKey(stringValue: key)
                if let value {
                    try container.encode(value, forKey: codingKey)
                } else {
                    try container.encodeNil(forKey: codingKey)
                }
            }
        }
    }

    private struct DynamicCodingKey: CodingKey {
        var stringValue: String
        var intValue: Int? { nil }
        init(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { nil }
    }
}

struct DiscoveredModel: Decodable, Sendable, Identifiable, Equatable {
    let id: String
    let name: String?
    let context_window: Int?
    let max_tokens: Int?
    let input: [String]?
}

struct ModelUsage: Decodable, Sendable, Equatable {
    let agent_id: String
    let display_name: String
    let role: String

    var requiresReplacement: Bool { role != "system:default" && role != "system:auto_approval" }
    var roleLabel: String {
        switch role {
        case "main": return L("主模型", "Primary")
        case "inherited": return L("跟随默认", "Inherited")
        case "fallback": return L("备用", "Fallback")
        case "worker_default": return L("后台默认", "Worker default")
        case "worker_allowed": return L("后台允许", "Allowed for workers")
        case "system:default": return L("电脑默认", "Computer default")
        case "system:approval": return L("安全审核", "Safety review")
        case "system:auto_approval": return L("自动审核", "Automatic review")
        default: return role
        }
    }
}

struct ModelReplacement: Encodable, Sendable, Equatable {
    let from: String
    let to: String
}

struct ModelServiceModel: Codable, Sendable, Equatable {
    // Model IDs remain editable; row identity must survive editing and removing adjacent rows.
    var editorID = UUID()
    private var editingManualID = false
    var id: String
    var name: String? = nil
    var usage: [ModelUsage] = []
    var original_name: String?
    var display_name: String?
    var context_window: Int?
    var max_tokens: Int?
    var input: [String]?
    private(set) var reasoning: AgentModelOption.Reasoning?
    private(set) var legacy_capabilities: Bool?
    private(set) var legacy_reasoning: Bool?
    private(set) var reply_limit: Int?
    // A nil edit preserves the saved limit. An empty edit explicitly clears it.
    var replyLimitEdit: String?
    var reasoning_efforts: ReasoningEffortsWire? = nil
    var reasoningRows: [ReasoningEffortRow]? = nil
    var reasoningTouched = false

    var reasoningSummary: String {
        let label = L("推理强度", "Reasoning") + " · "
        if reasoning?.kind == "fixed" { return label + L("固定（由模型自动控制）", "Fixed (managed by the model)") }
        guard let reasoning, reasoning.kind == "selectable", let levels = reasoning.levels, !levels.isEmpty else {
            return label + L("暂未获取档位信息", "Level information unavailable")
        }
        return label + levels.map { level in
            reasoningLevelLabel(level) + (level == reasoning.default ? L("（默认）", " (default)") : "")
        }.joined(separator: " / ")
    }

    /// Only the original catalog choice supplied defaults. An intermediate typed ID did not.
    mutating func editID(_ value: String, catalog: ModelServiceCatalog?) {
        let oldID = id.trimmingCharacters(in: .whitespacesAndNewlines)
        id = value
        let newID = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard oldID != newID else { return }
        replyLimitEdit = nil
        reasoning = catalog?.models.first { $0.id == newID }?.reasoning
        guard !editingManualID else { return }
        editingManualID = true
        guard let original = catalog?.models.first(where: { $0.id == oldID }) else { return }
        if display_name == original.name { display_name = nil }
        if context_window == original.contextWindow { context_window = nil }
        if max_tokens == original.maxTokens { max_tokens = nil }
        if input == original.inputModalities { input = nil }
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, usage, original_name, display_name, context_window, max_tokens, input, reasoning, reasoning_efforts
        case legacy_capabilities, legacy_reasoning, reply_limit
    }

    init(
        id: String,
        name: String? = nil,
        display_name: String? = nil,
        context_window: Int? = nil,
        max_tokens: Int? = nil,
        input: [String]? = nil,
        reasoning_efforts: ReasoningEffortsWire? = nil,
        reasoning: AgentModelOption.Reasoning? = nil
    ) {
        self.id = id
        self.name = name
        self.display_name = display_name
        self.context_window = context_window
        self.max_tokens = max_tokens
        self.input = input
        self.reasoning = reasoning
        self.reasoning_efforts = reasoning_efforts
        self.reasoningRows = Self.rows(from: reasoning_efforts)
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name)
        usage = try c.decodeIfPresent([ModelUsage].self, forKey: .usage) ?? []
        display_name = try c.decodeIfPresent(String.self, forKey: .display_name)
        context_window = try c.decodeIfPresent(Int.self, forKey: .context_window)
        max_tokens = try c.decodeIfPresent(Int.self, forKey: .max_tokens)
        input = try c.decodeIfPresent([String].self, forKey: .input)
        reasoning = try c.decodeIfPresent(AgentModelOption.Reasoning.self, forKey: .reasoning)
        legacy_capabilities = try c.decodeIfPresent(Bool.self, forKey: .legacy_capabilities)
        legacy_reasoning = try c.decodeIfPresent(Bool.self, forKey: .legacy_reasoning)
        reply_limit = try c.decodeIfPresent(Int.self, forKey: .reply_limit)
        reasoning_efforts = try c.decodeIfPresent(ReasoningEffortsWire.self, forKey: .reasoning_efforts)
        reasoningRows = Self.rows(from: reasoning_efforts)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encodeIfPresent(original_name, forKey: .original_name)
        try c.encodeIfPresent(display_name, forKey: .display_name)
        try c.encodeIfPresent(context_window, forKey: .context_window)
        try c.encodeIfPresent(max_tokens, forKey: .max_tokens)
        if let edit = replyLimitEdit {
            if edit.isEmpty { try c.encodeNil(forKey: .reply_limit) }
            else { try c.encodeIfPresent(Int(edit), forKey: .reply_limit) }
        }
        try c.encodeIfPresent(input, forKey: .input)
        try c.encodeIfPresent(reasoning_efforts, forKey: .reasoning_efforts)
    }

    static func rows(from wire: ReasoningEffortsWire?) -> [ReasoningEffortRow]? {
        guard case .map(let dict) = wire else { return nil }
        let ordered = allReasoningEffortLevels.compactMap { level -> ReasoningEffortRow? in
            guard let raw = dict[level] else { return nil }
            return ReasoningEffortRow(level: level, value: raw ?? "")
        }
        return ordered.isEmpty ? nil : ordered
    }

    static func defaultRows(for protocolName: String?) -> [ReasoningEffortRow] {
        if protocolName == "google-generative-ai" {
            return geminiReasoningEffortLevels.map { ReasoningEffortRow(level: $0, value: $0) }
        }
        return [
            ReasoningEffortRow(level: "off", value: ""),
            ReasoningEffortRow(level: "low", value: "low"),
            ReasoningEffortRow(level: "medium", value: "medium"),
            ReasoningEffortRow(level: "high", value: "high"),
        ]
    }

    func serializedReasoningEfforts(custom: Bool) -> ReasoningEffortsWire? {
        guard custom else { return nil }
        guard let rows = reasoningRows else {
            return reasoningTouched ? .disabled : nil
        }
        var dict: [String: String?] = [:]
        for row in rows {
            dict[row.level] = row.level == "off" ? nil : row.value.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return .map(dict)
    }

    func reasoningValidationError(protocolName: String?) -> String? {
        guard let rows = reasoningRows else { return nil }
        if protocolName == "google-generative-ai" {
            let allowed = Set(geminiReasoningEffortLevels)
            if rows.contains(where: { !allowed.contains($0.level) || $0.value.trimmingCharacters(in: .whitespacesAndNewlines) != $0.level }) {
                return L("Gemini API 协议仅支持 minimal、low、medium、high 四档，且每档 API 参数值须与档位名相同。", "Gemini API accepts only minimal, low, medium, and high levels, each with its level name as the API value.")
            }
        }
        if rows.contains(where: { $0.level != "off" && $0.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) {
            return L("除 off 以外的档位都需要填写非空的 API 参数值。", "Every level besides off requires a non-empty API value.")
        }
        if !rows.contains(where: { $0.level != "off" }) {
            return L("至少保留一个 off 以外的推理档位，或直接关闭推理等级开关。", "Keep at least one reasoning level besides off, or turn reasoning levels off.")
        }
        return nil
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.id == rhs.id && lhs.name == rhs.name && lhs.display_name == rhs.display_name && lhs.context_window == rhs.context_window &&
        lhs.max_tokens == rhs.max_tokens && lhs.input == rhs.input && lhs.reasoningRows == rhs.reasoningRows &&
        lhs.reasoningTouched == rhs.reasoningTouched && lhs.reply_limit == rhs.reply_limit &&
        lhs.replyLimitEdit == rhs.replyLimitEdit
    }
}

struct ModelService: Decodable, Sendable, Identifiable, Equatable {
    let provider: String
    let display_name: String
    let native: Bool
    let source: String
    let protocolName: String?
    let base_url: String?
    let credential_stored: Bool
    let models: [ModelServiceModel]
    var id: String { provider }
    private enum CodingKeys: String, CodingKey {
        case provider, display_name, native, source, base_url, credential_stored, models
        case protocolName = "protocol"
    }
}

struct ModelServiceCatalog: Decodable, Sendable, Identifiable, Equatable {
    struct Model: Decodable, Sendable, Identifiable, Equatable {
        let id: String
        let name: String?
        let contextWindow: Int?
        let maxTokens: Int?
        let inputModalities: [String]?
        var reasoning: AgentModelOption.Reasoning? = nil
        var draft: ModelServiceModel {
            ModelServiceModel(id: id, display_name: name, context_window: contextWindow, max_tokens: maxTokens, input: inputModalities, reasoning: reasoning)
        }
    }
    let provider: String
    let display_name: String
    let models: [Model]
    var id: String { provider }
}

struct ModelServiceSetupError: Decodable, Sendable, Equatable {
    struct Dependency: Decodable, Sendable, Identifiable, Equatable {
        let agent_id: String
        let display_name: String
        var id: String { agent_id }
    }
    let code: String
    let message: String
    var http_status: Int? = nil
    var failed_model: String? = nil
    var dependencies: [Dependency]? = nil
}

struct ModelServiceOperation: Decodable, Sendable, Equatable {
    let id: String
    let state: String
    let message: String?
    let error: ModelServiceSetupError?
    var phase: String? = nil
    var unverified: Bool? = nil
    var running: Bool { state == "waiting" || state == "testing" }
}

struct ModelServiceSetupStatus: Decodable, Sendable, Equatable {
    let revision: String
    var supports_reply_limit: Bool? = nil
    let services: [ModelService]
    let catalog: [ModelServiceCatalog]
    let discovered_models: [DiscoveredModel]?
    let catalog_error: String?
    let operation: ModelServiceOperation?
    let error: ModelServiceSetupError?
    var guardrail: GuardrailStatus? = nil
    var usage_revision: String? = nil
    var mirror_pending: Bool? = nil
}

struct ModelServiceSetupInput: Encodable, Sendable {
    enum Action: String, Encodable, Sendable { case status, verify_save, confirm_save, cancel, remove, discover }
    var action: Action
    var operation_id: String?
    var allow_unverified: Bool?
    var revision: String?
    var provider: String?
    var source: String?
    var display_name: String?
    var protocolName: String?
    var base_url: String?
    var models: [ModelServiceModel]?
    var api_key: String?
    var usage_revision: String?
    var replacements: [ModelReplacement]?
    private enum CodingKeys: String, CodingKey {
        case usage_revision, replacements, action, operation_id, allow_unverified, revision, provider, source, display_name, base_url, models, api_key
        case protocolName = "protocol"
    }
}

/// An editor owns a revision-bound copy. Status refreshes never write into this copy.
struct ModelServiceDraft: Equatable {
    var revision: String
    var provider: String?
    var source = "custom"
    var display_name = ""
    var protocolName: String? = "openai-completions"
    var base_url = ""
    var api_key = ""
    var credential_stored = false
    var models = [ModelServiceModel(id: "", input: ["text"])]
    private(set) var savedModels: [ModelServiceModel] = []

    var usageRevision: String?
    var originals: [ModelServiceModel] = []
    var replacements: [String: String] = [:]
    var removingService = false

    mutating func bindSnapshot(_ status: ModelServiceSetupStatus) {
        revision = status.revision
        usageRevision = status.usage_revision
        originals = status.services.first { $0.provider == provider }?.models ?? []
    }

    var removedModels: [ModelServiceModel] {
        guard usageRevision != nil else { return [] }
        return originals.filter { original in
            original.name != nil && !original.usage.isEmpty && !models.contains { $0.name == original.name }
        }
    }

    func replacementOptions(_ services: [ModelService]) -> [ModelServiceModel] {
        services.flatMap { service in
            (service.provider == provider ? models : service.models).filter { $0.name != nil }
        }
    }

    var requiredNames: [String] {
        removedModels.filter { $0.usage.contains(where: \.requiresReplacement) }.compactMap(\.name)
    }

    func replacementsReady(_ services: [ModelService]) -> Bool {
        let targets = Set(replacementOptions(services).compactMap(\.name))
        return requiredNames.allSatisfy { name in replacements[name].map(targets.contains) == true }
    }

    mutating func keepOriginalAndTryCopy(_ row: UUID) {
        guard let index = models.firstIndex(where: { $0.editorID == row }),
              let original = originals.first(where: { $0.name == models[index].name }) else { return }
        models[index].name = nil
        models[index].usage = []
        models[index].editorID = UUID()
        models.insert(original, at: index)
    }

    init(revision: String) { self.revision = revision }

    init(service: ModelService, revision: String) {
        self.revision = revision; provider = service.provider; source = service.source
        display_name = service.display_name; protocolName = service.protocolName
        base_url = service.base_url ?? ""; credential_stored = service.credential_stored
        models = service.models
        savedModels = service.models
    }

    init(catalog: ModelServiceCatalog, revision: String) {
        self.revision = revision; source = catalog.provider; display_name = catalog.display_name
        protocolName = nil
        models = [catalog.models.first?.draft ?? ModelServiceModel(id: "", input: ["text"])]
    }

    /// Re-selecting an ID changes the draft, but preserves the node's explicit reasoning policy.
    func reasoningModel(for model: ModelServiceModel) -> ModelServiceModel {
        let id = model.id.trimmingCharacters(in: .whitespacesAndNewlines)
        return savedModels.first { $0.id == id && $0.reasoning != nil } ?? model
    }

    var allowsURLOverride: Bool { source != "custom" && source != "deepseek-official" }

    var hasAnthropicTrailingV1: Bool {
        guard source == "custom", protocolName == "anthropic-messages" else { return false }
        let trimmed = base_url.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return trimmed.hasSuffix("/v1") || trimmed.hasSuffix("/v1/")
    }

    var baseURLPrompt: String {
        switch protocolName {
        case "anthropic-messages": return "https://api.example.com"
        case "google-generative-ai": return "https://api.example.com/v1beta"
        default: return "https://api.example.com/v1"
        }
    }

    mutating func mergeDiscoveredModels(_ candidates: [DiscoveredModel], selectedIDs: Set<String>) {
        let candidateIDs = Set(candidates.map(\.id))
        var existingByID: [String: ModelServiceModel] = [:]
        for item in models {
            let trimmed = item.id.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { existingByID[trimmed] = item }
        }
        // Keep hand-entered models absent from the upstream listing intact.
        let preservedManual = models.filter {
            let trimmed = $0.id.trimmingCharacters(in: .whitespacesAndNewlines)
            return !trimmed.isEmpty && !candidateIDs.contains(trimmed)
        }
        var adopted: [ModelServiceModel] = []
        for candidate in candidates where selectedIDs.contains(candidate.id) {
            if let existing = existingByID[candidate.id] {
                adopted.append(existing)
            } else {
                adopted.append(ModelServiceModel(
                    id: candidate.id,
                    display_name: candidate.name,
                    context_window: candidate.context_window,
                    max_tokens: candidate.max_tokens,
                    input: (candidate.input?.isEmpty == false) ? candidate.input : ["text"]
                ))
            }
        }
        models = preservedManual + adopted
    }

    var validationError: String? {
        if display_name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return L("请填写服务名称。", "Enter a service name.")
        }
        if source == "custom" && base_url.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return L("请填写 API 地址。", "Enter an API URL.")
        }
        let ids = models.map { $0.id.trimmingCharacters(in: .whitespacesAndNewlines) }
        if ids.isEmpty || ids.contains("") || Set(ids).count != ids.count {
            return L("至少填写一个模型 ID，同一服务内不能重复。", "Add at least one model ID; IDs must be unique within a service.")
        }
        if models.contains(where: { ($0.context_window.map { $0 <= 0 } ?? false) || ($0.max_tokens.map { $0 <= 0 } ?? false) }) {
            return L("上下文窗口和最大输出须为正整数，或留空使用默认值。", "Token limits must be positive integers, or blank for defaults.")
        }
        for model in models {
            guard let edit = model.replyLimitEdit, !edit.isEmpty else { continue }
            guard let limit = Int(edit), limit > 0, limit <= 9_007_199_254_740_991 else {
                return L("回复上限须为正整数，或留空使用默认值。", "Enter a positive whole number for the reply limit or leave it blank for the default.")
            }
        }
        if source == "custom" {
            for (index, model) in models.enumerated() {
                if let err = model.reasoningValidationError(protocolName: protocolName) {
                    return "\(L("模型", "Model")) \(index + 1): \(err)"
                }
            }
        }
        return nil
    }

    var payload: ModelServiceSetupInput {
        let trimmedKey = api_key.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedURL = base_url.trimmingCharacters(in: .whitespacesAndNewlines)
        let isCustom = source == "custom"
        let mapping = requiredNames.compactMap { name in replacements[name].map { ModelReplacement(from: name, to: $0) } }
        if removingService {
            return ModelServiceSetupInput(action: .remove, revision: revision, provider: provider,
                usage_revision: usageRevision, replacements: mapping.isEmpty ? nil : mapping)
        }
        return ModelServiceSetupInput(action: .verify_save, operation_id: UUID().uuidString, revision: revision, provider: provider, source: source,
            display_name: display_name.trimmingCharacters(in: .whitespacesAndNewlines), protocolName: protocolName,
            base_url: trimmedURL.isEmpty ? nil : trimmedURL,
            models: models.map { model in
                var value = model
                value.original_name = usageRevision == nil ? nil : model.name
                value.id = model.id.trimmingCharacters(in: .whitespacesAndNewlines)
                value.display_name = model.display_name?.trimmingCharacters(in: .whitespacesAndNewlines)
                if value.display_name?.isEmpty == true { value.display_name = nil }
                if source == "deepseek-official" {
                    var request = ModelServiceModel(id: value.id, display_name: value.display_name)
                    request.original_name = value.original_name
                    request.replyLimitEdit = model.replyLimitEdit
                    return request
                }
                value.reasoning_efforts = model.serializedReasoningEfforts(custom: isCustom)
                return value
            }, api_key: trimmedKey.isEmpty ? nil : trimmedKey, usage_revision: usageRevision,
            replacements: mapping.isEmpty ? nil : mapping)
    }
}

private struct SealedModelSetup: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.onboardingSealedSetup]
    struct Submission: Encodable, Sendable {
        let key_id: String
        let node_epoch: Int
        let connection_id, challenge, operation_id: String
        let envelope: CredentialHandoffEnvelope
    }
    private struct Binding: Encodable {
        let purpose = "model"
        let node_id, owner_id, key_id: String
        let node_epoch: Int
        let connection_id, challenge, operation_id: String
        let input: ModelServiceSetupInput
    }
    let input: ModelServiceSetupInput
    let submission: Submission

    init(input: ModelServiceSetupInput, target: NodeCredentialTarget, key: String) throws {
        var publicInput = input
        publicInput.api_key = nil
        self.input = publicInput
        let id = input.operation_id ?? UUID().uuidString
        let binding = Binding(node_id: target.node_id, owner_id: target.owner_id, key_id: target.key_id,
                              node_epoch: target.node_epoch, connection_id: target.connection_id,
                              challenge: target.challenge, operation_id: id, input: publicInput)
        do {
            let envelope = try CredentialHandoffCrypto.seal(nodePublicKeyBase64: target.public_key,
                values: ["api_key": key], aad: binding, purpose: .model)
            submission = Submission(key_id: target.key_id, node_epoch: target.node_epoch,
                connection_id: target.connection_id, challenge: target.challenge, operation_id: id, envelope: envelope)
        } catch { throw NodeCredentialError(nodeID: target.node_id) }
    }
}

extension IMClient {
    func modelServices(nodeID: String, input: ModelServiceSetupInput = .init(action: .status)) async throws -> ModelServiceSetupStatus {
        let path = "/im/v1/nodes/\(nodeID.pathComponent)/setup"
        guard let key = input.api_key, !key.isEmpty else { return try await send(path, body: input) }
        let route = try await credentialRoute(nodeID: nodeID, purpose: .model)
        guard let target = route.target else { return try await send(path, body: input, credential: route) }
        let sealed = try SealedModelSetup(input: input, target: target, key: key)
        return try await send(path + "/sealed", body: sealed, credential: route)
    }
}

enum ModelServiceReviewReason: Equatable, Sendable {
    case conflict
    case unconfirmed
    case reconnected
}

/// One page follows only the operation it submitted; remote work outlives local polling.
@MainActor @Observable final class ModelServicesState {
    let client: IMClient
    let nodeID: String
    let nodeName: String
    var status: ModelServiceSetupStatus?
    var draft: ModelServiceDraft? {
        didSet {
            if draft?.source != oldValue?.source {
                cancelDiscovery()
            }
        }
    }
    var originalDraft: ModelServiceDraft?
    var comparison: ModelServiceSetupStatus?
    var error: ModelServiceSetupError?
    var readError: String?
    var notice: String?
    var busy = false
    var reading = false
    var needsReview = false
    var reviewReason: ModelServiceReviewReason?
    var stoppedWaiting = false
    var uncertainSubmission = false
    // Independent read-only discovery state so fetching models never touches write tracking or status cache.
    var discovering = false
    var discoveredModels: [DiscoveredModel]?
    var discoverError: String?
    private var discoverGeneration = 0
    private var discoverTask: Task<Void, Never>?
    private(set) var trackedID: String?
    private var trackedAction: ModelServiceSetupInput.Action?
    private var verificationDraft: ModelServiceDraft?
    private(set) var verifiedSetupID: String?
    private(set) var savingUnverified = false
    var verifying: Bool { trackedAction == .verify_save && trackedID != nil }
    var applying: Bool { trackedAction == .confirm_save }
    var canContinue: Bool { draft?.provider == nil && verifying && status?.operation?.phase == "unverified" && status?.operation?.id == trackedID && !conflict }

    init(client: IMClient, nodeID: String, nodeName: String? = nil) {
        self.client = client; self.nodeID = nodeID; self.nodeName = nodeName ?? nodeID
    }
    var dirty: Bool { draft != originalDraft }
    var pending: Bool { trackedID != nil || uncertainSubmission || status?.operation?.running == true }
    var shouldPoll: Bool { status?.operation?.running == true && !stoppedWaiting && readError == nil }
    var hasRevisionConflict: Bool {
        guard let draft else { return false }
        return error?.code == "conflict" || (status.map {
            $0.revision != draft.revision || (draft.usageRevision != nil && draft.usageRevision != $0.usage_revision)
        } ?? false)
    }
    var conflict: Bool {
        guard draft != nil else { return false }
        return needsReview || hasRevisionConflict
    }
    var effectiveReviewReason: ModelServiceReviewReason? {
        guard conflict else { return nil }
        if hasRevisionConflict { return .conflict }
        if uncertainSubmission { return .unconfirmed }
        return reviewReason ?? .conflict
    }
    var canWrite: Bool { !discovering && status != nil && readError == nil && !busy && !reading && !pending }
    var catalog: [ModelServiceCatalog] { (status?.catalog ?? []).filter { $0.provider != "openai-codex" } }
    var availableCatalog: [ModelServiceCatalog] {
        catalog.filter { item in !(status?.services.contains { $0.provider == item.provider || $0.source == item.provider } ?? false) }
    }

    func cancelDiscovery() {
        discoverGeneration &+= 1
        discoverTask?.cancel()
        discoverTask = nil
        discovering = false
        discoveredModels = nil
        discoverError = nil
    }

    func open(_ service: ModelService? = nil, removing: Bool = false) {
        guard let status, canWrite else { return }
        clearFeedback()
        var value = service.map { ModelServiceDraft(service: $0, revision: status.revision) } ?? ModelServiceDraft(revision: status.revision)
        value.bindSnapshot(status)
        originalDraft = value
        if removing { value.removingService = true; value.models = [] }
        draft = value
    }

    func closeEditor() {
        cancelVerification()
        cancelDiscovery()
        draft = nil; originalDraft = nil; comparison = nil; needsReview = false; reviewReason = nil; error = nil
    }

    func clearFeedback() {
        cancelDiscovery()
        error = nil; notice = nil; comparison = nil; needsReview = false; reviewReason = nil
    }

    func load(compare: Bool = false) async {
        guard !reading, !busy else { return }
        let requestedID = trackedID
        reading = true
        defer { reading = false }
        do {
            let result = try await client.modelServices(nodeID: nodeID)
            try Task.checkCancellation()
            guard requestedID == trackedID else { return }
            status = result; readError = nil
            if compare { comparison = result }
            if uncertainSubmission && result.operation?.running != true { uncertainSubmission = false }
            await receive(result)
        } catch is CancellationError {} catch {
            readError = settingsError(error)
            if draft != nil {
                needsReview = true
                if reviewReason == nil { reviewReason = .reconnected }
            }
        }
    }

    func discover() async {
        guard let draft, draft.source == "custom", !discovering, !busy, !pending else { return }
        let trimmedURL = draft.base_url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedURL.isEmpty,
              let parsed = URL(string: trimmedURL),
              let scheme = parsed.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else {
            discoverError = L("请先填写有效的 HTTP 或 HTTPS API 地址。", "Enter a valid HTTP or HTTPS API URL first.")
            return
        }
        discoverGeneration &+= 1
        let requestGeneration = discoverGeneration
        discovering = true
        discoverError = nil
        let trimmedKey = draft.api_key.trimmingCharacters(in: .whitespacesAndNewlines)
        let task = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.discoverGeneration == requestGeneration {
                    self.discovering = false
                    self.discoverTask = nil
                }
            }
            do {
                let result = try await self.client.modelServices(
                    nodeID: self.nodeID,
                    input: ModelServiceSetupInput(
                        action: .discover,
                        provider: draft.provider,
                        protocolName: draft.protocolName ?? "openai-completions",
                        base_url: trimmedURL,
                        api_key: trimmedKey.isEmpty ? nil : trimmedKey
                    )
                )
                try Task.checkCancellation()
                guard self.discoverGeneration == requestGeneration, self.draft?.source == "custom" else { return }
                if let issue = result.error {
                    self.discoverError = formatModelServiceError(issue, computer: self.nodeName)
                    return
                }
                let models = result.discovered_models ?? []
                if models.isEmpty {
                    self.discoverError = L("该服务没有返回可用模型，请手动添加模型 ID。", "This service returned no models. Add model IDs manually.")
                    return
                }
                self.discoveredModels = models
            } catch is CancellationError {} catch {
                guard self.discoverGeneration == requestGeneration, self.draft?.source == "custom" else { return }
                self.discoverError = (error as? NodeCredentialError)?.errorDescription ?? L("无法获取可用模型，请检查连接后重试或手动添加模型 ID。", "Could not fetch available models. Check your connection or add model IDs manually.")
            }
        }
        discoverTask = task
        await task.value
    }

    func save() async {
        guard let draft, canWrite, !conflict else { return }
        guard draft.replacementsReady(status?.services ?? []) else { return }
        if draft.removingService { await submit(draft.payload); return }
        if let message = draft.validationError { error = .init(code: "invalid", message: message); return }
        let input = draft.payload
        trackedID = input.operation_id; trackedAction = input.action; verificationDraft = draft
        savingUnverified = false; verifiedSetupID = nil
        await submit(input)
    }

    func confirmSave(allow: Bool) async {
        guard !allow || canContinue, verifying, let id = trackedID, status?.operation?.id == id, status?.operation?.running == true,
              status?.operation?.phase == (allow ? "unverified" : "verified"),
              draft != nil, draft == verificationDraft, !conflict else { return }
        trackedAction = .confirm_save; verificationDraft = nil; savingUnverified = allow
        await submit(.init(action: .confirm_save, operation_id: id, allow_unverified: allow ? true : nil))
    }

    func cancelVerification() {
        guard verifying, let id = trackedID else { return }
        trackedID = nil; trackedAction = nil; verificationDraft = nil
        busy = false; stoppedWaiting = false
        notice = L("已取消验证，未保存修改。","Verification cancelled. Changes were not saved.")
        Task {
            let _ = try? await client.modelServices(nodeID: nodeID, input: .init(action: .cancel, operation_id: id))
            if trackedID == nil && status?.operation?.id == id { await load() }
        }
    }

    private func submit(_ input: ModelServiceSetupInput) async {
        busy = true; error = nil; notice = nil; comparison = nil; discoverError = nil
        defer { if trackedID == nil || trackedID == input.operation_id || input.action == .remove { busy = false } }
        do {
            let result = try await client.modelServices(nodeID: nodeID, input: input)
            guard input.operation_id == trackedID else { return }
            status = result; readError = nil
            if let issue = result.error {
                trackedID = nil; trackedAction = nil; verificationDraft = nil
                error = issue
                if issue.code == "conflict" { needsReview = true; reviewReason = .conflict }
                return
            }
            guard let operation = result.operation, input.operation_id == nil || operation.id == input.operation_id else {
                trackedID = nil; trackedAction = nil; verificationDraft = nil
                uncertainSubmission = true; needsReview = true; reviewReason = .unconfirmed
                notice = L("节点尚未确认结果。请重读状态，草稿已保留。", "The node has not confirmed the result. Reload status; your draft is preserved.")
                return
            }
            trackedID = operation.id; trackedAction = input.action; stoppedWaiting = false
            await receive(result)
        } catch {
            guard input.operation_id == trackedID else { return }
            trackedID = nil; trackedAction = nil; verificationDraft = nil
            if let failure = error as? NodeCredentialError {
                self.error = .init(code: "credential_unavailable", message: failure.localizedDescription)
                return
            }
            uncertainSubmission = true; needsReview = true; reviewReason = .unconfirmed
            readError = settingsError(error)
        }
    }

    private func receive(_ result: ModelServiceSetupStatus) async {
        guard let trackedID, let operation = result.operation else { return }
        if operation.id != trackedID {
            // The node keeps only the latest operation, so the old result cannot be fetched again.
            self.trackedID = nil; trackedAction = nil; verificationDraft = nil; stoppedWaiting = false
            needsReview = true; reviewReason = .conflict; comparison = nil
            notice = L("节点已开始后续操作，无法再确认本次结果。草稿已保留，请读取最新配置并核对后继续。", "The node has moved on to another operation, so this result can no longer be confirmed. Your draft is preserved; read and review the latest configuration before continuing.")
            return
        }
        if operation.running {
            if verifying && operation.phase == "verified" { await confirmSave(allow: false) }
            return
        }
        switch operation.state {
        case "succeeded":
            if applying && operation.unverified != true { verifiedSetupID = operation.id }
            // Metadata-only changes can succeed without entering the confirmation phase.
            self.trackedID = nil
            closeEditor(); error = nil
            notice = operation.unverified == true ? L("已保存，尚未验证能否回复。","Saved without verifying replies.") : trackedAction == .remove ? L("服务已移除。", "Service removed.") : L("模型服务已保存。可在助手配置中选择模型。", "Model service saved. Choose a model in assistant settings.")
            if result.mirror_pending == true {
                notice = L("已保存，请刷新助手设置查看同步结果。", "Saved. Refresh assistant settings to check sync status.")
            }
        case "failed":
            error = operation.error ?? .init(code: "connection_failed", message: L("连接验证失败，请检查地址、模型和密钥后重试。", "Connection verification failed. Check the URL, models and key, then retry."))
        case "cancelled":
            notice = L("节点已取消操作。草稿已保留，未保存修改。", "The node cancelled the operation. Your draft is preserved; changes were not saved.")
        default: return
        }
        self.trackedID = nil; trackedAction = nil; verificationDraft = nil; stoppedWaiting = false
    }

    func stopWaiting() {
        stoppedWaiting = true
        notice = L("已停止本页等待。节点上的验证可能仍在进行；重读终态前不能再次保存。", "This page stopped waiting. Verification may continue on the node; reload its final state before saving again.")
    }

    func keepDraft() {
        guard let comparison, comparison.operation?.running != true, var draft,
              draft.provider == nil || comparison.services.contains(where: { $0.provider == draft.provider }) else { return }
        draft.bindSnapshot(comparison)
        if let provider = draft.provider, let latest = comparison.services.first(where: { $0.provider == provider }) {
            originalDraft = ModelServiceDraft(service: latest, revision: comparison.revision)
            originalDraft?.bindSnapshot(comparison)
        }
        self.draft = draft; clearFeedback()
        notice = L("已核对最新版本，草稿保留。可以重新保存。", "Latest version reviewed; your draft is preserved. You can save again.")
    }

    func replaceDraft() {
        guard let comparison, let provider = draft?.provider,
              let latest = comparison.services.first(where: { $0.provider == provider }) else { return }
        var value = ModelServiceDraft(service: latest, revision: comparison.revision)
        value.bindSnapshot(comparison)
        draft = value; originalDraft = value; clearFeedback()
    }
}

func formatModelServiceError(_ error: ModelServiceSetupError, computer: String = L("运行助手的电脑", "the host computer")) -> String {
    let message = modelServiceErrorMessage(error, computer: computer)
    guard let model = error.failed_model else { return message }
    return L("模型「\(model)」：\(message)", "Model \"\(model)\": \(message)")
}

private func modelServiceErrorMessage(_ error: ModelServiceSetupError, computer: String) -> String {
    let statusTag = error.http_status.map { " (HTTP \($0))" } ?? ""
    switch error.code {
    case "anthropic_base_url_v1":
        return L("Anthropic Messages 协议会自动拼接 /v1/messages\(statusTag)，当前 API 地址末尾包含 /v1。请去掉末尾 /v1 后重试，草稿与原配置保留。", "Anthropic Messages appends /v1/messages automatically\(statusTag). Remove the trailing /v1 from the API URL and retry.")
    case "access_denied":
        return L("服务拒绝了请求\(statusTag)。请检查模型权限和服务访问策略。草稿已保留，原配置未更改。", "The service denied access\(statusTag). Check model permissions and service access policies. Your draft and settings are preserved.")
    case "auth_failed":
        return L("API 密钥鉴权失败\(statusTag)。请检查 API Key 或权限后重试，草稿与原配置保留。", "Authentication failed\(statusTag). Check the API key and permissions, then retry.")
    case "endpoint_not_found":
        return L("接口地址路径不可用\(statusTag)。请检查 API 地址和协议是否匹配后重试，草稿与原配置保留。", "The API endpoint path was not found\(statusTag). Check the API URL and protocol, then retry.")
    case "model_not_found":
        return L("上游服务不支持模型或无权访问\(statusTag)。请检查模型 ID 后重试，草稿与原配置保留。", "Model was not found or is not accessible\(statusTag). Check the model ID and retry.")
    case "quota_or_rate_limited":
        return L("上游服务触发限流或额度不足\(statusTag)。请检查额度或稍后重试，草稿与原配置保留。", "The service rate-limited or rejected the request due to quota\(statusTag). Check quota or retry shortly.")
    case "invalid_request":
        return L("上游服务拒绝了测试请求\(statusTag)。请检查协议、模型 ID 与推理等级配置后重试，草稿与原配置保留。", "The upstream service rejected the request\(statusTag). Check the protocol, model ID, and reasoning levels, then retry.")
    case "upstream_server_error":
        return L("上游模型服务暂时异常\(statusTag)。请稍后重试，草稿与原配置保留。", "The upstream model service returned a server error\(statusTag). Retry shortly.")
    case "network_unreachable":
        return L("「\(computer)」无法连接模型服务。请检查 API 地址，或在这台电脑的 Crewden 桌面端打开「模型服务 → 配置网络代理」后重试。草稿和原配置已保留。", "Cannot reach the model service from \(computer). Check the API URL or open Model services → Configure network proxy in Crewden Desktop on that computer, then retry. Your draft and settings are preserved.")
    case "empty_response":
        return L("模型未返回有效文本回复。请确认该模型支持文本对话后重试，草稿与原配置保留。", "Model returned no text response. Check that it supports text replies and retry.")
    case "discovery_unsupported":
        return L("当前协议或接口不支持自动获取模型列表，请手动填写模型 ID。", "Automatic model listing is not supported for this protocol. Enter model IDs manually.")
    case "verifier_unavailable":
        return L("模型验证器未能启动或已退出。请重试或检查此节点的运行环境。", "The local model verifier stopped or could not start. Retry or check the runtime on this node.")
    case "verifier_prepare_timeout":
        return L("准备模型服务超时。请检查此节点的运行环境后重试。", "This node timed out preparing the model service. Check the local runtime and retry.")
    case "verification_timeout":
        return L("模型验证超时\(statusTag)。请确认此节点可以访问模型服务后重试。", "Model verification timed out\(statusTag). Check that the service is reachable from this node and retry.")
    case "connection_failed":
        return L("连接验证失败\(statusTag)。请检查 API 地址、模型和密钥后重试；草稿与原配置保留。", "Connection verification failed\(statusTag). Check the API URL, models and key; your draft and existing configuration are preserved.")
    case "reasoning_effort_in_use":
        return L("此推理强度仍在使用。请先在助手设置中选择其他推理强度，再移除该档位。", "This reasoning effort is still in use. Select another effort in assistant settings before removing this level.")
    case "in_use":
        return L("此服务或模型仍被助手或安全审核模型指定使用，请先更换对应模型。", "This service or model is used by assistants or the safety review model. Switch those models first.")
    case "busy":
        return L("此节点正在处理另一项模型修改，请等待完成后重读状态。", "The node is processing another model change. Wait for it to finish and reload status.")
    case "conflict":
        return L("模型配置已更新，请读取最新配置并与草稿核对后再保存。", "Model configuration changed. Read the latest version and compare it with your draft before saving.")
    case "invalid":
        return localizeInvalidModelServiceMessage(error.message)
    default:
        return error.message
    }
}

private func localizeInvalidModelServiceMessage(_ message: String) -> String {
    switch message {
    case "Enter a valid API base URL":
        return L("请输入有效的 API 地址。", message)
    case "Use an HTTP or HTTPS base URL without embedded credentials":
        return L("请使用不含内嵌凭据的 HTTP 或 HTTPS 地址。", message)
    case "Enter an API base URL":
        return L("请输入 API 地址。", message)
    case "Choose an API protocol":
        return L("请选择 API 协议。", message)
    case "Enter an API key for Gemini API":
        return L("Gemini API 协议必须填写 API Key。", message)
    case "Enter an API key for this service":
        return L("请为此服务填写 API Key。", message)
    case "Enter an API key for the new address. The previous key cannot be sent to a different origin.":
        return L("服务地址已更换，请输入新地址的 API Key。", message)
    case "Add at least one model":
        return L("请至少添加一个模型。", message)
    case "Model IDs must be nonempty and unique within this service":
        return L("模型 ID 不能为空，且同一服务内不能重复。", message)
    case "Token limits must be positive whole numbers":
        return L("上下文窗口和最大输出 token 必须为正整数。", message)
    case "Choose text or image model input":
        return L("模型输入能力仅支持文本或图片。", message)
    case "This service is already configured. Edit its connection or add a custom service.":
        return L("此服务商已配置，请编辑现有连接或添加自定义服务。", message)
    case "Choose an installed API service":
        return L("请选择可用的内置 API 服务商。", message)
    case "Choose an available ChatGPT model":
        return L("请选择可用的 ChatGPT 模型。", message)
    case "Choose an unconfigured subscription service":
        return L("请选择尚未配置的订阅服务。", message)
    case "Subscription services use the login flow":
        return L("订阅服务请使用登录授权流程。", message)
    case "This service uses subscription authorization":
        return L("此服务使用订阅授权，不能直接替换为 API Key。", message)
    case "This model service no longer exists":
        return L("该模型服务已不存在，请刷新后重试。", message)
    case "Choose a model service to remove":
        return L("请选择要移除的模型服务。", message)
    case "Unsupported model setup action":
        return L("不支持的模型配置操作，请刷新后重试。", message)
    case "Gemini API supports only minimal, low, medium, and high reasoning levels with fixed level values":
        return L("Gemini API 仅支持 minimal、low、medium、high 四个固定推理档位。", message)
    case "Add at least one reasoning level besides off, or turn reasoning levels off":
        return L("请至少保留一个除 off 以外的推理档位，或关闭推理等级配置。", message)
    default:
        let unsupportedPrefix = "Unsupported reasoning level: "
        if message.hasPrefix(unsupportedPrefix) {
            let level = String(message.dropFirst(unsupportedPrefix.count))
            return L("不支持的推理档位：\(level)。", message)
        }
        let emptyPrefix = "Reasoning level \""
        let emptySuffix = "\" requires a non-empty API value"
        if message.hasPrefix(emptyPrefix), message.hasSuffix(emptySuffix) {
            let start = message.index(message.startIndex, offsetBy: emptyPrefix.count)
            let end = message.index(message.endIndex, offsetBy: -emptySuffix.count)
            let level = String(message[start..<end])
            return L("推理档位「\(level)」需要填写非空的 API 参数值。", message)
        }
        return message
    }
}
