import proto from 'onnx-proto';
import type { onnx } from 'onnx-proto';

export type Network = 'text_encoder' | 'transformer';

interface WeightRange {
	path: string;
	start: number;
	end: number;
}

export interface FluxStage {
	model: Uint8Array;
	weights: WeightRange[];
	inputs: string[];
	lastUse: string[];
}

// The pinned shards are laid out in execution order. Read a shard once per
// pass and keep only the requested span plus the tail of the last chunk.
// Calling .blob() on the entire response can force a second 1.5 GB copy.
export function fluxWeightReader(read: (path: string) => Promise<Response>) {
	let current = '';
	let offset = 0;
	let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
	let tail: Uint8Array = new Uint8Array();
	return async ({ path, start, end }: WeightRange) => {
		if (!reader || current !== path) {
			await reader?.cancel();
			const response = await read(path);
			if (!response.body) throw new Error('无法读取 FLUX.2 权重 ' + path);
			reader = response.body.getReader();
			current = path;
			offset = 0;
			tail = new Uint8Array();
		}
		if (start !== offset || end <= start) throw new Error('FLUX.2 权重偏移不连续 ' + path);
		const data = new Uint8Array(end - start);
		while (offset < end) {
			if (!tail.length) {
				const chunk = await reader.read();
				if (chunk.done) throw new Error('FLUX.2 权重文件不完整 ' + path);
				tail = chunk.value;
			}
			const count = Math.min(tail.length, end - offset);
			data.set(tail.subarray(0, count), offset - start);
			offset += count;
			tail = tail.subarray(count);
		}
		return { path, data };
	};
}

// The pinned graphs are 6.2 / 7.8 GB including external data. A single ORT
// wasm32 session cannot address either one. Cut at residual block boundaries
// so only FP32 activations (never weight matrices) cross sessions.
function blockStarts(network: Network, nodes: onnx.INodeProto[]): number[] {
	const starts = [0];
	for (const [i, node] of nodes.entries()) {
		if (node.opType !== 'Transpose') continue;
		const name = node.input![0];
		if (network === 'text_encoder') {
			// Six RMSNorm nodes precede each Q projection. Keep embedding
			// lookup separate, then run two Qwen blocks at a time.
			const q = /^blk\.(\d+)\.attn_q\.weight$/.exec(name);
			if (q && Number(q[1]) % 2 === 0 && nodes[i - 6]?.opType === 'Mul') starts.push(i - 6);
		}
		else {
			// LayerNorm + modulation precede the first projection. One
			// double-stream block or two single-stream blocks per session.
			const double = /^double_blocks\.\d+\.txt_attn\.qkv\.weight$/.test(name);
			const single = /^single_blocks\.(\d+)\.linear1\.weight$/.exec(name);
			if ((double || single && Number(single[1]) % 2 === 0) && nodes[i - 4]?.opType === 'LayerNormalization') starts.push(i - 4);
		}
	}
	if (starts.length !== (network === 'text_encoder' ? 15 : 16)) throw new Error('FLUX.2 计算图与预设版本不一致');
	return starts;
}

// Rebase offsets into a slice of each shard. This also handles a block
// straddling two files without loading both 1.5 GB files into JS memory.
function sliceWeights(initializers: onnx.ITensorProto[]): WeightRange[] {
	const ranges = new Map<string, WeightRange>();
	const offsets: Array<{ field: onnx.IStringStringEntryProto; range: WeightRange }> = [];
	for (const tensor of initializers) {
		const data = tensor.externalData;
		if (!data?.length) continue;
		const path = data.find(item => item.key === 'location')?.value;
		const offset = data.find(item => item.key === 'offset');
		const start = Number(offset?.value);
		const end = start + Number(data.find(item => item.key === 'length')?.value);
		if (!path || !/^weights-\d+\.bin$/.test(path) || !offset || !Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(end) || end <= start) {
			throw new Error('FLUX.2 外部权重索引无效');
		}
		const range = ranges.get(path) ?? { path, start, end };
		range.start = Math.min(range.start, start);
		range.end = Math.max(range.end, end);
		ranges.set(path, range);
		offsets.push({ field: offset, range });
	}
	for (const { field, range } of offsets) field.value = String(Number(field.value) - range.start);
	return [...ranges.values()];
}

// ORT's WebGPU device has eight storage bindings per shader. A single
// eight-way split/concat needs nine. This model divides its 24 attention
// heads into eight equal groups along axis 1. Keep their original order.
export function webgpuAttention(node: onnx.INodeProto): onnx.INodeProto[] {
	const input = node.input!, output = node.output!;
	const halves = [output[0] + '_left', output[0] + '_right'];
	const op = (input: string[], output: string[]): onnx.INodeProto => ({
		opType: node.opType, attribute: node.attribute, input, output,
	});
	if (node.opType === 'Split' && output.length === 8) {
		// Opset 17 infers equal parts when the optional lengths are omitted.
		return [op([input[0]], halves), op([halves[0]], output.slice(0, 4)), op([halves[1]], output.slice(4))];
	}
	if (node.opType === 'Concat' && input.length === 8) {
		return [op(input.slice(0, 4), [halves[0]]), op(input.slice(4), [halves[1]]), op(halves, output)];
	}
	return [node];
}

export function splitFluxGraph(network: Network, bytes: Uint8Array, webgpu = false): FluxStage[] {
	const model = proto.onnx.ModelProto.decode(bytes);
	const graph = model.graph!;
	const nodes = webgpu && network === 'transformer' ? graph.node!.flatMap(webgpuAttention) : graph.node!;
	const starts = blockStarts(network, nodes);
	const constants = new Map(graph.initializer!.map(t => [t.name!, t]));
	const ports = new Map([...graph.input!, ...graph.output!].map(port => [port.name!, port]));
	const lastRead = new Map<string, number>();
	for (const [i, node] of nodes.entries()) {
		for (const name of node.input!) if (name) lastRead.set(name, i);
	}
	for (const output of graph.output!) lastRead.set(output.name!, nodes.length);
	// All intermediate edges at the selected cuts are [batch, tokens, channels].
	const port = (name: string): onnx.IValueInfoProto => ports.get(name) ?? {
		name, type: { tensorType: { elemType: 1, shape: { dim: [{ dimValue: 1 }, {}, {}] } } },
	};
	return starts.map((start, index) => {
		const end = starts[index + 1] ?? nodes.length;
		const node = nodes.slice(start, end);
		const produced = new Set(node.flatMap(n => n.output!));
		const used = new Set(node.flatMap(n => n.input!).filter(name => name && !produced.has(name)));
		const inputs = [...used].filter(name => !constants.has(name));
		const outputs = [...produced].filter(name => lastRead.get(name)! >= end);
		const initializer = [...used].filter(name => constants.has(name)).map(name => constants.get(name)!);
		const weights = sliceWeights(initializer);
		const stage = { ...model, graph: { name: network + '_' + index, node, initializer, input: inputs.map(port), output: outputs.map(port) } };
		return { model: proto.onnx.ModelProto.encode(stage).finish(), weights, inputs, lastUse: inputs.filter(name => lastRead.get(name)! < end) };
	});
}
