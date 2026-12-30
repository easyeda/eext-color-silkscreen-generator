const SIZE = 512;

// Crop the square canvas to the board's aspect ratio. The Worker can take
// ownership of this copy without detaching the mask used for the final image.
export function fluxMask({ mask, mapping }) {
  const width = Math.max(1, Math.round(mapping.drawWidth));
  const height = Math.max(1, Math.round(mapping.drawHeight));
  const x = Math.round(mapping.offsetX), y = Math.round(mapping.offsetY);
  const cropped = new Uint8Array(width * height);
  for (let row = 0; row < height; row++) {
    const start = (y + row) * SIZE + x;
    cropped.set(mask.subarray(start, start + width), row * width);
  }
  if (!cropped.some(Boolean)) throw new Error('板内没有可绘制区域');
  return { width, height, mask: cropped };
}

// Always start from the unmasked image so changing keepouts can restore pixels.
export function applyFluxMask(rawRgba, mask) {
  const rgba = rawRgba.slice();
  for (let i = 0; i < mask.length; i++) rgba[i * 4 + 3] &= mask[i];
  return rgba;
}

export function fluxRaster(result, output, manifest) {
  const image = document.createElement('canvas');
  image.width = result.width;
  image.height = result.height;
  image.getContext('2d').putImageData(new ImageData(result.rgba, image.width, image.height), 0, 0);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  const { mask, mapping } = output;
  const scale = Math.max(mapping.drawWidth / image.width, mapping.drawHeight / image.height);
  const w = image.width * scale, h = image.height * scale;
  ctx.drawImage(image, (SIZE - w) / 2, (SIZE - h) / 2, w, h);
  const rawDataUrl = canvas.toDataURL();
  const pixels = ctx.getImageData(0, 0, SIZE, SIZE);
  const rawRgba = pixels.data.slice();
  pixels.data.set(applyFluxMask(rawRgba, mask));
  ctx.putImageData(pixels, 0, 0);
  return {
    kind: 'raster', title: 'FLUX.2 Klein 4B', rawDataUrl, rawRgba, mask, mapping,
    processedDataUrl: canvas.toDataURL(), avoidKeepouts: true,
    seed: result.seed, steps: result.steps, backend: result.backend, scheduler: 'Euler',
    processing: { focus: result.focus, fullColor: true },
    model: { id: manifest.id, revision: manifest.revision, source: 'flux' },
  };
}
