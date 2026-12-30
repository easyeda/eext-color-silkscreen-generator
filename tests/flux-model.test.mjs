import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: {
    contents: "export * from './local-core'; export * from './flux-model'; export * from './model-sources';",
    resolveDir: fileURLToPath(new URL('../iframe/src/', import.meta.url)),
  },
  bundle: true,
  format: 'esm',
  write: false,
});
const {
  FLUX_MODEL_MANIFEST: flux, DEFAULT_MODEL_MANIFEST: sd, fluxImportFiles, isInpainting,
  resolveRemoteModel, stripCommonRoot, totalModelBytes, validateCustomManifest, validateManifest,
} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

const paths = flux.files.map(file => file.path);

test('FLUX preset resolves offline to the pinned browser assets', async () => {
  assert.equal(await resolveRemoteModel('flux', '', ''), flux);
  assert.equal(flux.repository, 'JasonYANG170/FLUX.2-klein-4B-EDA-Silkscreen-ONNX');
  assert.equal(flux.revision, '1bec229810ece903e51548aed0724b7f2b9308ea');
  assert.equal(flux.pipeline, 'flux');
  assert.equal(flux.dtype, 'fp16');
  assert.equal(isInpainting(flux), false);
  assert.equal(totalModelBytes(flux), 14189903223);
  const expected = ['models/layout.onnx', 'tokenizer/tokenizer.json', 'vae_decoder/model.onnx'];
  for (const [dir, count] of [['text_encoder', 5], ['transformer', 6]]) {
    expected.push(`${dir}/model.onnx`);
    for (let i = 1; i <= count; i++) expected.push(`${dir}/weights-0${i}.bin`);
  }
  assert.deepEqual([...paths].sort(), expected.sort());
  assert.deepEqual(validateManifest(structuredClone(flux)), flux);
});

test('FLUX imports use only required assets and identify every missing file', () => {
  const folder = [...paths, 'README.md', 'infer.py', '.cache/unused'].map(path => 'model\\' + path);
  assert.deepEqual(fluxImportFiles(stripCommonRoot(folder)), flux.files);
  for (const missing of paths) {
    assert.throws(() => fluxImportFiles(paths.filter(path => path !== missing)),
      error => error.message.includes('FLUX.2') && error.message.includes(missing));
  }
  const imported = { ...flux, id: crypto.randomUUID(), files: [...flux.files].reverse() };
  assert.deepEqual(validateManifest(imported), { ...flux, id: imported.id });
});

test('FLUX cache validation rejects altered graphs, shards, identities and URLs', () => {
  for (const change of [
    { id: 'custom-spoof' }, { repository: 'owner/repository' }, { revision: 'main' }, { dtype: 'fp32' },
    { baseUrl: 'https://example.org' }, { files: flux.files.slice(1) },
    { files: [...flux.files.slice(1), flux.files[1]] },
  ]) assert.throws(() => validateManifest({ ...flux, ...change }), /FLUX/);
  for (const key of ['sha256', 'size']) {
    const copy = structuredClone(flux);
    const shard = copy.files.find(file => file.path.endsWith('.bin'));
    shard[key] = key === 'sha256' ? '0'.repeat(64) : shard.size - 1;
    assert.throws(() => validateManifest(copy), error => error.message.includes(shard.path));
  }
});

test('custom model links and cached manifests cannot claim the FLUX preset', async t => {
  assert.throws(() => validateCustomManifest(flux), /pipeline/);
  assert.throws(() => validateCustomManifest({ ...sd, id: flux.id }), /FLUX/);
  assert.throws(() => validateCustomManifest({ ...sd, repository: flux.repository }), /FLUX/);
  t.mock.method(globalThis, 'fetch', async () => Response.json(flux));
  await assert.rejects(resolveRemoteModel('custom', 'https://example.org/model.json', ''), /pipeline/);
});

test('SD presets and folders with a tokenizer.json remain supported', async () => {
  for (const preset of ['inpainting', 'standard']) {
    const manifest = await resolveRemoteModel(preset, '', '');
    assert.equal(isInpainting(manifest), preset === 'inpainting');
    assert.equal(validateCustomManifest(manifest), manifest);
    assert.equal(fluxImportFiles([...manifest.files.map(file => file.path), 'tokenizer/tokenizer.json']), undefined);
  }
});
