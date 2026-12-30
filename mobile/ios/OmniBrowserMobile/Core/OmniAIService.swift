import Foundation

struct OmniAIMessage: Identifiable, Equatable {
    let id = UUID()
    let role: String // "user" | "assistant" | "system"
    let content: String
    let routeLabel: String?
}

enum OmniAIService {
    static func ask(
        mode: String,
        title: String,
        url: String,
        pageText: String,
        question: String,
        config: MobileAIConfig,
        apiKey: String
    ) async -> Result<(text: String, routeLabel: String), Error> {
        let prompts = RustCoreBridge.shared.buildAiPrompt(
            mode: mode,
            title: title,
            url: url,
            text: pageText,
            question: question
        )

        switch config.provider {
        case .lanDesktop:
            let peerId = config.pairedPeerId.trimmingCharacters(in: .whitespacesAndNewlines)
            if peerId.isEmpty {
                return .failure(NSError(
                    domain: "OmniAI",
                    code: 1,
                    userInfo: [NSLocalizedDescriptionKey: "Chưa ghép nối Desktop LAN PQC. Mở màn hình QR Pairing (GAP v2.2.0) hoặc chọn Ollama/BYOK trong Cài đặt."]
                ))
            }
            let combinedPrompt = "\(prompts.systemPrompt)\n\n\(prompts.userPrompt)"
            let gql = """
            mutation($prompt: String!, $url: String, $title: String) {
              ai_ask(prompt: $prompt, url: $url, title: $title) {
                text
                model
              }
            }
            """
            let res = await RustCoreBridge.shared.gapLanQuery(
                peerId: peerId,
                query: gql,
                path: "/graphql",
                variables: [
                    "prompt": combinedPrompt,
                    "url": url,
                    "title": title,
                ]
            )
            if (res["ok"] as? Bool) == true,
               let body = res["body"] as? [String: Any],
               let data = body["data"] as? [String: Any],
               let ai = data["ai_ask"] as? [String: Any],
               let text = ai["text"] as? String {
                let model = ai["model"] as? String ?? "desktop-pqc"
                return .success((text, "GAP v2.2.0 LAN PQC · \(model)"))
            }
            let errText = (res["error"] as? String) ?? "Desktop LAN PQC không phản hồi"
            return .failure(NSError(domain: "OmniAI", code: 2, userInfo: [NSLocalizedDescriptionKey: errText]))

        case .ollamaLan:
            return await callOllama(endpoint: config.endpoint, model: config.model, system: prompts.systemPrompt, user: prompts.userPrompt)

        case .openai:
            return await callOpenAICompat(endpoint: config.endpoint, model: config.model, apiKey: apiKey, system: prompts.systemPrompt, user: prompts.userPrompt)

        case .anthropic:
            return await callAnthropic(model: config.model, apiKey: apiKey, system: prompts.systemPrompt, user: prompts.userPrompt)

        case .gemini:
            return await callGemini(model: config.model, apiKey: apiKey, system: prompts.systemPrompt, user: prompts.userPrompt)
        }
    }

