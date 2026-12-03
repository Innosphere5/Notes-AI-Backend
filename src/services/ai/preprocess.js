import sharp from 'sharp';
import { AppError } from '../../lib/errors.js';

export function detectImageMimeByMagicBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return null;
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export async function preprocessPhoto(rawBuffer, maxPhotoMb = 8) {
  const maxBytes = maxPhotoMb * 1024 * 1024;
  if (rawBuffer.length > maxBytes) {
    throw new AppError(
      'INVALID_REQUEST',
      `Photo exceeds maximum size of ${maxPhotoMb} MB`,
      400
    );
  }

  const detectedMime = detectImageMimeByMagicBytes(rawBuffer);
  if (!detectedMime) {
    throw new AppError(
      'INVALID_REQUEST',
      'Unsupported or corrupted image file (expected JPEG, PNG, or WebP)',
      400
    );
  }

  const warnings = [];
  const oriented = sharp(rawBuffer).rotate();
  const meta = await oriented.metadata();
  const origWidth = meta.width ?? 0;
  const origHeight = meta.height ?? 0;

  if (origWidth < 600 || origHeight < 600) {
    warnings.push('low_resolution_under_600px');
  }

  const stats = await oriented.clone().stats();
  const avgStdev =
    stats.channels.reduce((acc, ch) => acc + ch.stdev, 0) /
    Math.max(1, stats.channels.length);
  if (avgStdev < 6) {
    warnings.push('nearly_blank_image');
  }

  const processedBuffer = await oriented
    .resize({
      width: 1600,
      height: 1600,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .jpeg({ quality: 86, mozjpeg: true })
    .toBuffer();

  const finalMeta = await sharp(processedBuffer).metadata();

  return {
    buffer: processedBuffer,
    mimeType: 'image/jpeg',
    width: finalMeta.width ?? origWidth,
    height: finalMeta.height ?? origHeight,
    warnings,
  };
}
