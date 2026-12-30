import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['iframe/src/flux-math.ts'], write: false, bundle: true, format: 'esm',
});
const {
  fluxLayout, fluxPrompt, fluxSize, fluxText, fluxRotary, fluxSigmas,
  fluxTime, fluxStep, fluxTranspose, fluxNoise,
} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

function close(actual, expected) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-6, `${value} vs ${expected[i]} at ${i}`));
}

// Reference vectors from pcb_silk.layout / generate using a reproducible board
// mask and a synthetic score map to isolate the two resampling directions.
const plane = 64 * 384;
for (const [w, h, cells, values, focus, size] of [
  [131, 260, 127 * 64, [0, 0.7066504, 0.8108977, 0.3079183], [0.446564885, 0.998076923], [240, 512]],
  [509, 147, 64 * 222, [0.8734146, 0.31009033, 0.38606262, 0.31493473], [0.511787819, 0.710884354], [512, 160]],
  [32, 12, 64 * 171, [0.967737, 0.319239, 0.38135326, 0.36], [0.421875, 0.958333333], [512, 192]],
  [512, 512, 64 * 64, [0.8677662, 0.30795547, 0.38539734, 0.3128125], [0.602539063, 0.999023438], [512, 512]],
]) {
  test(`FLUX layout matches the reference for a ${w} × ${h} board`, () => {
    const allowed = Uint8Array.from({ length: w * h }, (_, i) => {
      const x = i % w, y = Math.floor(i / w);
      return (x * 17 + y * 13) % 53 >= 7 && !(x < Math.floor(w / 2) && y < Math.floor(h / 2)) ? 255 : 0;
    });
    const layout = fluxLayout(allowed, w, h);
    const features = layout.features;
    assert.equal(features.length, 12 * plane);
    close([
      features[plane + Math.floor(cells / 5)], features[6 * plane + cells / 2 + 2],
      features[11 * plane + cells / 2 + 8], features[cells - 1],
    ], values);
    assert.equal(features[cells], 0);
    const scores = Float32Array.from({ length: plane }, (_, i) => Math.sin(i / 32));
    close(layout.focus(scores), focus);
    assert.deepEqual(fluxSize(w / h), size);
  });
}

test('layout skips forbidden pixels, rejects invalid inputs and produces Qwen3 chat text', () => {
  const allowed = new Uint8Array(100);
  assert.throws(() => fluxLayout(allowed, 10, 10), /可绘制区域/);
  allowed[28] = 1;
  const { focus } = fluxLayout(allowed, 10, 10);
  assert.throws(() => focus(new Float32Array(plane).fill(NaN)), /布局评分/);
  const point = focus(new Float32Array(plane));
  assert.deepEqual(point, [0.85, 0.25]);
  const prompt = fluxPrompt('  青绿山水  ', point, 1.5);
  assert.ok(prompt.startsWith('<|im_start|>user\n横向全景，满版平面装饰插画。青绿山水。'));
  assert.ok(prompt.includes('右侧约三分之一处，上下方向靠上'));
  assert.ok(prompt.endsWith('<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n'));
});

test('Qwen3 right padding and causal mask distinguish real tokens from padding', () => {
  const { input_ids, mask, cos, signed_sin } = fluxText([5n, 17n, 123n], 151643);
  assert.equal(input_ids.length, 512);
  assert.deepEqual([...input_ids.slice(0, 4)], [5n, 17n, 123n, 151643n]);
  assert.equal(mask.length, 512 * 512);
  assert.equal(mask[1], Math.fround(-1e30));
  assert.equal(mask[512 + 1], 0);
  assert.equal(mask[511 * 512 + 2], 0);
  assert.equal(mask[511 * 512 + 3], Math.fround(-1e30));
  const indices = [[511, 0], [511, 63], [511, 64], [23, 39], [23, 103], [23, 127]];
  close(indices.map(([i, j]) => cos[i * 128 + j]), [-0.47167888, 0.99999982, -0.47167888, 0.99998713, 0.99998713, 1]);
  close(indices.map(([i, j]) => signed_sin[i * 128 + j]), [-0.88177037, -0.00063412, 0.88177037, -0.00507547, 0.00507547, 0.00002854]);
  const full = fluxText(Array.from({ length: 520 }, (_, i) => i), 151643);
  assert.equal(full.input_ids.at(-1), 511n);
  assert.equal(full.mask.at(-1), 0);
});

test('FLUX.2 applies the reference multi-axis RoPE and four-step dynamic shift', () => {
  const { cos, signed_sin } = fluxRotary(16, 32);
  assert.equal(cos.length, (512 + 16 * 32) * 128);
  const indices = [[511, 98], [511, 99], [511, 64], [611, 39], [611, 78], [611, 100]];
  close(indices.map(([i, j]) => cos[i * 128 + j]), [-0.89405364, -0.89405364, 1, 0.75087965, 0.99418712, 1]);
  close(indices.map(([i, j]) => signed_sin[i * 128 + j]), [0.4479599, -0.4479599, 0, 0.660439, -0.10766585, 0]);
  const sigmas = fluxSigmas(16 * 32);
  close(sigmas, [1, 0.95630682, 0.87945449, 0.70861405, 0]);
  const time = fluxTime(sigmas[2]);
  close([0, 64, 127, 128, 192, 255].map(i => time[i]), [0.98172945, -0.80789018, 0.99553752, -0.19028209, 0.58933306, 0.09436625]);
  const latent = Float32Array.from({ length: 3 * 128 }, (_, i) => i);
  const velocity = new Float32Array(latent.length).fill(2);
  for (let i = 0; i < 4; i++) fluxStep(latent, velocity, sigmas[i], sigmas[i + 1]);
  const image = fluxTranspose(latent);
  assert.deepEqual([...image.slice(0, 6)].map(Math.round), [-2, 126, 254, -1, 127, 255]);
  velocity[20] = NaN;
  assert.throws(() => fluxStep(latent, velocity, 1, 0), /非有限值/);
});

test('FLUX noise is deterministic, depends on the seed and has unit variance', () => {
  const a = fluxNoise(0, 1024);
  assert.equal(a.length, 1024 * 128);
  assert.deepEqual(a, fluxNoise(0, 1024));
  assert.notEqual(a[0], fluxNoise(1, 1)[0]);
  const mean = a.reduce((sum, v) => sum + v, 0) / a.length;
  const variance = a.reduce((sum, v) => sum + (v - mean) ** 2, 0) / a.length;
  assert.ok(Math.abs(mean) < 0.01);
  assert.ok(Math.abs(variance - 1) < 0.02);
});
