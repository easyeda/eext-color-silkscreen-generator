import { Tokenizer } from '@huggingface/tokenizers';
import * as ort from 'onnxruntime-web/all';
import { fluxWeightReader, splitFluxGraph } from './flux-graph';
import type { FluxStage, Network } from './flux-graph';
import { fluxLayout, fluxNoise, fluxPrompt, fluxRotary, fluxSigmas, fluxSize, fluxStep, fluxText, fluxTime, fluxTranspose } from './flux-math';
import { decodeVaeTensor } from './local-core';

export interface FluxInput {
	prompt: string;
	seed: number;
	mask: Uint8Array;
	width: number;
	height: number;
}

type ReadFile = (path: string) => Promise<Response>;
type Backend = 'wasm' | 'webgpu';
type Tensors = Record<string, ort.Tensor>;

function floats(data: Float32Array, dims: number[]): ort.Tensor {
	return new ort.Tensor('float32', data, dims);
}

function rotary({ cos, signed_sin }: ReturnType<typeof fluxRotary>) {
	const dims = [1, 1, cos.length / 128, 128];
	return { cos: floats(cos, dims), signed_sin: floats(signed_sin, dims) };
}

function checkTensor(value: ort.Tensor, dims?: number[]): Float32Array {
	if (value?.type !== 'float32' || (dims && value.dims.join() !== dims.join())) throw new Error('FLUX.2 输出张量格式不符');
	const data = value.data as Float32Array;
	if (!data.every(Number.isFinite)) throw new Error('FLUX.2 输出异常，请尝试 WASM / CPU');
	return data;
}

// Session outputs are copied to CPU tensors by ORT Web. Keep only the
// activations required downstream and release each session before the next.
async function execute(model: Uint8Array, feeds: Tensors, backend: Backend, externalData?: ort.InferenceSession.SessionOptions['externalData']) {
	const session = await ort.InferenceSession.create(model, {
		executionProviders: backend === 'webgpu' ? ['webgpu', 'wasm'] : ['wasm'],
		externalData,
		// Folding the FP16 weights would allocate persistent FP32 copies.
		graphOptimizationLevel: externalData ? 'disabled' : 'all',
		enableCpuMemArena: false, enableMemPattern: false,
		extra: { session: { disable_prepacking: '1' } },
	});
	try {
		return await session.run(feeds);
	}
	finally {
		await session.release();
	}
}

async function runStages(network: Network, stages: FluxStage[], tensors: Tensors, read: ReadFile, backend: Backend, progress: (part: string) => void) {
	const readWeights = fluxWeightReader(path => read(network + '/' + path));
	for (const [i, stage] of stages.entries()) {
		progress(`${i + 1}/${stages.length}`);
		const externalData = [];
		for (const range of stage.weights) externalData.push(await readWeights(range));
		const feeds = Object.fromEntries(stage.inputs.map(name => [name, tensors[name]]));
		// Keep the 778 MB embedding table off the GPU.
		const provider = network === 'text_encoder' && i === 0 ? 'wasm' : backend;
		const outputs = await execute(stage.model, feeds, provider, externalData);
		if (provider === 'webgpu') {
			for (const output of Object.values(outputs)) checkTensor(output);
		}
		Object.assign(tensors, outputs);
		for (const name of stage.lastUse) {
			tensors[name].dispose();
			delete tensors[name];
		}
	}
	return tensors;
}

export async function runFlux(input: FluxInput, read: ReadFile, backend: Backend, progress: (message: string, current?: number, total?: number) => void) {
	if (!input.prompt?.trim()) throw new Error('请填写主题提示');
	const bytes = async (path: string) => new Uint8Array(await (await read(path)).arrayBuffer());
	progress('FLUX.2 分析 PCB 可绘制区域…');
	const layout = fluxLayout(input.mask, input.width, input.height);
	const features = floats(layout.features, [1, 12, 64, 384]);
	const { scores } = await execute(await bytes('models/layout.onnx'), { features }, 'wasm');
	const focus = layout.focus(checkTensor(scores, [1, 1, 64, 384]));
	features.dispose();
	scores.dispose();

	progress('FLUX.2 加载 Qwen 分词器…');
	const aspect = input.width / input.height;
	const tokenizer = new Tokenizer(await (await read('tokenizer/tokenizer.json')).json(), {});
	const padId = tokenizer.token_to_id('<|endoftext|>');
	if (padId === undefined) throw new Error('FLUX.2 分词器缺少填充符');
	const { ids } = tokenizer.encode(fluxPrompt(input.prompt, focus, aspect), { add_special_tokens: false });
	const text = fluxText(ids, padId);
	const encoder = splitFluxGraph('text_encoder', await bytes('text_encoder/model.onnx'));
	const transformer = splitFluxGraph('transformer', await bytes('transformer/model.onnx'), backend === 'webgpu');
	const [width, height] = fluxSize(aspect);
	const h = height / 16, w = width / 16, n = h * w;
	const sigmas = fluxSigmas(n);
	const steps = sigmas.length - 1;
	const total = encoder.length + steps * transformer.length + 1;
	let current = 0;
	const stageProgress = (label: string) => (part: string) => {
		progress(`FLUX.2 ${label} · ${part}（${backend}）`, current++, total);
	};
	const encoded = await runStages('text_encoder', encoder, {
		input_ids: new ort.Tensor('int64', text.input_ids, [1, 512]),
		mask: floats(text.mask, [1, 1, 512, 512]),
		...rotary(text),
	}, read, backend, stageProgress('文本编码'));
	const embeddings = checkTensor(encoded.prompt_embeds, [1, 512, 7680]);
	encoded.prompt_embeds.dispose();

	const positions = fluxRotary(h, w);
	const latent = fluxNoise(input.seed, n);
	for (let i = 0; i < steps; i++) {
		const { velocity } = await runStages('transformer', transformer, {
			latent: floats(latent, [1, n, 128]),
			time_embedding: floats(fluxTime(sigmas[i]), [1, 1, 256]),
			prompt_embeds: floats(embeddings, [1, 512, 7680]),
			...rotary(positions),
		}, read, backend, stageProgress(`去噪 ${i + 1}/${steps}`));
		fluxStep(latent, checkTensor(velocity, [1, n, 128]), sigmas[i], sigmas[i + 1]);
		velocity.dispose();
	}

	progress('FLUX.2 VAE 解码…', current, total);
	const sample = floats(fluxTranspose(latent), [1, 128, h, w]);
	const [image] = Object.values(await execute(await bytes('vae_decoder/model.onnx'), { latent: sample }, 'wasm'));
	const pixels = checkTensor(image, [1, 3, height, width]);
	const { rgba } = decodeVaeTensor(pixels, image.dims, 'declared');
	image.dispose();
	sample.dispose();
	return { rgba, width, height, seed: input.seed, steps, backend, focus };
}
