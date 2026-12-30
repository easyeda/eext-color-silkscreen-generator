import assert from 'node:assert/strict';
import test from 'node:test';
import { fluxMask, fluxRaster } from '../iframe/flux.mjs';
import { SETTINGS_DEFAULTS, isFluxPreset, readExtraSettings, syncSettings } from '../iframe/settings.mjs';

const regular = { ...SETTINGS_DEFAULTS, engine: 'local', localModelSource: 'remote' };
const flux = { ...regular, localModelPreset: 'flux', mirrorPreset: 'custom' };

test('FLUX shares model downloads and backends with SD and keeps its 4-step mode', () => {
  const fields = {};
  const $ = id => fields[id] ??= { hidden: false };
  assert.equal(regular.localModelPreset, 'inpainting');
  assert.equal(isFluxPreset(regular), false);
  syncSettings(regular, $);
  assert.equal($('fluxSettings').hidden, true);
  assert.equal($('downloadModelBtn').hidden, false);
  syncSettings(flux, $);
  assert.equal($('fluxSettings').hidden, false);
  assert.equal($('avoidKeepoutsLabel').hidden, true);
  for (const id of ['mirrorLabel', 'customMirrorLabel', 'downloadModelBtn', 'remoteModelSettings',
    'localBackendLabel']) assert.equal($(id).hidden, false, id);
  for (const id of ['customModelLabel', 'diffusionSettings', 'rasterProcessingSettings']) {
    assert.equal($(id).hidden, true, id);
  }
  assert.equal($('avoidKeepouts').disabled, false);
  syncSettings({ ...flux, mirrorPreset: 'huggingface' }, $);
  assert.equal($('customMirrorLabel').hidden, true);
  syncSettings({ ...flux, engine: 'cloud', cloudModelSource: 'image' }, $);
  assert.equal($('rasterProcessingSettings').hidden, false);
  syncSettings(regular, $);
  assert.equal($('diffusionSettings').hidden, false);
});

test('imported models use their own pipeline regardless of the last remote preset', () => {
  const fields = {};
  const $ = id => fields[id] ??= {};
  for (const pipeline of ['flux', 'inpainting', 'text-to-image']) {
    $('importedModel').selectedOptions = [{ dataset: { pipeline } }];
    const isFlux = pipeline === 'flux';
    const config = { ...(isFlux ? regular : flux), localModelSource: 'imported',
      importedPipeline: readExtraSettings($).importedPipeline };
    assert.equal(isFluxPreset(config), isFlux);
    syncSettings(config, $);
    assert.equal($('remoteModelSettings').hidden, true);
    assert.equal($('importedModelSettings').hidden, false);
    assert.equal($('fluxSettings').hidden, !isFlux);
    assert.equal($('diffusionSettings').hidden, isFlux);
    assert.equal($('rasterProcessingSettings').hidden, isFlux);
  }
});

function board() {
  const mask = new Uint8Array(512 * 512);
  mask.fill(255, 128 * 512, 384 * 512);
  mask[256 * 512 + 128] = 0; // top component on the left
  return { mask, mapping: { offsetX: 0, offsetY: 128, drawWidth: 512, drawHeight: 256 } };
}

test('layout mask removes padding and keeps bottom component positions printable', () => {
  const source = board();
  const { mask, width, height } = fluxMask(source);
  assert.ok(mask instanceof Uint8Array);
  assert.notEqual(mask.buffer, source.mask.buffer);
  assert.deepEqual([width, height, mask.length], [512, 256, 512 * 256]);
  assert.equal(mask[0], 255);
  assert.equal(mask[128 * width + 128], 0);
  assert.equal(mask[128 * width + 384], 255);
  const portrait = board();
  portrait.mapping = { offsetX: 128.5, offsetY: 0, drawWidth: 255, drawHeight: 512 };
  portrait.mask.fill(0);
  assert.throws(() => fluxMask(portrait), /没有可绘制区域/);
  portrait.mask[512 + 129] = 255;
  assert.equal(fluxMask(portrait).mask[255], 255);
});

test('browser RGBA is fitted to the board, then clipped without changing its full palette', t => {
  const rgba = new Uint8ClampedArray(512 * 256 * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba.set([1, 7, 18, 255], i);
  const result = { width: 512, height: 256, rgba, seed: 37, backend: 'wasm', steps: 4, focus: [0.2, 0.7] };
  const manifest = { id: 'flux', revision: 'abc' };
  const pixels = new Uint8ClampedArray(512 * 512 * 4);
  globalThis.ImageData = class {
    constructor(data, width, height) { Object.assign(this, { data, width, height }); }
  };
  globalThis.document = {
    createElement: () => ({
      getContext() { return this; },
      putImageData(image) { this.data = image.data; },
      drawImage(image, ...rect) {
        assert.deepEqual(rect, [0, 128, 512, 256]);
        assert.equal(image.data, rgba);
        pixels.set(image.data, 4 * 128 * 512);
      },
      getImageData: () => ({ data: pixels }),
      toDataURL: () => 'data:image/png;base64,',
    }),
  };
  t.after(() => { delete globalThis.document; delete globalThis.ImageData; });
  const raster = fluxRaster(result, board(), manifest);
  const blocked = 4 * (256 * 512 + 128);
  assert.equal(raster.rawRgba[blocked + 3], 255);
  assert.equal(pixels[blocked + 3], 0);
  assert.deepEqual([...pixels.subarray(blocked + 4, blocked + 8)], [1, 7, 18, 255]);
  assert.equal(raster.avoidKeepouts, true);
  assert.deepEqual(raster.model, { ...manifest, source: 'flux' });
  assert.deepEqual(raster.processing, { focus: result.focus, fullColor: true });
});
