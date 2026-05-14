#include <napi.h>
#include "decoder.h"

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set(
    Napi::String::New(env, "decodeProtobuf"),
    Napi::Function::New(env, DecodeProtobuf)
  );
  
  exports.Set(
    Napi::String::New(env, "extractRofl"),
    Napi::Function::New(env, ExtractRofl)
  );
  
  exports.Set(
    Napi::String::New(env, "extractStringPools"),
    Napi::Function::New(env, ExtractStringPools)
  );
  
  exports.Set(
    Napi::String::New(env, "extractGeometryCandidates"),
    Napi::Function::New(env, ExtractGeometryCandidates)
  );
  
  return exports;
}

NODE_API_MODULE(rofl_decoder, Init)
