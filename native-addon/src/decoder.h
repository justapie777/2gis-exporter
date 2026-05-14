#ifndef DECODER_H
#define DECODER_H

#include <napi.h>
#include <vector>
#include <string>

// Структуры данных
struct ProtobufField {
  int fieldNumber;
  int wireType;
  uint64_t value;
  std::vector<uint8_t> bytes;
};

struct RoflInfo {
  std::string magic;
  uint32_t uint32At4;
  uint32_t uint32At8;
  size_t byteLength;
  std::string headHex;
};

struct StringPool {
  size_t lengthTableOffset;
  size_t stringDataOffset;
  std::vector<std::string> strings;
};

struct GeometryCandidate {
  size_t byteOffset;
  uint16_t localX;
  uint16_t localY;
  double lon;
  double lat;
};

// Функции декодирования
Napi::Value DecodeProtobuf(const Napi::CallbackInfo& info);
Napi::Value ExtractRofl(const Napi::CallbackInfo& info);
Napi::Value ExtractStringPools(const Napi::CallbackInfo& info);
Napi::Value ExtractGeometryCandidates(const Napi::CallbackInfo& info);

// Вспомогательные функции
std::vector<ProtobufField> ParseProtobufFields(const uint8_t* data, size_t length);
uint64_t ReadVarint(const uint8_t* data, size_t length, size_t& offset);
RoflInfo ParseRofl(const uint8_t* data, size_t length);
std::vector<StringPool> ExtractPools(const uint8_t* data, size_t length);
std::vector<GeometryCandidate> FindGeometryCandidates(
  const uint8_t* data, 
  size_t length,
  int tileX, 
  int tileY, 
  int zoom,
  size_t startOffset,
  int extent,
  int limit
);

#endif // DECODER_H