    private static func callOllama(endpoint: String, model: String, system: String, user: String) async -> Result<(text: String, routeLabel: String), Error> {
        let base = endpoint.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(base)/api/chat") else {
            return .failure(NSError(domain: "OmniAI", code: 10, userInfo: [NSLocalizedDescriptionKey: "Ollama endpoint không hợp lệ"]))
        }
        var req = URLRequest(url: url, timeoutInterval: 60)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let body: [String: Any] = [
            "model": model.isEmpty ? "gemma3:4b" : model,
            "stream": false,
            "messages": [
                ["role": "system", "content": system],
                ["role": "user", "content": user],
            ],
        ]
        do {
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
            let (data, resp) = try await URLSession.shared.data(for: req)
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            guard (200...299).contains(code) else {
                return .failure(NSError(domain: "OmniAI", code: code, userInfo: [NSLocalizedDescriptionKey: "Ollama HTTP \(code)"]))
            }
            let json = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            let msg = (json?["message"] as? [String: Any])?["content"] as? String ?? ""
            guard !msg.isEmpty else {
                return .failure(NSError(domain: "OmniAI", code: 11, userInfo: [NSLocalizedDescriptionKey: "Ollama trả về rỗng"]))
            }
            return .success((msg, "Ollama LAN · \(model)"))
        } catch {
            return .failure(error)
        }
    }

    private static func callOpenAICompat(endpoint: String, model: String, apiKey: String, system: String, user: String) async -> Result<(text: String, routeLabel: String), Error> {
        let trimmed = endpoint.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let base = trimmed.isEmpty ? "https://api.openai.com/v1" : trimmed
        let full = base.hasSuffix("/chat/completions") ? base : "\(base)/chat/completions"
        guard let url = URL(string: full), isAllowedEndpoint(url) else {
            return .failure(NSError(domain: "OmniAI", code: 20, userInfo: [NSLocalizedDescriptionKey: "Endpoint BYOK yêu cầu HTTPS (trừ LAN/localhost)"]))
        }
        var req = URLRequest(url: url, timeoutInterval: 60)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if !apiKey.isEmpty {
            req.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
        }
        let m = model.isEmpty ? "gpt-4o-mini" : model
        let body: [String: Any] = [
            "model": m,
            "messages": [
                ["role": "system", "content": system],
                ["role": "user", "content": user],
            ],
        ]
        do {
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
            let (data, resp) = try await URLSession.shared.data(for: req)
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            guard (200...299).contains(code) else {
                return .failure(NSError(domain: "OmniAI", code: code, userInfo: [NSLocalizedDescriptionKey: "OpenAI-compat HTTP \(code)"]))
            }
            let json = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            let choices = json?["choices"] as? [[String: Any]]
            let content = (choices?.first?["message"] as? [String: Any])?["content"] as? String ?? ""
            guard !content.isEmpty else {
                return .failure(NSError(domain: "OmniAI", code: 21, userInfo: [NSLocalizedDescriptionKey: "Phản hồi rỗng"]))
            }
            return .success((content, "BYOK · \(m)"))
        } catch {
            return .failure(error)
        }
    }

    private static func callAnthropic(model: String, apiKey: String, system: String, user: String) async -> Result<(text: String, routeLabel: String), Error> {
        guard !apiKey.isEmpty else {
            return .failure(NSError(domain: "OmniAI", code: 30, userInfo: [NSLocalizedDescriptionKey: "Thiếu Anthropic API Key trong Keychain"]))
        }
        guard let url = URL(string: "https://api.anthropic.com/v1/messages") else {
            return .failure(NSError(domain: "OmniAI", code: 31, userInfo: [NSLocalizedDescriptionKey: "URL lỗi"]))
        }
        let m = model.isEmpty ? "claude-3-5-sonnet-latest" : model
        var req = URLRequest(url: url, timeoutInterval: 60)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(apiKey, forHTTPHeaderField: "x-api-key")
        req.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
        let body: [String: Any] = [
            "model": m,
            "max_tokens": 1024,
            "system": system,
            "messages": [["role": "user", "content": user]],
        ]
        do {
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
            let (data, resp) = try await URLSession.shared.data(for: req)
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            guard (200...299).contains(code) else {
                return .failure(NSError(domain: "OmniAI", code: code, userInfo: [NSLocalizedDescriptionKey: "Anthropic HTTP \(code)"]))
            }
            let json = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            let blocks = json?["content"] as? [[String: Any]] ?? []
            let text = blocks.compactMap { $0["text"] as? String }.joined(separator: "\n")
            guard !text.isEmpty else {
                return .failure(NSError(domain: "OmniAI", code: 32, userInfo: [NSLocalizedDescriptionKey: "Anthropic trả về rỗng"]))
            }
            return .success((text, "Claude · \(m)"))
        } catch {
            return .failure(error)
        }
    }

    private static func callGemini(model: String, apiKey: String, system: String, user: String) async -> Result<(text: String, routeLabel: String), Error> {
        guard !apiKey.isEmpty else {
            return .failure(NSError(domain: "OmniAI", code: 40, userInfo: [NSLocalizedDescriptionKey: "Thiếu Gemini API Key trong Keychain"]))
        }
        let m = model.isEmpty ? "gemini-2.5-flash" : model
        guard let escaped = m.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed),
              let url = URL(string: "https://generativelanguage.googleapis.com/v1beta/models/\(escaped):generateContent?key=\(apiKey)") else {
            return .failure(NSError(domain: "OmniAI", code: 41, userInfo: [NSLocalizedDescriptionKey: "URL Gemini không hợp lệ"]))
        }
        var req = URLRequest(url: url, timeoutInterval: 60)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let body: [String: Any] = [
            "systemInstruction": ["parts": [["text": system]]],
            "contents": [["parts": [["text": user]]]],
        ]
        do {
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
            let (data, resp) = try await URLSession.shared.data(for: req)
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            guard (200...299).contains(code) else {
                return .failure(NSError(domain: "OmniAI", code: code, userInfo: [NSLocalizedDescriptionKey: "Gemini HTTP \(code)"]))
            }
            let json = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            let candidates = json?["candidates"] as? [[String: Any]]
            let parts = (candidates?.first?["content"] as? [String: Any])?["parts"] as? [[String: Any]]
            let text = parts?.compactMap { $0["text"] as? String }.joined(separator: "\n") ?? ""
            guard !text.isEmpty else {
                return .failure(NSError(domain: "OmniAI", code: 42, userInfo: [NSLocalizedDescriptionKey: "Gemini trả về rỗng"]))
            }
            return .success((text, "Gemini · \(m)"))
        } catch {
            return .failure(error)
        }
    }

    private static func isAllowedEndpoint(_ url: URL) -> Bool {
        if url.scheme?.lowercased() == "https" { return true }
        let host = url.host?.lowercased() ?? ""
        return host == "localhost" || host == "127.0.0.1" || host.hasPrefix("192.168.") || host.hasPrefix("10.") || host.hasSuffix(".local")
    }
}
