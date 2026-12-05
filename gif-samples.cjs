'use strict';

function gifSamples(bytes) {
  const { parseGIF, decompressFrame } = require('gifuct-js');
  const { PNG } = require('pngjs');
  const gif = parseGIF(Uint8Array.from(bytes).buffer);
  const { width, height, backgroundColorIndex } = gif.lsd;
  const frames = gif.frames.filter(frame => frame.image);
  if (!(width > 0 && height > 0) || width * height > 4_194_304 || !frames.length || frames.length > 450) {
    throw Object.assign(new Error('GIF frame or dimensions limit exceeded'), { code: 'INVALID_GIF' });
  }
  let pixelCount = 0;
  for (const { image: { descriptor } } of frames) {
    if (!descriptor.width || !descriptor.height || descriptor.left + descriptor.width > width ||
        descriptor.top + descriptor.height > height) throw Object.assign(new Error('Invalid GIF frame bounds'), { code: 'INVALID_GIF' });
    pixelCount += descriptor.width * descriptor.height;
  }
  if (pixelCount > 48_000_000) throw Object.assign(new Error('GIF pixel limit exceeded'), { code: 'INVALID_GIF' });
  const chosen = new Set(Array.from({ length: 5 }, (_, index) => Math.round((frames.length - 1) * index / 4)));
  const samples = [];
  let rgba = Buffer.alloc(width * height * 4);
  const background = gif.gct?.[backgroundColorIndex];
  const backgroundAlpha = frames[0].gce?.extras?.transparentColorGiven ? 0 : 255;
  if (background && backgroundAlpha) rgba.fill(Buffer.from([...background, 255]));
  for (const [index, frame] of frames.entries()) {
    const { dims, patch, disposalType } = decompressFrame(frame, gif.gct, true);
    const { left, top, width: frameWidth, height: frameHeight } = dims;
    const previous = disposalType === 3 ? Buffer.from(rgba) : null;
    for (let y = 0; y < frameHeight && top + y < height; y++) {
      for (let x = 0; x < frameWidth && left + x < width; x++) {
        const from = (y * frameWidth + x) * 4;
        if (!patch[from + 3]) continue;
        const to = ((top + y) * width + left + x) * 4;
        rgba[to] = patch[from];
        rgba[to + 1] = patch[from + 1];
        rgba[to + 2] = patch[from + 2];
        rgba[to + 3] = 255;
      }
    }
    if (chosen.has(index)) samples.push('data:image/png;base64,' + PNG.sync.write({ width, height, data: rgba }).toString('base64'));
    if (previous) rgba = previous;
    if (disposalType === 2) {
      const pixel = Buffer.from(background ? [...background, backgroundAlpha] : [0, 0, 0, 0]);
      for (let y = top; y < Math.min(top + frameHeight, height); y++) {
        const row = y * width;
        if (left < width) rgba.fill(pixel, (row + left) * 4, (row + Math.min(left + frameWidth, width)) * 4);
      }
    }
  }
  return samples;
}

module.exports = { gifSamples };
