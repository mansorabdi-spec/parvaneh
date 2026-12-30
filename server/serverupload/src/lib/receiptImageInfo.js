function u16be(buffer, offset) {
  return buffer.readUInt16BE(offset);
}

function u16le(buffer, offset) {
  return buffer.readUInt16LE(offset);
}

function u32be(buffer, offset) {
  return buffer.readUInt32BE(offset);
}

function u32le(buffer, offset) {
  return buffer.readUInt32LE(offset);
}

function jpegSize(buffer) {
  let offset = 2;
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    if (marker === 0xd8 || marker === 0xd9) {
      offset += 2;
      continue;
    }
    const size = u16be(buffer, offset + 2);
    if (size < 2) return null;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof && offset + 8 < buffer.length) {
      return {
        width: u16be(buffer, offset + 7),
        height: u16be(buffer, offset + 5)
      };
    }
    offset += 2 + size;
  }
  return null;
}

function webpSize(buffer) {
  if (buffer.length < 30) return null;
  const chunk = buffer.toString('ascii', 12, 16);
  if (chunk === 'VP8X' && buffer.length >= 30) {
    return {
      width: 1 + buffer[24] + (buffer[25] << 8) + (buffer[26] << 16),
      height: 1 + buffer[27] + (buffer[28] << 8) + (buffer[29] << 16)
    };
  }
  if (chunk === 'VP8 ' && buffer.length >= 30) {
    return {
      width: u16le(buffer, 26) & 0x3fff,
      height: u16le(buffer, 28) & 0x3fff
    };
  }
  if (chunk === 'VP8L' && buffer.length >= 25) {
    const bits = u32le(buffer, 21);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >> 14) & 0x3fff) + 1
    };
  }
  return null;
}

export function readReceiptImageInfo(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  const info = {
    bytes: buffer.length,
    kind: 'unknown',
    width: null,
    height: null
  };
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer.toString('ascii', 1, 4) === 'PNG') {
    info.kind = 'png';
    info.width = u32be(buffer, 16);
    info.height = u32be(buffer, 20);
    return info;
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    info.kind = 'jpeg';
    const size = jpegSize(buffer);
    if (size) {
      info.width = size.width;
      info.height = size.height;
    }
    return info;
  }
  if (buffer.length >= 6 && (buffer.toString('ascii', 0, 6) === 'GIF87a' || buffer.toString('ascii', 0, 6) === 'GIF89a')) {
    info.kind = 'gif';
    info.width = u16le(buffer, 6);
    info.height = u16le(buffer, 8);
    return info;
  }
  if (buffer.length >= 16 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    info.kind = 'webp';
    const size = webpSize(buffer);
    if (size) {
      info.width = size.width;
      info.height = size.height;
    }
    return info;
  }
  if (buffer.length >= 26 && buffer.toString('ascii', 0, 2) === 'BM') {
    info.kind = 'bmp';
    info.width = buffer.readInt32LE(18);
    info.height = Math.abs(buffer.readInt32LE(22));
    return info;
  }
  if (buffer.length >= 4 && buffer.toString('ascii', 0, 4) === '%PDF') {
    info.kind = 'pdf';
    return info;
  }
  return info;
}

export function formatReceiptImageInfo(info) {
  if (!info) return 'مشخصات فایل در دسترس نیست';
  const sizeKb = Math.max(1, Math.round((info.bytes || 0) / 1024));
  const kind = info.kind && info.kind !== 'unknown' ? info.kind.toUpperCase() : 'نامشخص';
  if (info.width && info.height) {
    return `${kind}، ${info.width}×${info.height} پیکسل، ${sizeKb} کیلوبایت`;
  }
  return `${kind}، ابعاد نامشخص، ${sizeKb} کیلوبایت`;
}
