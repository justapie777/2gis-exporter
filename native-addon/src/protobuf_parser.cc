#include "decoder.h"
#include <cmath>
#include <algorithm>

// Чтение varint из protobuf
uint64_t ReadVarint(const uint8_t* data, size_t length, size_t& offset) {
  uint64_t result = 0;
  int shift = 0;
  
  while (offset < length) {
    uint8_t byte = data[offset++];
    result |= static_cast<uint64_t>(byte & 0x7F) << shift;
    if ((byte & 0x80) == 0) {
      return result;
    }
    shift += 7;
  }
  
  throw std::runtime_error("Unexpected EOF while reading varint");
}

// Парсинг protobuf полей
std::vector<ProtobufField> ParseProtobufFields(const uint8_t* data, size_t length) {
  std::vector<ProtobufField> fields;
  size_t offset = 0;
  
  while (offset < length) {
    uint64_t key = ReadVarint(data, length, offset);
    int fieldNumber = key >> 3;
    int wireType = key & 7;
    
    ProtobufField field;
    field.fieldNumber = fieldNumber;
    field.wireType = wireType;
    
    if (wireType == 0) {
      // Varint
      field.value = ReadVarint(data, length, offset);
      fields.push_back(field);
    } else if (wireType == 1) {
      // Fixed64
      if (offset + 8 <= length) {
        field.value = *reinterpret_cast<const uint64_t*>(data + offset);
        offset += 8;
        fields.push_back(field);
      }
    } else if (wireType == 2) {
      // Length-delimited
      uint64_t len = ReadVarint(data, length, offset);
      if (offset + len <= length) {
        field.bytes.assign(data + offset, data + offset + len);
        offset += len;
        fields.push_back(field);
      }
    } else if (wireType == 5) {
      // Fixed32
      if (offset + 4 <= length) {
        field.value = *reinterpret_cast<const uint32_t*>(data + offset);
        offset += 4;
        fields.push_back(field);
      }
    } else {
      // Unsupported wire type
      break;
    }
  }
  
  return fields;
}

// Парсинг ROFL заголовка
RoflInfo ParseRofl(const uint8_t* data, size_t length) {
  RoflInfo info;
  
  if (length < 12) {
    throw std::runtime_error("ROFL data too short");
  }
  
  info.magic = std::string(reinterpret_cast<const char*>(data), 4);
  info.uint32At4 = *reinterpret_cast<const uint32_t*>(data + 4);
  info.uint32At8 = *reinterpret_cast<const uint32_t*>(data + 8);
  info.byteLength = length;
  
  // Первые 32 байта в hex
  char hex[65];
  for (size_t i = 0; i < 32 && i < length; i++) {
    sprintf(hex + i * 2, "%02x", data[i]);
  }
  hex[64] = '\0';
  info.headHex = std::string(hex);
  
  return info;
}

// Извлечение строковых пулов
std::vector<StringPool> ExtractPools(const uint8_t* data, size_t length) {
  std::vector<StringPool> pools;
  
  // Упрощенная реализация - ищем последовательности ASCII/Cyrillic символов
  // Полная реализация требует более сложного анализа
  
  size_t offset = 12; // Пропускаем заголовок ROFL
  
  while (offset < length - 8) {
    // Ищем начало текстовой последовательности
    if ((data[offset] >= 65 && data[offset] <= 90) ||  // A-Z
        (data[offset] >= 97 && data[offset] <= 122) ||  // a-z
        data[offset] == 0xD0 || data[offset] == 0xD1) { // Cyrillic lead
      
      size_t start = offset;
      size_t end = offset;
      
      // Находим конец текстовой последовательности
      while (end < length) {
        uint8_t byte = data[end];
        bool isText = 
          byte == 0x20 || byte == 0x2C || byte == 0x2D || byte == 0x2E ||
          (byte >= 48 && byte <= 57) ||  // 0-9
          (byte >= 65 && byte <= 90) ||  // A-Z
          (byte >= 97 && byte <= 122) || // a-z
          byte == 0xD0 || byte == 0xD1 || // Cyrillic
          (byte >= 0x80 && byte <= 0xBF); // UTF-8 continuation
        
        if (!isText) break;
        end++;
      }
      
      if (end - start >= 8) {
        StringPool pool;
        pool.lengthTableOffset = start;
        pool.stringDataOffset = start;
        
        // Добавляем всю последовательность как одну строку
        std::string text(reinterpret_cast<const char*>(data + start), end - start);
        pool.strings.push_back(text);
        
        pools.push_back(pool);
        offset = end;
      } else {
        offset++;
      }
    } else {
      offset++;
    }
  }
  
  return pools;
}

