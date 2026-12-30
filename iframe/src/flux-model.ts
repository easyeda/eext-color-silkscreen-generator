import type { LocalModelManifest, ModelFile } from './local-core';

// Only the browser inference assets from the pinned Hugging Face LFS tree.
export const FLUX_MODEL_MANIFEST: LocalModelManifest = {
	schemaVersion: 1,
	id: 'flux2-klein-4b-silkscreen-1bec229',
	pipeline: 'flux',
	displayName: 'FLUX.2 Klein 4B PCB 丝印 ONNX',
	repository: 'JasonYANG170/FLUX.2-klein-4B-EDA-Silkscreen-ONNX',
	revision: '1bec229810ece903e51548aed0724b7f2b9308ea',
	license: 'apache-2.0',
	resolution: 512,
	dtype: 'fp16',
	files: [
		{ path: 'models/layout.onnx', size: 1048, sha256: '2b35d3c022aa433c14f18f6e3366b4669fa8f3480db01d56de9078049eadcb9b' },
		{ path: 'text_encoder/model.onnx', size: 707877, sha256: '83a4f7ff2396d9ed732e4029c320146f6e66df0bffb886fbffc854cc678eae5d' },
		{ path: 'text_encoder/weights-01.bin', size: 1485701120, sha256: '619163c60b98b2a8000f616beace670eb7183589990b90cdcc1a6914b771eda1' },
		{ path: 'text_encoder/weights-02.bin', size: 1462763520, sha256: '8cc8532092d5f44886b01e7962e93d2b6f04df8b8a757daa685c169769fdf6cc' },
		{ path: 'text_encoder/weights-03.bin', size: 1494220800, sha256: '1f1ca929a76e37eeae39f0e227aa70727d286b90804263e42f8868c85cd41d00' },
		{ path: 'text_encoder/weights-04.bin', size: 1483735040, sha256: '83b18c67379d3066392443ac8672d2c2ce38233010ca56e6443d3783e32034cb' },
		{ path: 'text_encoder/weights-05.bin', size: 301465600, sha256: 'c73881b7c853ad0adf27c788848286f236f0a67dcb07762e700f02cdddb15ab9' },
		{ path: 'tokenizer/tokenizer.json', size: 11422654, sha256: 'aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4' },
		{ path: 'transformer/model.onnx', size: 209099, sha256: '6feab54d932b8c668e62049e9a1d3e3c4c6b93e81eef4de9a4298e6dfb944f78' },
		{ path: 'transformer/weights-01.bin', size: 1465122816, sha256: 'f7eb5172bc162b5ad3c99e3f5d93265b8b0794457bcad9bae7c05c6c7b120cd3' },
		{ path: 'transformer/weights-02.bin', size: 1340080128, sha256: 'e40bdb633f225f68d4d52bed0eb6ccf4934ddf60d23448cec141c64e7d267e56' },
		{ path: 'transformer/weights-03.bin', size: 1472200704, sha256: 'ff7c5506abad1f3fb06aed4c83927ef2a0a8b7f5b2dbbac289780c812b448979' },
		{ path: 'transformer/weights-04.bin', size: 1472200704, sha256: '58682f5f18d4740eeee785685dba04fb6b8fb26d8cffa9fc5bc4224ee3086a44' },
		{ path: 'transformer/weights-05.bin', size: 1472200704, sha256: '11c25f77a7ffb73bb2d02e766082de015221a24f7ba575f8389389032a33c1fa' },
		{ path: 'transformer/weights-06.bin', size: 529268736, sha256: 'fd9bbf09425cba6ad54e1abacacd3eabcabfdc474a9b090caa48d0db9b76df3c' },
		{ path: 'vae_decoder/model.onnx', size: 198602673, sha256: '105aa837c7f94074736e092515476db41c62cfa54a39706b80e31680326f963d' },
	],
};

// The importer has already removed the selected directory's common root.
// tokenizer.json and the VAE alone cannot distinguish FLUX from SD.
export function fluxImportFiles(paths: string[]): ModelFile[] | undefined {
	const present = new Set(paths);
	if (!paths.some(path => path === 'models/layout.onnx' || path === 'transformer/model.onnx' || /^(text_encoder|transformer)\/weights-\d+\.bin$/.test(path))) return undefined;
	const required = FLUX_MODEL_MANIFEST.files;
	const missing = required.filter(file => !present.has(file.path));
	if (missing.length) throw new Error(`FLUX.2 模型目录不完整，缺少 ${missing.map(file => file.path).join(', ')}`);
	return required;
}

// Imported copies have their own cache ID. The model and every file must
// still match the built-in preset, including after a worker/cache round-trip.
export function validateFluxManifest(manifest: LocalModelManifest): LocalModelManifest {
	const pinned = FLUX_MODEL_MANIFEST;
	const imported = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(manifest.id);
	if ((!imported && manifest.id !== pinned.id) || manifest.pipeline !== 'flux' || manifest.dtype !== pinned.dtype || manifest.repository !== pinned.repository
		|| manifest.revision !== pinned.revision || manifest.baseUrl !== undefined || manifest.files.length !== pinned.files.length) {
		throw new Error('FLUX.2 仅支持内置版本的模型清单');
	}
	for (const expected of pinned.files) {
		const file = manifest.files.find(entry => entry.path === expected.path);
		if (!file || file.size !== expected.size || file.sha256 !== expected.sha256) throw new Error(`FLUX.2 模型清单校验失败，文件 ${expected.path} 与内置版本不符`);
	}
	return { ...pinned, id: manifest.id };
}
