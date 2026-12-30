import { createSeededRandom } from './local-core';

// Layout ONNX packs each channel as flattened rows of a board-specific grid.
const plane = 64 * 384;
const scales = [[2, 2], [4, 4], [6, 6], [9, 9], [12, 12], [16, 16],
	[4, 8], [8, 4], [7, 14], [14, 7], [11, 20], [20, 11]];
const tokens = 512;
const channels = 128;

// Python's round() picks the even integer at a tie.
function round(value: number): number {
	const n = Math.floor(value);
	return value - n === 0.5 ? n + n % 2 : Math.round(value);
}

// SciPy uniform_filter processes columns before rows. Transpose at each pass
// so even-sized filters keep the same half-pixel offset on both axes.
function box(data: Float32Array, w: number, h: number, rows: number, cols: number, nearest = false): Float32Array {
	function pass(input: Float32Array, width: number, height: number, size: number) {
		const output = new Float32Array(input.length);
		const start = -Math.floor(size / 2);
		for (let x = 0; x < width; x++) {
			const read = (y: number) => {
				if (y < 0 || y >= height) {
					if (!nearest) return 0;
					y = y < 0 ? 0 : height - 1;
				}
				return input[y * width + x];
			};
			let sum = 0;
			for (let j = start; j < start + size; j++) sum += read(j);
			for (let y = 0; y < height; y++) {
				output[x * height + y] = sum / size;
				sum += read(y + start + size) - read(y + start);
			}
		}
		return output;
	}
	return pass(pass(data, w, h, rows), h, w, cols);
}

// Bilinear sampling at pixel centres, replicating the nearest border value.
function resize(data: Float32Array, w: number, h: number, width: number, height: number): Float32Array {
	const out = new Float32Array(width * height);
	for (let y = 0; y < height; y++) {
		const sy = Math.max(0, Math.min(h - 1, (y + 0.5) * h / height - 0.5));
		const top = Math.floor(sy) * w, bottom = Math.min(top + w, (h - 1) * w);
		const dy = sy - Math.floor(sy);
		for (let x = 0; x < width; x++) {
			const sx = Math.max(0, Math.min(w - 1, (x + 0.5) * w / width - 0.5));
			const left = Math.floor(sx), right = Math.min(left + 1, w - 1), dx = sx - left;
			out[y * width + x] = (1 - dy) * ((1 - dx) * data[top + left] + dx * data[top + right])
				+ dy * ((1 - dx) * data[bottom + left] + dx * data[bottom + right]);
		}
	}
	return out;
}

// Exact squared Euclidean distance transform. Each pass builds the lower
// envelope of parabolas centred on a line's pixels, in linear time.
function clearance(mask: Uint8Array, w: number, h: number): Float64Array {
	if (!mask.includes(0)) {
		// scipy.ndimage uses an implicit background point at (0, -1).
		return Float64Array.from(mask, (_, i) => Math.hypot(i % w, Math.floor(i / w) + 1));
	}
	const sites = new Int32Array(Math.max(w, h));
	const edges = new Float64Array(sites.length);
	function pass(data: Float64Array, width: number, height: number) {
		const out = new Float64Array(data.length);
		for (let y = 0; y < height; y++) {
			const row = data.subarray(y * width, (y + 1) * width);
			let last = 0;
			sites[0] = 0;
			edges[0] = -Infinity;
			for (let x = 1; x < width; x++) {
				let edge: number;
				for (;;) {
					const old = sites[last];
					edge = (row[x] - row[old] + x * x - old * old) / (2 * (x - old));
					if (edge > edges[last]) break;
					last--;
				}
				sites[++last] = x;
				edges[last] = edge;
			}
			let p = 0;
			for (let x = 0; x < width; x++) {
				while (p < last && edges[p + 1] < x) p++;
				out[x * height + y] = row[sites[p]] + (x - sites[p]) ** 2;
			}
		}
		return out;
	}
	const far = w * w + h * h;
	const initial = Float64Array.from(mask, bit => bit ? far : 0);
	return pass(pass(initial, w, h), h, w).map(Math.sqrt);
}

export function fluxLayout(mask: Uint8Array, width: number, height: number) {
	if (![width, height].every(d => Number.isInteger(d) && d > 0 && d <= 512) || mask.length !== width * height) {
		throw new Error('FLUX.2 板框蒙版尺寸无效');
	}
	if (!mask.some(Boolean)) throw new Error('板内没有可绘制区域');
	const scale = Math.min(64 / Math.min(width, height), 384 / Math.max(width, height));
	const w = Math.max(1, round(width * scale)), h = Math.max(1, round(height * scale));
	const a = Float32Array.from(mask, value => value ? 1 : 0);
	const size = round(1 / scale);
	const low = resize(size > 1 ? box(a, width, height, size, size, true) : a, width, height, w, h);
	const features = new Float32Array(plane * scales.length);
	scales.forEach(([y, x], i) => features.set(box(low, w, h, 2 * y + 1, 2 * x + 1), i * plane));

	function focus(scores: Float32Array): [number, number] {
		if (scores.length !== plane || !scores.every(Number.isFinite)) throw new Error('FLUX.2 布局评分无效');
		const score = resize(scores, w, h, width, height);
		const dist = clearance(mask, width, height);
		const max = dist.reduce((a, b) => Math.max(a, b), 1);
		let best = -Infinity, index = 0;
		for (let i = 0; i < mask.length; i++) {
			if (!mask[i]) continue;
			const x = i % width, y = Math.floor(i / width);
			const rank = Math.min(1, Math.max(0, score[i])) + dist[i] / max * 0.075
				- 0.12 * ((x / width - 0.5) ** 2 + (y / height - 0.5) ** 2);
			if (rank > best) { best = rank; index = i; }
		}
		return [(index % width + 0.5) / width, (Math.floor(index / width) + 0.5) / height];
	}
	return { features, focus };
}