// Поиск кандидатов геометрии
std::vector<GeometryCandidate> FindGeometryCandidates(
  const uint8_t* data,
  size_t length,
  int tileX,
  int tileY,
  int zoom,
  size_t startOffset,
  int extent,
  int limit
) {
  std::vector<GeometryCandidate> candidates;
  
  double n = pow(2.0, zoom);
  
  for (size_t offset = startOffset; offset + 3 < length && candidates.size() < limit; offset += 2) {
    uint16_t localX = *reinterpret_cast<const uint16_t*>(data + offset);
    uint16_t localY = *reinterpret_cast<const uint16_t*>(data + offset + 2);
    
    if (localX > extent || localY > extent) continue;
    
    // Конвертация локальных координат тайла в lon/lat
    double x = (tileX + static_cast<double>(localX) / extent) / n;
    // TMS Y flip для 2GIS
    double y = (n - 1 - tileY + static_cast<double>(localY) / extent) / n;
    
    double lon = x * 360.0 - 180.0;
    double latRad = atan(sinh(M_PI * (1.0 - 2.0 * y)));
    double lat = (latRad * 180.0) / M_PI;
    
    GeometryCandidate candidate;
    candidate.byteOffset = offset;
    candidate.localX = localX;
    candidate.localY = localY;
    candidate.lon = round(lon * 1e7) / 1e7;
    candidate.lat = round(lat * 1e7) / 1e7;
    
    candidates.push_back(candidate);
  }
  
  return candidates;
}

// N-API обёртки

Napi::Value DecodeProtobuf(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  
  if (info.Length() < 1 || !info[0].IsBuffer()) {
    throw Napi::TypeError::New(env, "Buffer argument required");
  }
  
  Napi::Buffer<uint8_t> buffer = info[0].As<Napi::Buffer<uint8_t>>();
  uint8_t* data = buffer.Data();
  size_t length = buffer.Length();
  
  try {
    auto fields = ParseProtobufFields(data, length);
    
    Napi::Array result = Napi::Array::New(env, fields.size());
    for (size_t i = 0; i < fields.size(); i++) {
      Napi::Object obj = Napi::Object::New(env);
      obj.Set("fieldNumber", Napi::Number::New(env, fields[i].fieldNumber));
      obj.Set("wireType", Napi::Number::New(env, fields[i].wireType));
      
      if (fields[i].wireType == 2 && !fields[i].bytes.empty()) {
        obj.Set("bytes", Napi::Buffer<uint8_t>::Copy(env, fields[i].bytes.data(), fields[i].bytes.size()));
        obj.Set("length", Napi::Number::New(env, fields[i].bytes.size()));
      } else {
        obj.Set("value", Napi::Number::New(env, static_cast<double>(fields[i].value)));
      }
      
      result.Set(i, obj);
    }
    
    return result;
  } catch (const std::exception& e) {
    throw Napi::Error::New(env, e.what());
  }
}

