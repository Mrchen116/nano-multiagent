import Foundation

/// Local ID suggestions are derived only from the name, until the first manual edit.
struct NativeAgentID {
    private var manual: String?

    mutating func edit(_ value: String) {
        manual = value.lowercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }
    }

    func suggest(for name: String) -> String {
        if let manual { return manual }
        // Transform whole Han runs to preserve contextual pronunciation.
        let transliterated = name.replacing(#/\p{Han}+/#) { match in
            let run = String(match.output)
            return (run.applyingTransform(.mandarinToLatin, reverse: false) ?? run)
                .replacingOccurrences(of: " ", with: "")
        }
        let slug = transliterated.folding(options: [.diacriticInsensitive, .widthInsensitive], locale: nil)
            .lowercased().split { !$0.isASCII || (!$0.isLetter && !$0.isNumber) }.joined(separator: "-")
        return String(slug.prefix(64)).trimmingCharacters(in: CharacterSet(charactersIn: "-"))
    }

    static func workspace(_ template: String?, id: String) -> String? {
        guard let template, !template.isEmpty, !id.isEmpty else { return nil }
        return template.replacingOccurrences(of: "{agent_id}", with: id)
    }
}
