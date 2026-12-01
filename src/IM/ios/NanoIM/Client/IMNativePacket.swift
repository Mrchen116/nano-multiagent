import Foundation
import CoreFoundation

struct IMNativePacket: Decodable, Sendable {
    let body: Shape?
    let reply: Shape?
    let emptySuccess: Bool?

    func acceptsReply(_ value: Any?, status: Int) -> Bool {
        if emptySuccess == true && status == 204 { return value == nil }
        return reply?.accepts(value) == true
    }

    enum Shape: Decodable, Sendable {
        case empty
        case objects([ObjectFields])

        init(from decoder: Decoder) throws {
            let container = try decoder.singleValueContainer()
            if (try? container.decode(String.self)) == "empty" { self = .empty }
            else { self = .objects(try container.decode([ObjectFields].self)) }
        }
        func accepts(_ value: Any?) -> Bool {
            switch self {
            case .empty: return value == nil
            case .objects(let variants):
                guard let object = value as? [String: Any] else { return false }
                return variants.contains { $0.accepts(object) }
            }
        }
    }

    struct ObjectFields: Decodable, Sendable {
        let required: [String]
        let fields: [String: [String]]
        let strict: Bool?

        func accepts(_ object: [String: Any]) -> Bool {
            guard required.allSatisfy({ object[$0] != nil }) else { return false }
            return object.allSatisfy { key, value in
                guard let allowed = fields[key] else { return strict != true }
                if allowed.contains("any") { return true }
                if let number = value as? NSNumber {
                    if CFGetTypeID(number) == CFBooleanGetTypeID() {
                        return allowed.contains("boolean") || allowed.contains("boolean=" + (number.boolValue ? "true" : "false"))
                    }
                    return allowed.contains("number") || allowed.contains("number=" + number.stringValue)
                        || (allowed.contains("integer") && number.doubleValue.rounded() == number.doubleValue)
                }
                if let text = value as? String { return allowed.contains("string") || allowed.contains("string=" + text) }
                if value is NSNull { return allowed.contains("null") }
                if value is [Any] { return allowed.contains("array") }
                return allowed.contains("object") && value is [String: Any]
            }
        }
    }
}
