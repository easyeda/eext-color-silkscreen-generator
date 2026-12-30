import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import proto from 'onnx-proto';
import * as ort from 'onnxruntime-web';

const { outputFiles } = await build({
  entryPoints: ['iframe/src/flux-graph.ts'], write: false, bundle: true, format: 'esm',
});
const { fluxWeightReader, splitFluxGraph, webgpuAttention } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
);

// Miniature residual graph with Qwen's block boundaries, a long skip, and
// external weights crossing a shard boundary in the middle of a stage.
function fixture() {
  const node = [], initializer = [];
  const port = name => ({ name, type: { tensorType: { elemType: 1, shape: { dim: [1, 1, 1].map(dimValue => ({ dimValue })) } } } });
  const op = (opType, input, name) => {
    node.push({ opType, input, output: [name] });
    return name;
  };
  const shards = { 'weights-01.bin': new Float32Array(11), 'weights-02.bin': new Float32Array(16) };
  let x = op('Identity', ['x'], 'start');
  for (let i = 0; i < 27; i++) {
    const name = `blk.${i}.attn_q.weight`;
    const location = i < 11 ? 'weights-01.bin' : 'weights-02.bin';
    const index = i < 11 ? i : i - 11;
    shards[location][index] = 1 + i / 64;
    initializer.push({
      name, dims: [1, 1], dataType: 1, dataLocation: 1,
      externalData: Object.entries({ location, offset: String(index * 4), length: '4' }).map(([key, value]) => ({ key, value })),
    });
    x = op('Mul', [x, 'one'], 'mul' + i);
    for (let j = 0; j < 5; j++) x = op('Identity', [x], `norm${i}_${j}`);
    const t = op('Transpose', [name], 't' + i);
    x = op('MatMul', [x, t], 'block' + i);
  }
  op('Add', [x, 'block8'], 'out');
  const model = proto.onnx.ModelProto.encode({
    irVersion: 8, opsetImport: [{ domain: '', version: 17 }],
    graph: { name: 'test', node, initializer, input: [port('x'), port('one')], output: [port('out')] },
  }).finish();
  // Browser fetch supplies a Uint8Array, whereas Node's encoder uses Buffer.
  return { model: new Uint8Array(model), shards };
}

async function run(model, externalData, feeds) {
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], externalData, graphOptimizationLevel: 'disabled' });
  try {
    return await session.run(feeds);
  } finally {
    await session.release();
  }
}

test('split ONNX sessions match unsplit WASM execution across two weight shards', async () => {
  const { model, shards } = fixture();
  const stages = splitFluxGraph('text_encoder', model);
  assert.equal(stages.length, 15);
  assert.equal(stages.filter(stage => stage.weights.length === 2).length, 1);
  assert.throws(() => splitFluxGraph('transformer', model), /计算图/);
  const opened = [];
  const read = fluxWeightReader(async path => {
    opened.push(path);
    const bytes = new Uint8Array(shards[path].buffer);
    // Deliberately split inside FP32 numbers and across block boundaries.
    return new Response(new ReadableStream({ start(controller) {
      for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
      controller.close();
    } }));
  });
  const input = value => new ort.Tensor('float32', [value], [1, 1, 1]);
  const tensors = { x: input(3), one: input(1) };
  const all = Object.entries(shards).map(([path, data]) => ({ path, data: new Uint8Array(data.buffer) }));
  const expected = await run(model, all, tensors);
  for (const stage of stages) {
    const data = [];
    for (const range of stage.weights) data.push(await read(range));
    const feeds = Object.fromEntries(stage.inputs.map(name => [name, tensors[name]]));
    Object.assign(tensors, await run(stage.model, data, feeds));
    for (const key of stage.lastUse) delete tensors[key];
  }
  assert.deepEqual(opened, Object.keys(shards));
  assert.deepEqual(Object.keys(tensors), ['out']);
  assert.deepEqual(tensors.out.data, expected.out.data);
});

test('weight reader rejects a gap and a truncated shard before starting ORT', async () => {
  const read = fluxWeightReader(async () => new Response(new Uint8Array(3)));
  await assert.rejects(read({ path: 'a', start: 1, end: 3 }), /偏移/);
  await assert.rejects(read({ path: 'a', start: 0, end: 4 }), /不完整/);
});

test('WebGPU split/concat stays under eight bindings and preserves attention head order', async () => {
  const heads = Array.from({ length: 8 }, (_, i) => 'group' + i);
  const attribute = [{ name: 'axis', type: 2, i: 1 }];
  const node = [
    { opType: 'Split', attribute, input: ['x', 'lengths'], output: heads },
    { opType: 'Concat', attribute, input: [...heads].reverse(), output: ['y'] },
  ].flatMap(webgpuAttention);
  assert.equal(node.length, 6);
  assert.ok(node.every(op => op.input.length + op.output.length <= 8));
  const dims = [1, 24, 2, 1];
  const port = name => ({ name, type: { tensorType: { elemType: 1, shape: { dim: dims.map(dimValue => ({ dimValue })) } } } });
  const model = proto.onnx.ModelProto.encode({
    irVersion: 8, opsetImport: [{ domain: '', version: 17 }],
    graph: { name: 'heads', node, input: [port('x')], output: [port('y')] },
  }).finish();
  const data = Array.from({ length: 48 }, (_, i) => i);
  const { y } = await run(model, [], { x: new ort.Tensor('float32', data, dims) });
  assert.deepEqual([...y.data], heads.map((_, i) => data.slice(i * 6, i * 6 + 6)).reverse().flat());
});
