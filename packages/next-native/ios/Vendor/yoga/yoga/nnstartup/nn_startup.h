// Compiled alongside Yoga, independent of layout. Only used on Apple platforms.
#pragma once
#include <stdint.h>
#include <stdbool.h>
#ifdef __cplusplus
extern "C" {
#endif
uint64_t NNStartupFailure(const char *path);
bool NNStartupArm(const char *path, uint64_t attempt);
void NNStartupDisarm(void);
#ifdef __cplusplus
}
#endif
