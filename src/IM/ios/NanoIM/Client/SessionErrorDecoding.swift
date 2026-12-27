import Foundation

/// Pure HTTP error-envelope decoder shared by `Session.perform(_:transport:)`.
enum SessionErrorDecoder {
    private struct CapabilityErrorEnvelope: Decodable {
        struct Detail: Decodable { var blocks: [CapabilityBlock]? }
        var detail: Detail
    }

    private struct CredentialErrorEnvelope: Decodable {
        struct Detail: Decodable { var credential_request: ChatCredentialRequest? }
        var detail: Detail?
        var credential_request: ChatCredentialRequest?
    }

    static func decode(data: Data, response: HTTPURLResponse, path: String) -> APIError {
        let retryAfter = Double(response.value(forHTTPHeaderField: "Retry-After") ?? "") ?? 0
        guard IMNativeValidator.shared.acceptsError(data, path: path) else {
            return APIError(
                status: response.statusCode,
                detail: HTTPURLResponse.localizedString(forStatusCode: response.statusCode),
                retryAfter: retryAfter
            )
        }
        let payload = try? JSONDecoder().decode(JSONValue.self, from: data)
        let detail = payload?["detail"].stringValue
            ?? payload?["detail"]["message"].stringValue
            ?? payload?["error"]["message"].stringValue
            ?? HTTPURLResponse.localizedString(forStatusCode: response.statusCode)
        let credEnvelope = try? JSONDecoder().decode(CredentialErrorEnvelope.self, from: data)
        let detailObj = payload?["detail"]
        let changedKeys: [String] = detailObj?["changed_keys"].arrayValue?.compactMap(\.stringValue) ?? []
        return APIError(
            status: response.statusCode,
            detail: detail,
            retryAfter: retryAfter,
            code: payload?["code"].stringValue ?? detailObj?["code"].stringValue,
            blocks: (try? JSONDecoder().decode(CapabilityErrorEnvelope.self, from: data))?.detail.blocks ?? [],
            credentialRequest: credEnvelope?.detail?.credential_request ?? credEnvelope?.credential_request,
            operationId: detailObj?["operation_id"].stringValue,
            changedKeys: changedKeys,
            reason: detailObj?["reason"].stringValue,
            startedAt: detailObj?["started_at"].stringValue
        )
    }
}
