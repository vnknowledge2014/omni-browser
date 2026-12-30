import Foundation
import WebKit

@MainActor
final class AdblockEngine: ObservableObject {
    static let ruleListIdentifier = "omni-adguard-rules-v1"

    @Published private(set) var compiledRuleList: WKContentRuleList?
    @Published private(set) var ruleCount: Int = 0
    @Published private(set) var lastCompileError: String?

    func recompile(userRules: String, enabled: Bool) async {
        guard enabled else {
            compiledRuleList = nil
            ruleCount = 0
            lastCompileError = nil
            return
        }
        let compiled = await Task.detached(priority: .userInitiated) {
            RustCoreBridge.shared.compileWkRules(userRules: userRules, enabledBuiltin: true)
        }.value
        ruleCount = compiled.ruleCount
        do {
            let list = try await WKContentRuleListStore.default().compileContentRuleList(
                forIdentifier: Self.ruleListIdentifier,
                encodedContentRuleList: compiled.rulesJson
            )
            compiledRuleList = list
            lastCompileError = nil
        } catch {
            lastCompileError = error.localizedDescription
        }
    }

    func cosmeticUserScript(userRules: String, host: String) -> WKUserScript? {
        let css = RustCoreBridge.shared.cosmeticCss(userRules: userRules, host: host)
        guard !css.isEmpty else { return nil }
        let escaped = css
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "`", with: "\\`")
        let js = """
        (function() {
          const id = 'omni-adguard-cosmetic';
          let el = document.getElementById(id);
          if (!el) {
            el = document.createElement('style');
            el.id = id;
            (document.head || document.documentElement).appendChild(el);
          }
          el.textContent = `\(escaped)`;
        })();
        """
        return WKUserScript(source: js, injectionTime: .atDocumentEnd, forMainFrameOnly: false)
    }
}
