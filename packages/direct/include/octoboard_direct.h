#ifndef OCTOBOARD_DIRECT_H
#define OCTOBOARD_DIRECT_H

#ifdef __cplusplus
extern "C" {
#endif

// See contracts/direct/v1/bridge.md for the v1 ownership and error rules.
// Retain ctx before submitting. Zero means refusal without a callback.
// Copy callback bytes before returning. Release each owned handle once.
#include <stddef.h>
#include <stdint.h>
typedef uint64_t od_handle;
typedef struct { const uint8_t *ptr; size_t len; } od_bytes;
typedef void (*od_callback)(void *ctx, uint32_t event, uint32_t error, od_handle result, od_bytes bytes);
uint32_t od_v1_version(void);
od_handle od_v1_inspect(od_bytes uri, void *ctx, od_callback cb);
od_handle od_v1_pair(od_bytes uri, od_bytes profile, void *ctx, od_callback cb);
od_handle od_v1_wait_approval(od_handle provisional, void *ctx, od_callback cb);
od_handle od_v1_reopen(od_bytes grant, void *ctx, od_callback cb);
od_handle od_v1_reconnect(od_bytes grant, od_bytes keys, void *ctx, od_callback cb);
od_handle od_v1_open(od_handle session, void *ctx, od_callback cb);
od_handle od_v1_read(od_handle stream, uint32_t limit, void *ctx, od_callback cb);
od_handle od_v1_write(od_handle stream, od_bytes bytes, void *ctx, od_callback cb);
od_handle od_v1_finish(od_handle stream, void *ctx, od_callback cb);
void od_v1_cancel(od_handle operation);
void od_v1_close(od_handle provisional_session_or_stream);
void od_v1_release(od_handle handle);

#ifdef __cplusplus
}
#endif

#endif