export function fluxPrompt(subject: string, [x, y]: [number, number], aspect: number): string {
	const horizontal = x < 0.405 ? '左侧约三分之一处' : x > 0.595 ? '右侧约三分之一处' : '中部';
	const vertical = y < 0.395 ? '靠上' : y > 0.605 ? '靠下' : '居中';
	const orientation = aspect > 1.22 ? '横向全景' : aspect < 0.82 ? '竖版' : '方形';
	return `<|im_start|>user\n${orientation}，满版平面装饰插画。${subject.trim()}。`
		+ `主视觉小而集中，位于画面${horizontal}，上下方向${vertical}。`
		+ '四周自然延展的背景纹样，饱满流畅的轮廓，色彩层次鲜明，适合缩小观看。'
		+ '图案延伸到整个画幅边缘，纯画面，无边框，无文字，无水印，无签名。'
		+ '<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n';
}

export function fluxSize(aspect: number): [number, number] {
	const ratio = Math.max(0.33333, Math.min(3, aspect));
	const samples = (r: number) => 64 * round(Math.min(1600, Math.sqrt(884736 * r)) / 64);
	const w = samples(ratio), h = samples(1 / ratio);
	const scale = 512 / Math.max(w, h);
	const size = (pixels: number) => Math.max(64, 16 * round(pixels * scale / 16));
	return [size(w), size(h)];
}

// Qwen rotates paired half-vectors. FLUX interleaves pairs across four axes.
export function fluxText(ids: ArrayLike<number | bigint>, padId: number) {
	const length = Math.min(ids.length, tokens);
	if (!length) throw new Error('FLUX.2 提示词分词失败');
	const input_ids = new BigInt64Array(tokens).fill(BigInt(padId));
	const mask = new Float32Array(tokens * tokens);
	const cos = new Float32Array(tokens * channels), signed_sin = new Float32Array(cos.length);
	for (let i = 0; i < tokens; i++) {
		if (i < length) input_ids[i] = BigInt(ids[i]);
		mask.fill(-1e30, i * tokens + Math.min(i + 1, length), (i + 1) * tokens);
		for (let c = 0; c < 64; c++) {
			const j = i * channels + c, angle = i * 1e6 ** (-c / 64);
			cos[j] = cos[j + 64] = Math.cos(angle);
			signed_sin[j] = -Math.sin(angle);
			signed_sin[j + 64] = -signed_sin[j];
		}
	}
	return { input_ids, mask, cos, signed_sin };
}

export function fluxRotary(h: number, w: number) {
	const count = tokens + h * w;
	const cos = new Float32Array(count * channels), signed_sin = new Float32Array(cos.length);
	for (let i = 0; i < count; i++) {
		const k = i - tokens;
		const axes = k < 0 ? [0, 0, 0, i] : [0, Math.floor(k / w), k % w, 0];
		for (let c = 0; c < 64; c++) {
			const j = i * channels + 2 * c, angle = axes[Math.floor(c / 16)] * 2000 ** (-(c % 16) / 16);
			cos[j] = cos[j + 1] = Math.cos(angle);
			signed_sin[j] = -Math.sin(angle);
			signed_sin[j + 1] = -signed_sin[j];
		}
	}
	return { cos, signed_sin };
}

export function fluxNoise(seed: number, n: number): Float32Array {
	const random = createSeededRandom(seed);
	const latent = new Float32Array(n * channels);
	for (let i = 0; i < latent.length; i += 2) {
		const radius = Math.sqrt(-2 * Math.log(Math.max(Number.EPSILON, random())));
		const angle = 2 * Math.PI * random();
		latent[i] = radius * Math.cos(angle);
		latent[i + 1] = radius * Math.sin(angle);
	}
	return latent;
}

// Dynamic exponential shift for the distilled four-step FlowMatch Euler model.
export function fluxSigmas(n: number): Float32Array {
	const m200 = 0.00016927 * n + 0.45666666;
	const m10 = 8.73809524e-5 * n + 1.89833333;
	const shift = Math.exp(n > 4300 ? m200 : m200 + (4 - 200) * (m200 - m10) / 190);
	const sigmas = new Float32Array(5);
	for (let i = 0; i < 4; i++) sigmas[i] = shift / (shift + 1 / (1 - i / 4) - 1);
	return sigmas;
}

export function fluxTime(sigma: number): Float32Array {
	const data = new Float32Array(256);
	for (let i = 0; i < channels; i++) {
		const f = 1000 * sigma * 1e4 ** (-i / channels);
		data[i] = Math.cos(f);
		data[i + channels] = Math.sin(f);
	}
	return data;
}

export function fluxStep(latent: Float32Array, velocity: Float32Array, sigma: number, nextSigma: number): void {
	if (velocity.length !== latent.length) throw new Error('FLUX.2 去噪输出尺寸无效');
	const dt = Math.fround(nextSigma - sigma);
	for (let i = 0; i < latent.length; i++) {
		latent[i] += Math.fround(dt * velocity[i]);
		if (!Number.isFinite(latent[i])) throw new Error('FLUX.2 去噪输出包含非有限值');
	}
}

export function fluxTranspose(latent: Float32Array): Float32Array {
	const n = latent.length / channels;
	const out = new Float32Array(latent.length);
	for (let i = 0; i < n; i++) {
		for (let c = 0; c < channels; c++) out[c * n + i] = latent[i * channels + c];
	}
	return out;
}
