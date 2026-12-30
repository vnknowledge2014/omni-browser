#ifndef OMNI_GAP_RUNTIME_H_
#define OMNI_GAP_RUNTIME_H_

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Callback invoked on a background worker thread when the embedded Rust GAP
// connector executes a `browser_*` operation. The host MUST complete the call
// asynchronously by invoking `omni_gap_host_reply(handle, req_id, ok, json)`
// and must NOT block the calling thread waiting on UI work.
typedef void (*OmniGapHostCallFn)(void* user_data,
                                  uint64_t req_id,
                                  const char* op_name,
                                  const char* args_json);

const char* omni_gap_version(void);
char* omni_gap_validate_endpoint_uri(const char* raw_uri);

void* omni_gap_create(const char* config_json,
                      OmniGapHostCallFn host_cb,
                      void* user_data,
                      char** out_err);
void omni_gap_destroy(void* handle);

int32_t omni_gap_host_reply(void* handle,
                            uint64_t req_id,
                            int32_t ok,
                            const char* payload_json);

char* omni_gap_execute(void* handle, const char* request_json);
char* omni_gap_decide(void* handle, const char* request_json);
char* omni_gap_get_status(void* handle);
char* omni_gap_set_transport_modes(void* handle, const char* modes_json);
char* omni_gap_lan_pairing(void* handle, const char* action_json);
char* omni_gap_verify_receipt(const char* request_json);
char* omni_gap_invalidate_cache(void* handle, const char* branch_id);
char* omni_gap_cua_doctor(void* handle, const char* request_json);
char* omni_gap_seal_artifact(void* handle, const char* request_json);
char* omni_gap_validate_artifact_ref(const char* request_json);

void omni_gap_free_string(char* ptr);

#ifdef __cplusplus
}  // extern "C"
#endif

#endif  // OMNI_GAP_RUNTIME_H_