Napi::Value ExtractRofl(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  
  if (info.Length() < 1 || !info[0].IsBuffer()) {
    throw Napi::TypeError::New(env, "Buffer argument required");
  }
  
  Napi::Buffer<uint8_t> buffer = info[0].As<Napi::Buffer<uint8_t>>();
  uint8_t* data = buffer.Data();
  size_t length = buffer.Length();
  
  try {
    auto roflInfo = ParseRofl(data, length);
    
    Napi::Object result = Napi::Object::New(env);
    result.Set("magic", Napi::String::New(env, roflInfo.magic));
    result.Set("uint32At4", Napi::Number::New(env, roflInfo.uint32At4));
    result.Set("uint32At8", Napi::Number::New(env, roflInfo.uint32At8));
    result.Set("byteLength", Napi::Number::New(env, static_cast<double>(roflInfo.byteLength)));
    result.Set("headHex", Napi::String::New(env, roflInfo.headHex));
    
    return result;
  } catch (const std::exception& e) {
    throw Napi::Error::New(env, e.what());
  }
}

Napi::Value ExtractStringPools(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  
  if (info.Length() < 1 || !info[0].IsBuffer()) {
    throw Napi::TypeError::New(env, "Buffer argument required");
  }
  
  Napi::Buffer<uint8_t> buffer = info[0].As<Napi::Buffer<uint8_t>>();
  uint8_t* data = buffer.Data();
  size_t length = buffer.Length();
  
  try {
    auto pools = ExtractPools(data, length);
    
    Napi::Array result = Napi::Array::New(env, pools.size());
    for (size_t i = 0; i < pools.size(); i++) {
      Napi::Object obj = Napi::Object::New(env);
      obj.Set("lengthTableOffset", Napi::Number::New(env, static_cast<double>(pools[i].lengthTableOffset)));
      obj.Set("stringDataOffset", Napi::Number::New(env, static_cast<double>(pools[i].stringDataOffset)));
      
      Napi::Array strings = Napi::Array::New(env, pools[i].strings.size());
      for (size_t j = 0; j < pools[i].strings.size(); j++) {
        strings.Set(j, Napi::String::New(env, pools[i].strings[j]));
      }
      obj.Set("strings", strings);
      
      result.Set(i, obj);
    }
    
    return result;
  } catch (const std::exception& e) {
    throw Napi::Error::New(env, e.what());
  }
}

Napi::Value ExtractGeometryCandidates(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  
  if (info.Length() < 4 || !info[0].IsBuffer() || !info[1].IsObject()) {
    throw Napi::TypeError::New(env, "Invalid arguments");
  }
  
  Napi::Buffer<uint8_t> buffer = info[0].As<Napi::Buffer<uint8_t>>();
  uint8_t* data = buffer.Data();
  size_t length = buffer.Length();
  
  Napi::Object tileObj = info[1].As<Napi::Object>();
  int tileX = tileObj.Get("field1").As<Napi::Number>().Int32Value();
  int tileY = tileObj.Get("field2").As<Napi::Number>().Int32Value();
  int zoom = tileObj.Get("field3").As<Napi::Number>().Int32Value();
  
  size_t startOffset = info[2].As<Napi::Number>().Int64Value();
  
  Napi::Object options = info[3].As<Napi::Object>();
  int extent = options.Has("extent") ? options.Get("extent").As<Napi::Number>().Int32Value() : 8192;
  int limit = options.Has("limit") ? options.Get("limit").As<Napi::Number>().Int32Value() : 2000;
  
  try {
    auto candidates = FindGeometryCandidates(data, length, tileX, tileY, zoom, startOffset, extent, limit);
    
    Napi::Array result = Napi::Array::New(env, candidates.size());
    for (size_t i = 0; i < candidates.size(); i++) {
      Napi::Object obj = Napi::Object::New(env);
      obj.Set("byteOffset", Napi::Number::New(env, static_cast<double>(candidates[i].byteOffset)));
      obj.Set("localX", Napi::Number::New(env, candidates[i].localX));
      obj.Set("localY", Napi::Number::New(env, candidates[i].localY));
      obj.Set("lon", Napi::Number::New(env, candidates[i].lon));
      obj.Set("lat", Napi::Number::New(env, candidates[i].lat));
      
      result.Set(i, obj);
    }
    
    return result;
  } catch (const std::exception& e) {
    throw Napi::Error::New(env, e.what());
  }
}
