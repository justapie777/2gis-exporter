const path = require('path');

// Пытаемся загрузить скомпилированный addon
let decoder;
try {
  decoder = require('./build/Release/rofl_decoder.node');
} catch (error) {
  console.warn('Native addon not available, using JavaScript fallback');
  decoder = null;
}

/**
 * Декодирование protobuf сообщения
 * @param {Buffer} data - бинарные данные protobuf
 * @returns {Object} распарсенные поля
 */
function decodeProtobuf(data) {
  if (decoder && decoder.decodeProtobuf) {
    return decoder.decodeProtobuf(data);
  }
  
  // Fallback на JavaScript реализацию
  return decodeProtobufJS(data);
}

/**
 * Извлечение ROFL данных из слоя
 * @param {Buffer} layerData - данные слоя
 * @returns {Object} информация о ROFL
 */
function extractRofl(layerData) {
  if (decoder && decoder.extractRofl) {
    return decoder.extractRofl(layerData);
  }
  
  return extractRoflJS(layerData);
}

/**
 * Извлечение строковых пулов из ROFL
 * @param {Buffer} roflData - ROFL бинарные данные
 * @returns {Array} массив строковых пулов
 */
function extractStringPools(roflData) {
  if (decoder && decoder.extractStringPools) {
    return decoder.extractStringPools(roflData);
  }
  
  return extractStringPoolsJS(roflData);
}

/**
 * Поиск кандидатов геометрии
 * @param {Buffer} buffer - буфер данных
 * @param {Object} tile - информация о тайле
 * @param {number} startOffset - начальное смещение
 * @param {Object} options - опции
 * @returns {Array} массив координат
 */
function extractGeometryCandidates(buffer, tile, startOffset, options = {}) {
  if (decoder && decoder.extractGeometryCandidates) {
    return decoder.extractGeometryCandidates(buffer, tile, startOffset, options);
  }
  
  return extractGeometryCandidatesJS(buffer, tile, startOffset, options);
}

// JavaScript fallback реализации (используем существующий код)
function decodeProtobufJS(buffer) {
  const fields = [];
  let offset = 0;

  while (offset < buffer.length) {
    const key = readVarint(buffer, offset);
    offset = key.offset;
    const fieldNumber = key.value >> 3;
    const wireType = key.value & 7;

    if (wireType === 0) {
      const value = readVarint(buffer, offset);
      offset = value.offset;
      fields.push({ fieldNumber, wireType, value: value.value });
    } else if (wireType === 2) {
      const length = readVarint(buffer, offset);
      const start = length.offset;
      const end = start + length.value;
      if (end > buffer.length) break;
      
      const bytes = buffer.subarray(start, end);
      offset = end;
      fields.push({
        fieldNumber,
        wireType,
        length: length.value,
        bytes
      });
    } else if (wireType === 5) {
      const value = buffer.readUInt32LE(offset);
      offset += 4;
      fields.push({ fieldNumber, wireType, value });
    } else {
      break;
    }
  }

  return fields;
}

function readVarint(buffer, offset) {
  let result = 0;
  let shift = 0;
  let cursor = offset;

  while (cursor < buffer.length) {
    const byte = buffer[cursor++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result, offset: cursor };
    }
    shift += 7;
  }

  throw new Error('Unexpected EOF while reading varint');
}

function extractRoflJS(buffer) {
  if (!buffer || buffer.length < 12) return null;
  
  return {
    magic: buffer.subarray(0, 4).toString('ascii'),
    uint32At4: buffer.readUInt32LE(4),
    uint32At8: buffer.readUInt32LE(8),
    byteLength: buffer.length,
    headHex: buffer.subarray(0, 32).toString('hex')
  };
}

function extractStringPoolsJS(buffer) {
  // Упрощенная версия - полная реализация в decode-captures.js
  return [];
}

function extractGeometryCandidatesJS(buffer, tile, startOffset, options) {
  // Упрощенная версия - полная реализация в decode-captures.js
  return [];
}

module.exports = {
  decodeProtobuf,
  extractRofl,
  extractStringPools,
  extractGeometryCandidates,
  hasNativeAddon: !!decoder
};
