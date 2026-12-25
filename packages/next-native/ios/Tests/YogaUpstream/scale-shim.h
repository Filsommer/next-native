// run.sh scale <factor>: every config a test creates with YGConfigNew() gets the runtimes' point scale factor
// (NNYoga.config / nn_yoga.cpp init), included before each test source (-include). Not in Yoga's own sources.
#pragma once
#include <yoga/Yoga.h>
static inline YGConfigRef nnScaledConfigNew() {
  YGConfigRef c = YGConfigNew();
  YGConfigSetPointScaleFactor(c, NN_YOGA_TEST_SCALE);
  return c;
}
#define YGConfigNew nnScaledConfigNew
