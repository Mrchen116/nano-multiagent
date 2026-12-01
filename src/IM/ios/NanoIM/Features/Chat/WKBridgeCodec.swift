import Foundation

/// Generated operation schemas inspect the JSON already accepted by WKScriptMessageHandlerWithReply.
indirect enum WKBridgeSchema {
    case json, text, number, integer, boolean, null
    case same(JSONValue), texts([String]), either([Self]), list(Self), tuple([Self]), dictionary(Self)
    case fields(required: [String:Self], optional: [String:Self])
    func accepts(_ value: JSONValue) -> Bool {
        switch self {
        case .json: return true
        case .text: return value.stringValue != nil
        case .number: return value.doubleValue?.isFinite == true
        case .integer: return value.doubleValue.map { $0.isFinite && $0 == $0.rounded() && abs($0) <= 9_007_199_254_740_991 } == true
        case .boolean: return value.boolValue != nil
        case .null: return value == .null
        case .same(let expected): return expected == value
        case .texts(let allowed): return value.stringValue.map(allowed.contains) == true
        case .either(let choices): return choices.contains { $0.accepts(value) }
        case .list(let item): return value.arrayValue?.allSatisfy(item.accepts) == true
        case .tuple(let items):
            guard let values = value.arrayValue, values.count == items.count else { return false }
            return zip(items, values).allSatisfy { $0.0.accepts($0.1) }
        case .dictionary(let item): return value.objectValue?.values.allSatisfy(item.accepts) == true
        case .fields(let needed, let optional):
            guard let object = value.objectValue else { return false }
            return needed.allSatisfy { key, schema in object[key].map(schema.accepts) == true }
                && optional.allSatisfy { key, schema in object[key].map(schema.accepts) != false }
        }
    }
}
