const LEGACY_KEY = 'easyedaColor.result.v1';

export function getLayer(name) {
  const value = globalThis.EPCB_LayerId?.[name];
  if (value === undefined) throw new Error(`EasyEDA 未提供 EPCB_LayerId.${name}，请升级专业版客户端`);
  return value;
}

export function sideName(side) {
  return side === 'bottom' ? '底层' : '顶层';
}

function silkLayer(side) {
  return getLayer(side === 'bottom' ? 'BOTTOM_SILKSCREEN' : 'TOP_SILKSCREEN');
}

export function easyEdaImagePlacement(sourceBounds) {
  return {x:sourceBounds.minX,y:sourceBounds.maxY,width:sourceBounds.maxX-sourceBounds.minX,height:sourceBounds.maxY-sourceBounds.minY};
}

export async function currentPcbId() {
  return (await globalThis.eda?.dmt_Pcb?.getCurrentPcbInfo?.())?.uuid;
}

async function checkBoard(scene) {
  if (scene.pcbId !== await currentPcbId()) throw new Error('当前 PCB 已切换，请刷新板面');
}

function resultKey(scene) {
  return `easyedaColor.result.v2.${scene.pcbId || 'current'}.${scene.side}`;
}

// Older releases only wrote to the top. Confirm the actual object before
// treating an old ID as ours, since primitive IDs can repeat across boards.
export async function appliedResult(scene) {
  const keys = [resultKey(scene)];
  if (scene.side === 'top') keys.push(LEGACY_KEY);
  for (const key of keys) {
    const saved = globalThis.eda?.sys_Storage?.getExtensionUserConfig(key);
    const record = typeof saved === 'string' ? JSON.parse(saved) : saved;
    if (!record?.primitiveId) continue;
    const object = await eda.pcb_PrimitiveObject.get(record.primitiveId);
    if (!object || object.getState_Layer() !== silkLayer(scene.side)) continue;
    if (record.filename && object.getState_FileName() !== record.filename) continue;
    return { ...record, key };
  }
}

async function removeResult(record, removeKey) {
  if (await eda.pcb_PrimitiveObject.delete(record.primitiveId) === false) throw new Error('未能删除原丝印对象');
  if (removeKey) await eda.sys_Storage.deleteExtensionUserConfig(record.key);
  if (record.artworkCacheId) await globalThis.EdaLocalOnnx?.deleteArtworkImages(record.artworkCacheId);
}

export async function writeSilkscreen(scene, data, metadata, raster) {
  await checkBoard(scene);
  const previous = await appliedResult(scene);
  const key = resultKey(scene);
  const filename = `ai-color-silkscreen-${scene.side}-${Date.now()}.png`;
  const { x, y, width, height } = easyEdaImagePlacement(scene.sourceBounds);
  const layer = silkLayer(scene.side);
  const artworkCacheId = raster ? crypto.randomUUID() : undefined;
  let primitiveId;
  try {
    if (raster) await globalThis.EdaLocalOnnx.saveArtworkImages(artworkCacheId, raster.rawDataUrl, raster.processedDataUrl);
    const object = await eda.pcb_PrimitiveObject.create(layer, x, y, data, width, height, 0, scene.side === 'bottom', filename, true);
    if (!object) throw new Error('EasyEDA 未创建 PrimitiveObject');
    primitiveId = object.getState_PrimitiveId();
    const record = { ...metadata, primitiveId, filename, artworkCacheId };
    if (raster) record.artwork = { ...record.artwork, cacheId:artworkCacheId };
    if (await eda.sys_Storage.setExtensionUserConfig(key, record) === false) throw new Error('无法保存写回记录');
  } catch (error) {
    if (primitiveId) await eda.pcb_PrimitiveObject.delete(primitiveId);
    if (artworkCacheId) await globalThis.EdaLocalOnnx?.deleteArtworkImages(artworkCacheId);
    throw error;
  }
  if (previous) {
    try {
      await removeResult(previous, previous.key !== key);
    } catch (error) {
      return { filename, warning: `原记录未完全清理，${error.message}` };
    }
  }
  return { filename };
}

export async function undoSilkscreen(scene) {
  await checkBoard(scene);
  const previous = await appliedResult(scene);
  if (!previous) return false;
  await removeResult(previous, true);
  return true;
}
