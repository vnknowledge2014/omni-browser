#ifndef OMNI_MOBILE_CORE_H_
#define OMNI_MOBILE_CORE_H_

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

const char* omni_mobile_version(void);
void omni_mobile_free_string(char* ptr);

// E2EE Cloud Sync (100% byte-compatible with Desktop github_e2ee_sync.js)
char* omni_mobile_e2ee_encrypt_shard(const char* request_json);
char* omni_mobile_e2ee_decrypt_shard(const char* request_json);
char* omni_mobile_e2ee_sign_manifest(const char* request_json);
char* omni_mobile_e2ee_verify_manifest(const char* request_json);
char* omni_mobile_e2ee_merge_workspace(const char* request_json);

// AdGuard & Anti-Tracking + Apple WKContentRuleList Compiler
char* omni_mobile_adblock_compile_wk_rules(const char* request_json);
char* omni_mobile_adblock_cosmetic_css(const char* request_json);
char* omni_mobile_adblock_should_block(const char* request_json);
char* omni_mobile_strip_tracking(const char* raw_url);

// Omni AI <gap:untrusted> Prompt Spotlighting
char* omni_mobile_ai_build_prompt(const char* request_json);

// GraphProtocol v2.2.0 Offline LAN PQC Pairing & Client
void* omni_mobile_gap_create(const char* state_dir, char** out_err);
void omni_mobile_gap_destroy(void* handle);
char* omni_mobile_gap_identity(void* handle);
char* omni_mobile_gap_list_peers(void* handle);
char* omni_mobile_gap_accept_qr(void* handle, const char* request_json);
char* omni_mobile_gap_sas_pair(void* handle, const char* request_json);
char* omni_mobile_gap_revoke_peer(void* handle, const char* peer_id);
char* omni_mobile_gap_lan_query(void* handle, const char* request_json);

#ifdef __cplusplus
}  // extern "C"
#endif

#endif  // OMNI_MOBILE_CORE_H_
