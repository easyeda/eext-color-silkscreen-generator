"use strict";
(() => {
  // iframe/settings.mjs
  var SETTINGS_DEFAULTS = {
    silkscreenSide: "top",
    artworkStyle: "ai",
    circuitSeed: "12345",
    circuitDensity: "140",
    circuitLineWidth: "1.8",
    circuitClearance: "4",
    localModelPreset: "inpainting",
    customModelUrl: "",
    mirrorPreset: "huggingface",
    cloudModelSource: "llm",
    imageApiUrl: "",
    imageModel: "",
    imageApiKey: "",
    imageSize: "1024x1024"
  };
  function mirrorAddress(preset, custom) {
    return preset === "huggingface" ? "https://huggingface.co" : preset === "hf-mirror" ? "https://hf-mirror.com" : custom.trim().replace(/\/+$/, "");
  }
  function isFluxPreset(config) {
    return config.localModelSource === "imported" ? config.importedPipeline === "flux" : config.localModelPreset === "flux";
  }
  function settingsVisibility(config) {
    const remote = config.localModelSource !== "imported";
    const flux = isFluxPreset(config);
    return {
      remote,
      flux,
      imported: !remote,
      customModel: remote && config.localModelPreset === "custom",
      customMirror: remote && config.mirrorPreset === "custom",
      llm: config.cloudModelSource !== "image",
      image: config.cloudModelSource === "image",
      bbox: !remote || config.localModelPreset !== "standard"
    };
  }
  function loadExtraSettings(saved, $2) {
    const values = { ...SETTINGS_DEFAULTS, ...saved };
    if (values.silkscreenSide !== "bottom") values.silkscreenSide = "top";
    if (!saved.mirrorPreset && saved.modelMirror) values.mirrorPreset = saved.modelMirror.replace(/\/+$/, "") === "https://huggingface.co" ? "huggingface" : saved.modelMirror.replace(/\/+$/, "") === "https://hf-mirror.com" ? "hf-mirror" : "custom";
    for (const key of Object.keys(SETTINGS_DEFAULTS)) $2(key).value = values[key];
    if (saved.customMirrorAddress) $2("modelMirror").value = saved.customMirrorAddress;
  }
  function readExtraSettings($2) {
    return {
      ...Object.fromEntries(Object.keys(SETTINGS_DEFAULTS).map((key) => [key, $2(key).value])),
      customMirrorAddress: $2("modelMirror").value || "",
      importedPipeline: $2("importedModel").selectedOptions[0]?.dataset.pipeline
    };
  }
  function syncSettings(config, $2) {
    const visible = settingsVisibility(config);
    const circuit = config.artworkStyle === "rainbow-circuit";
    $2("circuitSettings").hidden = !circuit;
    $2("engineSelector").hidden = circuit;
    $2("themePromptLabel").hidden = circuit;
    $2("localSettings").hidden = circuit || config.engine !== "local";
    $2("cloudSettings").hidden = circuit || config.engine !== "cloud";
    for (const [id, show] of Object.entries({
      remoteModelSettings: visible.remote,
      importedModelSettings: visible.imported,
      customModelLabel: visible.customModel,
      customMirrorLabel: visible.customMirror,
      fluxSettings: visible.flux,
      diffusionSettings: !visible.flux,
      cloudLlmSettings: visible.llm,
      cloudImageSettings: visible.image,
      avoidKeepoutsLabel: visible.bbox && !visible.flux,
      rasterProcessingSettings: !circuit && (config.engine === "local" ? !visible.flux : visible.image)
    })) $2(id).hidden = !show;
    $2("avoidKeepouts").disabled = !visible.bbox;
  }

  // iframe/flux.mjs
  var SIZE = 512;
  function fluxMask({ mask, mapping }) {
    const width = Math.max(1, Math.round(mapping.drawWidth));
    const height = Math.max(1, Math.round(mapping.drawHeight));
    const x = Math.round(mapping.offsetX), y = Math.round(mapping.offsetY);
    const cropped = new Uint8Array(width * height);
    for (let row = 0; row < height; row++) {
      const start = (y + row) * SIZE + x;
      cropped.set(mask.subarray(start, start + width), row * width);
    }
    if (!cropped.some(Boolean)) throw new Error("\u677F\u5185\u6CA1\u6709\u53EF\u7ED8\u5236\u533A\u57DF");
    return { width, height, mask: cropped };
  }
  function applyFluxMask(rawRgba, mask) {
    const rgba = rawRgba.slice();
    for (let i = 0; i < mask.length; i++) rgba[i * 4 + 3] &= mask[i];
    return rgba;
  }
  function fluxRaster(result, output, manifest) {
    const image = document.createElement("canvas");
    image.width = result.width;
    image.height = result.height;
    image.getContext("2d").putImageData(new ImageData(result.rgba, image.width, image.height), 0, 0);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext("2d");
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
      kind: "raster",
      title: "FLUX.2 Klein 4B",
      rawDataUrl,
      rawRgba,
      mask,
      mapping,
      processedDataUrl: canvas.toDataURL(),
      avoidKeepouts: true,
      seed: result.seed,
      steps: result.steps,
      backend: result.backend,
      scheduler: "Euler",
      processing: { focus: result.focus, fullColor: true },
      model: { id: manifest.id, revision: manifest.revision, source: "flux" }
    };
  }

  // iframe/regions.mjs
  function regionPoints(region) {
    return Array.isArray(region?.points) && region.points.length >= 3 ? region.points : [
      { x: region.minX, y: region.minY },
      { x: region.maxX, y: region.minY },
      { x: region.maxX, y: region.maxY },
      { x: region.minX, y: region.maxY }
    ];
  }
  function pointsBounds(points) {
    return { minX: Math.min(...points.map((p) => p.x)), minY: Math.min(...points.map((p) => p.y)), maxX: Math.max(...points.map((p) => p.x)), maxY: Math.max(...points.map((p) => p.y)) };
  }
  function pointInRegion(point, region, padding = 0) {
    const points = regionPoints(region);
    let inside = false, minDistance = Infinity;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const a = points[j], b = points[i];
      if (a.y > point.y !== b.y > point.y && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
      const dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
      const t = length2 ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2)) : 0;
      minDistance = Math.min(minDistance, Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy)));
    }
    return inside || minDistance <= padding;
  }
  function componentRegion(fullBox, pinPoints, category, origin, rotation = 0) {
    const angle = (Number(rotation) % 360 + 360) % 360, axisDistance = Math.min(angle % 90, 90 - angle % 90);
    if (axisDistance < 0.01 || !origin || !Number.isFinite(origin.x) || !Number.isFinite(origin.y) || pinPoints.length < 2) return { ...fullBox, rotation: angle };
    const radians = angle * Math.PI / 180, c = Math.cos(radians), s = Math.sin(radians);
    const local = pinPoints.map((p) => ({ x: (p.x - origin.x) * c + (p.y - origin.y) * s, y: -(p.x - origin.x) * s + (p.y - origin.y) * c }));
    const localBounds = pointsBounds(local), span = Math.max(localBounds.maxX - localBounds.minX, localBounds.maxY - localBounds.minY);
    if (span < 1) return { ...fullBox, rotation: angle };
    const margin = Math.max(8, Math.min(40, span * (category === "connector" ? 0.1 : 0.06)));
    const corners3 = [
      { x: localBounds.minX - margin, y: localBounds.minY - margin },
      { x: localBounds.maxX + margin, y: localBounds.minY - margin },
      { x: localBounds.maxX + margin, y: localBounds.maxY + margin },
      { x: localBounds.minX - margin, y: localBounds.maxY + margin }
    ].map((p) => ({ x: origin.x + p.x * c - p.y * s, y: origin.y + p.x * s + p.y * c }));
    return { ...fullBox, ...pointsBounds(corners3), points: corners3, rotation: angle };
  }
  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }
  function fitRegion(region, { minX, minY, maxX, maxY }) {
    const result = { ...region, minX, minY, maxX, maxY };
    if (region.points?.length) {
      const map = (value, from, to, start, end) => {
        if (from === start && to === end) return value;
        if (from === to) return (start + end) / 2;
        return start + (value - from) / (to - from) * (end - start);
      };
      result.points = region.points.map((p) => ({
        ...p,
        x: map(p.x, region.minX, region.maxX, minX, maxX),
        y: map(p.y, region.minY, region.maxY, minY, maxY)
      }));
    }
    return result;
  }
  function dragRegion(region, handle, dx, dy, viewBox, minSize = 1) {
    function axis(low, high, delta, limit, start, end) {
      if (!delta) return [low, high];
      if (handle === "move") {
        const shift = clamp(delta, Math.min(0, -low), Math.max(0, limit - high));
        return [low + shift, high + shift];
      }
      const size = Math.min(high - low, Math.max(0, minSize));
      const moved = (edge) => clamp(edge + delta, Math.min(0, edge), Math.max(limit, edge));
      if (handle.includes(start)) return [Math.min(moved(low), high - size), high];
      if (handle.includes(end)) return [low, Math.max(moved(high), low + size)];
      return [low, high];
    }
    const [minX, maxX] = axis(region.minX, region.maxX, dx, viewBox.width, "w", "e");
    const [minY, maxY] = axis(region.minY, region.maxY, dy, viewBox.height, "n", "s");
    return fitRegion(region, { minX, minY, maxX, maxY });
  }
  function drawRegion(start, end, { width, height }) {
    return {
      minX: clamp(Math.min(start.x, end.x), 0, width),
      minY: clamp(Math.min(start.y, end.y), 0, height),
      maxX: clamp(Math.max(start.x, end.x), 0, width),
      maxY: clamp(Math.max(start.y, end.y), 0, height)
    };
  }
  var corners = ["nw", "ne", "se", "sw"];
  function dragOutline(region, handle, dx, dy, viewBox, minSize = 1) {
    if (handle === "move" || region.points?.length !== 4) {
      return dragRegion(region, handle, dx, dy, viewBox, minSize);
    }
    const [a, b, , d] = region.points;
    const u = { x: b.x - a.x, y: b.y - a.y };
    const v = { x: d.x - a.x, y: d.y - a.y };
    const det = u.x * v.y - u.y * v.x;
    if (Math.abs(det) < 1e-10) return fitRegion(region, region);
    const corner = region.points[corners.indexOf(handle)];
    if (corner) {
      dx = clamp(dx, Math.min(0, -corner.x), Math.max(0, viewBox.width - corner.x));
      dy = clamp(dy, Math.min(0, -corner.y), Math.max(0, viewBox.height - corner.y));
    }
    function travel(point, x, y) {
      const fraction = (p, delta, limit) => delta > 0 ? (limit - p) / delta : delta < 0 ? -p / delta : 1;
      return Math.max(0, Math.min(1, fraction(point.x, x, viewBox.width), fraction(point.y, y, viewBox.height)));
    }
    function shift(axis, amount, start, end) {
      const side = handle.includes(start) ? start : handle.includes(end) ? end : "";
      if (!side) return { side, x: 0, y: 0 };
      const shrink = clamp(1 - minSize / Math.hypot(axis.x, axis.y), 0, 1);
      const scale = side === start ? Math.min(shrink, amount) : Math.max(-shrink, amount);
      const x = axis.x * scale, y = axis.y * scale;
      let t2 = 1;
      region.points.forEach((point, i) => {
        if (point !== corner && corners[i].includes(side)) t2 = Math.min(t2, travel(point, x, y));
      });
      return { side, x: t2 * x, y: t2 * y };
    }
    const horizontal = shift(u, (dx * v.y - dy * v.x) / det, "w", "e");
    const vertical = shift(v, (u.x * dy - u.y * dx) / det, "n", "s");
    const t = corner ? travel(corner, horizontal.x + vertical.x, horizontal.y + vertical.y) : 1;
    const points = region.points.map((point, i) => {
      const next = { ...point };
      for (const delta of [horizontal, vertical]) {
        if (!delta.side || !corners[i].includes(delta.side)) continue;
        next.x += t * delta.x;
        next.y += t * delta.y;
      }
      next.x = clamp(next.x, Math.min(0, point.x), Math.max(viewBox.width, point.x));
      next.y = clamp(next.y, Math.min(0, point.y), Math.max(viewBox.height, point.y));
      return next;
    });
    return { ...region, points, ...pointsBounds(points) };
  }

  // iframe/silkscreen.mjs
  var LEGACY_KEY = "easyedaColor.result.v1";
  function getLayer(name) {
    const value = globalThis.EPCB_LayerId?.[name];
    if (value === void 0) throw new Error(`EasyEDA \u672A\u63D0\u4F9B EPCB_LayerId.${name}\uFF0C\u8BF7\u5347\u7EA7\u4E13\u4E1A\u7248\u5BA2\u6237\u7AEF`);
    return value;
  }
  function sideName(side) {
    return side === "bottom" ? "\u5E95\u5C42" : "\u9876\u5C42";
  }
  function silkLayer(side) {
    return getLayer(side === "bottom" ? "BOTTOM_SILKSCREEN" : "TOP_SILKSCREEN");
  }
  function easyEdaImagePlacement(sourceBounds) {
    return { x: sourceBounds.minX, y: sourceBounds.maxY, width: sourceBounds.maxX - sourceBounds.minX, height: sourceBounds.maxY - sourceBounds.minY };
  }
  async function currentPcbId() {
    return (await globalThis.eda?.dmt_Pcb?.getCurrentPcbInfo?.())?.uuid;
  }
  async function checkBoard(scene) {
    if (scene.pcbId !== await currentPcbId()) throw new Error("\u5F53\u524D PCB \u5DF2\u5207\u6362\uFF0C\u8BF7\u5237\u65B0\u677F\u9762");
  }
  function resultKey(scene) {
    return `easyedaColor.result.v2.${scene.pcbId || "current"}.${scene.side}`;
  }
  async function appliedResult(scene) {
    const keys = [resultKey(scene)];
    if (scene.side === "top") keys.push(LEGACY_KEY);
    for (const key of keys) {
      const saved = globalThis.eda?.sys_Storage?.getExtensionUserConfig(key);
      const record = typeof saved === "string" ? JSON.parse(saved) : saved;
      if (!record?.primitiveId) continue;
      const object = await eda.pcb_PrimitiveObject.get(record.primitiveId);
      if (!object || object.getState_Layer() !== silkLayer(scene.side)) continue;
      if (record.filename && object.getState_FileName() !== record.filename) continue;
      return { ...record, key };
    }
  }
  async function removeResult(record, removeKey) {
    if (await eda.pcb_PrimitiveObject.delete(record.primitiveId) === false) throw new Error("\u672A\u80FD\u5220\u9664\u539F\u4E1D\u5370\u5BF9\u8C61");
    if (removeKey) await eda.sys_Storage.deleteExtensionUserConfig(record.key);
    if (record.artworkCacheId) await globalThis.EdaLocalOnnx?.deleteArtworkImages(record.artworkCacheId);
  }
  async function writeSilkscreen(scene, data, metadata, raster) {
    await checkBoard(scene);
    const previous = await appliedResult(scene);
    const key = resultKey(scene);
    const filename = `ai-color-silkscreen-${scene.side}-${Date.now()}.png`;
    const { x, y, width, height } = easyEdaImagePlacement(scene.sourceBounds);
    const layer = silkLayer(scene.side);
    const artworkCacheId = raster ? crypto.randomUUID() : void 0;
    let primitiveId;
    try {
      if (raster) await globalThis.EdaLocalOnnx.saveArtworkImages(artworkCacheId, raster.rawDataUrl, raster.processedDataUrl);
      const object = await eda.pcb_PrimitiveObject.create(layer, x, y, data, width, height, 0, scene.side === "bottom", filename, true);
      if (!object) throw new Error("EasyEDA \u672A\u521B\u5EFA PrimitiveObject");
      primitiveId = object.getState_PrimitiveId();
      const record = { ...metadata, primitiveId, filename, artworkCacheId };
      if (raster) record.artwork = { ...record.artwork, cacheId: artworkCacheId };
      if (await eda.sys_Storage.setExtensionUserConfig(key, record) === false) throw new Error("\u65E0\u6CD5\u4FDD\u5B58\u5199\u56DE\u8BB0\u5F55");
    } catch (error) {
      if (primitiveId) await eda.pcb_PrimitiveObject.delete(primitiveId);
      if (artworkCacheId) await globalThis.EdaLocalOnnx?.deleteArtworkImages(artworkCacheId);
      throw error;
    }
    if (previous) {
      try {
        await removeResult(previous, previous.key !== key);
      } catch (error) {
        return { filename, warning: `\u539F\u8BB0\u5F55\u672A\u5B8C\u5168\u6E05\u7406\uFF0C${error.message}` };
      }
    }
    return { filename };
  }
  async function undoSilkscreen(scene) {
    await checkBoard(scene);
    const previous = await appliedResult(scene);
    if (!previous) return false;
    await removeResult(previous, true);
    return true;
  }

  // iframe/keepout-editor.mjs
  var corners2 = ["nw", "ne", "se", "sw"];
  var edges = ["n", "e", "s", "w"];
  var coords = (region) => regionPoints(region).map((p) => p.x + "," + p.y).join(" ");
  var distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  var sameBounds = (a, b) => ["minX", "minY", "maxX", "maxY"].every((k) => Math.abs(a[k] - b[k]) < 1e-7);
  var nameOf = (r) => r.designator || r.name || r.id;
  function handleAt(region, point, tolerance) {
    const points = regionPoints(region);
    let nearest = "move", best = tolerance;
    for (let i = 0; i < 4; i++) {
      const d = distance(points[i], point);
      if (d < best) {
        nearest = corners2[i];
        best = d;
      }
    }
    if (nearest !== "move") return nearest;
    for (let i = 0; i < 4; i++) {
      const a = points[i], b = points[(i + 1) % 4], dx = b.x - a.x, dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      const d = distance(point, { x: a.x + t * dx, y: a.y + t * dy });
      if (d < best) {
        nearest = edges[i];
        best = d;
      }
    }
    return nearest;
  }
  function cursorFor(region, handle) {
    if (handle === "move") return "move";
    const pts = regionPoints(region), i = corners2.indexOf(handle), j = edges.indexOf(handle);
    const p = i >= 0 ? pts[i] : pts[j], q = i >= 0 ? pts[(i + 2) % 4] : pts[(j + 1) % 4];
    const angle = Math.atan2(q.y - p.y, q.x - p.x) + (i < 0 ? Math.PI / 2 : 0);
    return ["ew", "nwse", "ns", "nesw"][(Math.round(angle * 4 / Math.PI) + 4) % 4] + "-resize";
  }
  function bindKeepoutEditor({ $: $2, el: el2, state: state2, render: render2, fit: fit2, update, status: status2 }) {
    const stage = $2("stage"), select = $2("keepoutSelect");
    const fields = ["keepoutX", "keepoutY", "keepoutWidth", "keepoutHeight"].map($2);
    const undo = [], redo = [];
    let active = false, drawing = false, selected = "", initial, drag, overlay;
    let hitRegions = /* @__PURE__ */ new Map();
    const regions = () => state2.scene.keepouts;
    const defaults = () => state2.scene.originalKeepouts;
    const current = () => regions().find((r) => r.id === selected);
    const original = () => defaults().find((r) => r.id === selected);
    const unitsPerMm = () => state2.scene.transform.sx / 0.0254;
    const snapshot = () => ({ regions: regions(), selected });
    function start() {
      if (!state2.scene || state2.boardBusy || state2.localBusy) return;
      initial = regions();
      selected = "";
      active = true;
      undo.length = redo.length = 0;
      $2("keepoutTitle").textContent = sideName(state2.scene.side) + "\u907F\u8BA9\u533A";
      $2("generatorSettings").hidden = true;
      $2("keepoutPanel").hidden = false;
      $2("keepoutTools").hidden = false;
      $2("keepoutSummary").hidden = true;
      $2("editKeepoutsBtn").textContent = "\u5B8C\u6210\u7F16\u8F91";
      $2("editKeepoutsBtn").setAttribute("aria-pressed", "true");
      stage.classList.add("editing");
      status2("\u62D6\u52A8\u8F6E\u5ED3\u8C03\u6574\u5C3A\u5BF8\uFF0C\u62D6\u52A8\u5185\u90E8\u79FB\u52A8\uFF0C\u9009\u4E2D\u540E\u53EF\u5220\u9664");
      render2();
    }
    function finish(cancel = false) {
      if (!active) return;
      cancelDrag();
      setDrawing(false);
      active = false;
      stage.classList.remove("editing");
      $2("generatorSettings").hidden = false;
      $2("keepoutPanel").hidden = true;
      $2("keepoutTools").hidden = true;
      $2("keepoutSummary").hidden = false;
      $2("editKeepoutsBtn").textContent = "\u7F16\u8F91\u907F\u8BA9\u533A";
      $2("editKeepoutsBtn").setAttribute("aria-pressed", "false");
      $2("removeKeepoutBtn").disabled = true;
      if (cancel && initial !== regions()) update(initial);
      else render2();
      undo.length = redo.length = 0;
      initial = void 0;
      status2(cancel ? "\u5DF2\u53D6\u6D88\u672C\u6B21\u907F\u8BA9\u533A\u7F16\u8F91" : "\u5DF2\u5B8C\u6210\u907F\u8BA9\u533A\u7F16\u8F91");
    }
    function setDrawing(value) {
      drawing = value;
      stage.classList.toggle("drawing", value);
      $2("drawKeepoutBtn").setAttribute("aria-pressed", String(value));
      if (active) paintSelection(current());
    }
    function commit(next, id = selected) {
      undo.push(snapshot());
      if (undo.length > 50) undo.shift();
      redo.length = 0;
      selected = id;
      update(next);
    }
    function travel(from, to) {
      if (!from.length || drag) return;
      to.push(snapshot());
      const target = from.pop();
      selected = target.selected;
      update(target.regions);
    }
    function replace(region) {
      if (sameBounds(current(), region)) return syncPanel();
      commit(regions().map((r) => r.id === selected ? { ...region, manual: true } : r));
    }
    function remove() {
      if (!current()) return;
      const name = nameOf(current());
      commit(regions().filter((r) => r.id !== selected), original() ? selected : "");
      status2(`\u5DF2\u5220\u9664 ${name} \u7684\u907F\u8BA9\u533A\uFF0C\u710A\u76D8\u548C\u5B54\u69FD\u4ECD\u4FDD\u7559\u907F\u8BA9`);
    }
    function restore() {
      const base = original();
      if (!base) return;
      const next = regions().filter((r) => r.id !== selected);
      next.splice(defaults().indexOf(base), 0, base);
      commit(next);
    }
    function syncFields(region) {
      if (!region) return;
      const values = [region.minX, region.minY, region.maxX - region.minX, region.maxY - region.minY];
      fields.forEach((field, i) => {
        field.value = Number((values[i] / unitsPerMm()).toFixed(3));
      });
    }
    function syncPanel() {
      const byId = new Map(regions().map((r) => [r.id, r]));
      const items = [...defaults(), ...regions().filter((r) => r.type === "manual")];
      select.replaceChildren(new Option("\u9009\u62E9\u533A\u57DF\u6216\u5728\u677F\u9762\u6846\u9009", ""), ...items.map((base2) => {
        const r = byId.get(base2.id);
        const suffix = !r ? " \xB7 \u5DF2\u5220\u9664" : r.manual && r.type !== "manual" ? " \xB7 \u5DF2\u8C03\u6574" : "";
        return new Option(nameOf(base2) + suffix, base2.id);
      }));
      select.value = selected;
      const region = current(), base = original();
      $2("keepoutFields").hidden = !region;
      $2("removeKeepoutBtn").disabled = !region;
      $2("restoreKeepoutBtn").hidden = !base;
      $2("restoreKeepoutBtn").disabled = region === base;
      $2("undoKeepoutBtn").disabled = !undo.length;
      $2("redoKeepoutBtn").disabled = !redo.length;
      $2("resetKeepoutsBtn").disabled = regions().length === defaults().length && !regions().some((r) => r.manual);
      $2("keepoutHelp").textContent = selected && !region ? "\u6B64\u533A\u5DF2\u5220\u9664\uFF0C\u70B9\u51FB\u300C\u6062\u590D\u6B64\u533A\u300D\u53EF\u91CD\u65B0\u907F\u8BA9\u3002" : "\u624B\u52A8\u65B0\u589E\u6216\u8C03\u6574\u7684\u533A\u57DF\u5728\u666E\u901A\u751F\u56FE\u548C\u4E91\u7AEF\u56FE\u50CF\u6A21\u5F0F\u4E0B\u4E5F\u4F1A\u88AB\u88C1\u53BB\u3002";
      syncFields(region);
    }
    function paintSelection(region, ghost = false) {
      overlay?.replaceChildren();
      if (!overlay || !region || drawing && !ghost) return;
      overlay.append(el2("polygon", { points: coords(region), class: ghost ? "region-ghost" : "region-outline" }));
      if (ghost) return;
      const size = 9 / overlay.getScreenCTM().a;
      const points = regionPoints(region);
      const grip = (x, y, handle) => overlay.append(el2("rect", {
        x: x - size / 2,
        y: y - size / 2,
        width: size,
        height: size,
        rx: size * 0.15,
        class: "region-grip",
        "data-handle": handle,
        cursor: cursorFor(region, handle)
      }));
      points.forEach((p, i) => {
        const q = points[(i + 1) % 4];
        grip(p.x, p.y, corners2[i]);
        if (distance(p, q) > 3 * size) grip((p.x + q.x) / 2, (p.y + q.y) / 2, edges[i]);
      });
    }
    function renderOverlay(svg) {
      const count = regions().filter((r) => r.manual).length;
      $2("keepoutSummary").textContent = `${regions().length} \u4E2A\u907F\u8BA9\u533A${count ? " \xB7 \u624B\u52A8 " + count + " \u4E2A" : ""}`;
      hitRegions = /* @__PURE__ */ new Map();
      if (!active && !$2("showKeepouts").checked) return;
      const hits = el2("g", { "data-layer": "region-hits" });
      for (const r of regions()) {
        hitRegions.set(r.id, r);
        hits.append(el2("polygon", { points: coords(r), class: "region-hit", "data-hit": r.id }));
      }
      overlay = el2("g", { "data-layer": "region-editor" });
      svg.append(hits, overlay);
      if (!active) return;
      syncPanel();
      paintSelection(current());
    }
    function choose(id) {
      selected = id;
      setDrawing(false);
      syncPanel();
    }
    function position(event) {
      return new DOMPoint(event.clientX, event.clientY).matrixTransform(overlay.getScreenCTM().inverse());
    }
    function pointerDown(e) {
      if (e.shiftKey || e.button !== 0 || state2.boardBusy || state2.localBusy) return false;
      if (drag) return true;
      const hit = drawing ? null : hitRegions.get(e.target.dataset.hit);
      if (!active && !hit) return false;
      const grip = e.target.dataset.handle;
      if (!active) start();
      const origin = position(e);
      const id = drawing ? "" : grip ? selected : hit?.id || "";
      const handle = grip || hit && handleAt(hit, origin, 6 / overlay.getScreenCTM().a);
      if (!drawing) choose(id);
      drag = { pointer: e.pointerId, start: origin, region: id ? current() : null, handle: handle || "move" };
      stage.focus({ preventScroll: true });
      stage.setPointerCapture(e.pointerId);
      return true;
    }
    function pointerMove(e) {
      if (!drag) {
        const hit = hitRegions.get(e.target.dataset.hit);
        if (hit) e.target.style.cursor = e.shiftKey ? "grab" : cursorFor(hit, handleAt(hit, position(e), 6 / overlay.getScreenCTM().a));
        return;
      }
      if (drag?.pointer !== e.pointerId) return;
      const end = position(e), { region, start: start2, handle } = drag;
      const { viewBox } = state2.scene;
      drag.preview = region ? dragOutline(region, handle, end.x - start2.x, end.y - start2.y, viewBox, unitsPerMm() * 0.01) : drawRegion(start2, end, viewBox);
      paintSelection(drag.preview, true);
      syncFields(drag.preview);
    }
    function cancelDrag() {
      if (!drag) return;
      const { pointer } = drag;
      drag = null;
      if (stage.hasPointerCapture(pointer)) stage.releasePointerCapture(pointer);
      paintSelection(current());
      syncFields(current());
    }
    function pointerUp(e) {
      if (drag?.pointer !== e.pointerId) return;
      pointerMove(e);
      const { preview, region } = drag;
      cancelDrag();
      if (region) return replace(preview);
      const minimum = Math.max(3 / overlay.getScreenCTM().a, unitsPerMm() * 0.01);
      if (preview.maxX - preview.minX < minimum || preview.maxY - preview.minY < minimum) return;
      let n = 1;
      while (regions().some((r) => r.id === "manual-" + n) || defaults().some((r) => r.id === "manual-" + n)) n++;
      const id = "manual-" + n;
      setDrawing(false);
      commit([...regions(), { ...preview, id, type: "manual", name: "\u77E9\u5F62 " + n, manual: true }], id);
    }
    fields.forEach((input, i) => {
      input.onkeydown = (e) => {
        if (e.key === "Enter") input.blur();
      };
      input.onchange = () => {
        const r = current(), value = input.valueAsNumber * unitsPerMm();
        if (!r || !Number.isFinite(value) || i >= 2 && value <= 0) return syncFields(r);
        const dx = i === 0 ? value - r.minX : i === 2 ? value - (r.maxX - r.minX) : 0;
        const dy = i === 1 ? value - r.minY : i === 3 ? value - (r.maxY - r.minY) : 0;
        replace(dragRegion(r, ["move", "move", "e", "s"][i], dx, dy, state2.scene.viewBox, unitsPerMm() * 0.01));
      };
    });
    document.addEventListener("keydown", (e) => {
      if (!active || e.target.matches("input,select,textarea")) return;
      if (e.key === "Escape") {
        if (drag) cancelDrag();
        else choose("");
      } else if (drag) return;
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") e.shiftKey ? travel(redo, undo) : travel(undo, redo);
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") travel(redo, undo);
      else if (e.key === "Delete") remove();
      else return;
      e.preventDefault();
    });
    select.onchange = () => choose(select.value);
    $2("editKeepoutsBtn").onclick = () => active ? finish() : start();
    $2("cancelKeepoutsBtn").onclick = () => finish(true);
    $2("drawKeepoutBtn").onclick = () => {
      if (!active) start();
      if (drawing) setDrawing(false);
      else {
        choose("");
        setDrawing(true);
      }
      status2(drawing ? "\u5728\u677F\u9762\u4E0A\u62D6\u51FA\u77E9\u5F62\u907F\u8BA9\u533A\uFF0C\u6309 Esc \u53D6\u6D88" : "\u62D6\u52A8\u8F6E\u5ED3\u8C03\u6574\u5C3A\u5BF8\uFF0C\u62D6\u52A8\u5185\u90E8\u79FB\u52A8");
    };
    $2("undoKeepoutBtn").onclick = () => travel(undo, redo);
    $2("redoKeepoutBtn").onclick = () => travel(redo, undo);
    $2("removeKeepoutBtn").onclick = remove;
    $2("restoreKeepoutBtn").onclick = restore;
    $2("resetKeepoutsBtn").onclick = () => commit(defaults(), "");
    $2("fitBtn").onclick = fit2;
    stage.addEventListener("pointermove", pointerMove);
    stage.addEventListener("pointerup", pointerUp);
    stage.addEventListener("pointercancel", cancelDrag);
    stage.addEventListener("lostpointercapture", cancelDrag);
    return { get active() {
      return active;
    }, get dragging() {
      return Boolean(drag);
    }, pointerDown, renderOverlay, finish };
  }

  // iframe/cloud-image.mjs
  function imageRequest(config, prompt) {
    if (!config.imageApiUrl || !config.imageModel || !config.imageApiKey) throw new Error("\u8BF7\u586B\u5199\u56FE\u50CF API URL\u3001\u6A21\u578B\u548C Key");
    const url = new URL(config.imageApiUrl);
    if (!["https:", "http:"].includes(url.protocol)) throw new Error("\u56FE\u50CF API \u5FC5\u987B\u4E3A HTTP(S) \u5730\u5740");
    return { url: url.href, body: { model: config.imageModel, prompt, n: 1, size: config.imageSize } };
  }
  function imageResultUrl(data) {
    const item = data?.data?.[0];
    if (typeof item?.b64_json === "string" && item.b64_json) return `data:image/png;base64,${item.b64_json}`;
    if (typeof item?.url === "string" && /^https?:\/\//i.test(item.url)) return item.url;
    throw new Error("\u56FE\u50CF\u63A5\u53E3\u672A\u8FD4\u56DE data[0].b64_json \u6216\u6709\u6548\u56FE\u7247 URL");
  }
  async function requestCloudImage(config, prompt, signal) {
    const request = imageRequest(config, prompt);
    const response = await fetch(request.url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.imageApiKey}` }, body: JSON.stringify(request.body), signal });
    if (!response.ok) throw new Error(`\u56FE\u50CF API \u8BF7\u6C42\u5931\u8D25 (${response.status})`);
    const url = imageResultUrl(await response.json());
    const image = await fetch(url, { signal });
    if (!image.ok) throw new Error(`\u4E0B\u8F7D\u751F\u6210\u56FE\u7247\u5931\u8D25 (${image.status})`);
    const bitmap = await createImageBitmap(await image.blob());
    try {
      if (signal.aborted) throw signal.reason;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 512;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const side = Math.min(bitmap.width, bitmap.height);
      ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 512, 512);
      return { rgba: ctx.getImageData(0, 0, 512, 512).data, rawDataUrl: canvas.toDataURL("image/png") };
    } finally {
      bitmap.close();
    }
  }

  // iframe/circuit-art.mjs
  var CIRCUIT_PALETTE = ["#dd7095", "#e6ae45", "#74bca0", "#59aac5", "#9b86b7", "#e88f65", "#89bc62"];
  function randomSeed(seed) {
    let value = seed >>> 0;
    return () => {
      value += 1831565813;
      let t = value;
      t = Math.imul(t ^ t >>> 15, t | 1);
      t ^= t + Math.imul(t ^ t >>> 7, t | 61);
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  var Heap = class {
    items = [];
    push(id, score) {
      const a = this.items;
      let i = a.length;
      a.push({ id, score });
      while (i) {
        const p = i - 1 >> 1;
        if (a[p].score <= score) break;
        a[i] = a[p];
        i = p;
      }
      a[i] = { id, score };
    }
    pop() {
      const a = this.items, top = a[0], last = a.pop();
      if (a.length) {
        let i = 0;
        while (i * 2 + 1 < a.length) {
          let child = i * 2 + 1;
          if (child + 1 < a.length && a[child + 1].score < a[child].score) child++;
          if (a[child].score >= last.score) break;
          a[i] = a[child];
          i = child;
        }
        a[i] = last;
      }
      return top;
    }
  };
  function generateCircuitArtwork(scene, options2 = {}) {
    const width = scene.viewBox.width, height = scene.viewBox.height;
    if (!(width > 0 && height > 0)) throw new Error("\u65E0\u6548\u677F\u6846\u5C3A\u5BF8");
    const seed = Number(options2.seed) >>> 0, random = randomSeed(seed);
    const density = Math.max(40, Math.min(220, Number(options2.density) || 140));
    const lineWidth = Math.max(0.7, Math.min(4, Number(options2.lineWidth) || 1.8));
    const clearance = Math.max(0, Math.min(20, Number(options2.clearance ?? 4)));
    const step = Math.max(5, width / 210, height / 210), radius = lineWidth * 1.1;
    const margin = Math.max(width * 0.012, step * 2), cols = Math.floor(width / step), rows = Math.floor(height / step), size = cols * rows;
    const blocked = new Uint8Array(size), used = new Uint8Array(size), safe = [];
    const inflate = clearance + radius + lineWidth / 2 + step * 0.75;
    const point = (id) => ({ x: (id % cols + 0.5) * step, y: (Math.floor(id / cols) + 0.5) * step });
    for (let id = 0; id < size; id++) {
      const p = point(id);
      blocked[id] = Number(p.x < margin || p.y < margin || p.x > width - margin || p.y > height - margin || scene.keepouts.some((region) => pointInRegion(p, region, inflate)) || options2.isInside && !options2.isInside(p.x, p.y, inflate));
      if (!blocked[id]) safe.push(id);
    }
    const directions = [[1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0], [-1, 1], [0, 1], [1, 1]];
    const dist2 = new Float64Array(size * 8), parents = new Int32Array(size * 8), closed = new Uint8Array(size * 8);
    const heuristic = (id, goal) => {
      const dx = Math.abs(id % cols - goal % cols), dy = Math.abs(Math.floor(id / cols) - Math.floor(goal / cols));
      return Math.max(dx, dy) + 0.4142 * Math.min(dx, dy);
    };
    function route(start, goal) {
      dist2.fill(Infinity);
      parents.fill(-1);
      closed.fill(0);
      const heap = new Heap();
      let visits = 0;
      for (let heading = 0; heading < 8; heading++) {
        const key = start * 8 + heading;
        dist2[key] = 0;
        heap.push(key, heuristic(start, goal));
      }
      while (heap.items.length && visits++ < 14e3) {
        const { id: key } = heap.pop();
        if (closed[key]) continue;
        const id = Math.floor(key / 8), heading = key % 8;
        if (id === goal) {
          const result = [];
          for (let p = key; p !== -1; p = parents[p]) result.push(Math.floor(p / 8));
          return new Set(result).size === result.length ? result.reverse() : null;
        }
        closed[key] = 1;
        const x = id % cols, y = Math.floor(id / cols);
        for (let direction = 0; direction < 8; direction++) {
          const delta = Math.abs(direction - heading), turnSteps = Math.min(delta, 8 - delta);
          if (turnSteps > 1) continue;
          const [dx, dy] = directions[direction], nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const next = ny * cols + nx, nextKey = next * 8 + direction;
          if (blocked[next] || used[next] || closed[nextKey]) continue;
          if (dx && dy && (blocked[y * cols + nx] || blocked[ny * cols + x] || used[y * cols + nx] || used[ny * cols + x])) continue;
          const cost = dist2[key] + (dx && dy ? 1.4142 : 1) + (turnSteps ? 0.55 : 0);
          if (cost < dist2[nextKey]) {
            dist2[nextKey] = cost;
            parents[nextKey] = key;
            heap.push(nextKey, cost + heuristic(next, goal));
          }
        }
      }
      return null;
    }
    const paths = [], routes = [];
    const number = (n) => Number(n.toFixed(2));
    function ring(p, color2, id) {
      const r = radius;
      return { id, role: "accent", d: `M ${number(p.x - r)} ${number(p.y)} A ${number(r)} ${number(r)} 0 1 0 ${number(p.x + r)} ${number(p.y)} A ${number(r)} ${number(r)} 0 1 0 ${number(p.x - r)} ${number(p.y)} Z`, fill: options2.background || "#fffdf5", stroke: color2, strokeWidth: lineWidth * 0.72, opacity: 1 };
    }
    for (let attempt = 0; attempt < density * 16 && routes.length < density; attempt++) {
      if (safe.length < 2) break;
      const start = safe[Math.floor(random() * safe.length)];
      if (used[start]) continue;
      const p = point(start), long = attempt < density * 2;
      const length = (long ? 0.2 + random() * 0.45 : 0.035 + random() * 0.13) * Math.min(width, height);
      const dx = random() < 0.5 ? 1 : -1, dy = random() < 0.5 ? 1 : -1;
      const gx = Math.max(2, Math.min(cols - 3, Math.round((p.x + dx * length) / step)));
      const gy = Math.max(2, Math.min(rows - 3, Math.round((p.y + dy * length * (0.3 + random() * 0.7)) / step)));
      const goal = gy * cols + gx;
      if (blocked[goal] || used[goal] || heuristic(start, goal) < 7) continue;
      const ids = route(start, goal);
      if (!ids || ids.length < 8) continue;
      ids.forEach((id2) => {
        used[id2] = 1;
      });
      const points = ids.map(point), simplified = points.filter((p2, i) => i === 0 || i === points.length - 1 || points[i + 1].x - p2.x !== p2.x - points[i - 1].x || points[i + 1].y - p2.y !== p2.y - points[i - 1].y);
      const color2 = CIRCUIT_PALETTE[routes.length % CIRCUIT_PALETTE.length], id = `circuit-${routes.length + 1}`;
      paths.push({ id, role: "flow", d: simplified.map((p2, i) => `${i ? "L" : "M"} ${number(p2.x)} ${number(p2.y)}`).join(" "), fill: "none", stroke: color2, strokeWidth: lineWidth, opacity: 0.94 });
      paths.push(ring(points[0], color2, `${id}-a`), ring(points.at(-1), color2, `${id}-b`));
      routes.push(points);
    }
    if (!routes.length) throw new Error("\u6CA1\u6709\u8DB3\u591F\u5F00\u653E\u533A\u57DF\u751F\u6210\u88C5\u9970\u8D70\u7EBF\uFF0C\u8BF7\u51CF\u5C0F\u7559\u767D\u95F4\u8DDD");
    return { version: 1, title: "\u5F69\u8679\u7535\u8DEF", background: options2.background || "#fffdf5", palette: CIRCUIT_PALETTE, paths, style: "rainbow-circuit", printBackground: true, seed, routes, routeCount: routes.length };
  }
  function circuitPathHits(path, spec, scene) {
    const index = Number(path.id.match(/^circuit-(\d+)/)?.[1]) - 1;
    const points = spec.routes[index] || [];
    const padding = path.strokeWidth / 2;
    return scene.keepouts.filter((region) => points.some((p) => pointInRegion(p, region, padding)));
  }

  // iframe/pcb-geometry.mjs
  function place(x, y, degrees) {
    const angle = degrees * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
    return (dx, dy) => ({ x: x + dx * c - dy * s, y: y + dx * s + dy * c });
  }
  function shapePoints(shape, transform) {
    const [type, w, h = w, corner = 0] = shape;
    if (!(w > 0 && h > 0)) return [];
    if (type === "ELLIPSE" || type === "ROUND" || type === "NGON") {
      const sides = type === "NGON" ? Math.max(3, Math.min(256, h)) : 32;
      const height = type === "NGON" ? w : h;
      return Array.from({ length: sides }, (_, i) => {
        const t = i * Math.PI * 2 / sides;
        return transform(w * Math.cos(t) / 2, height * Math.sin(t) / 2);
      });
    }
    const rectangle = type === "RECT" || type === "ROUND_RECT";
    if (!rectangle && type !== "OVAL" && type !== "SLOT") return [];
    const a = (type === "SLOT" ? Math.max(w, h) : w) / 2;
    const b = (type === "SLOT" ? w : h) / 2;
    const r = rectangle ? Math.max(0, Math.min(a, b, corner)) : Math.min(a, b);
    const points = [];
    for (let i = 0; i < 4; i++) {
      const x = (i === 0 || i === 3 ? 1 : -1) * (a - r);
      const y = (i < 2 ? 1 : -1) * (b - r);
      for (let j = 0; j <= (r ? 8 : 0); j++) {
        const t = (i + j / 8) * Math.PI / 2;
        points.push(transform(x + r * Math.cos(t), y + r * Math.sin(t)));
      }
    }
    return points;
  }
  async function polygonContours(polygon, bounds) {
    const source = polygon.getSource();
    const contours = [];
    for (const path of Array.isArray(source[0]) ? source : [source]) {
      let points = [];
      const [kind, x, y, w, h, angle = 0, radius = 0] = path;
      if (kind === "R") {
        const top = bounds && Math.abs(y - bounds.maxY) < Math.abs(-y - bounds.maxY) ? y : -y;
        const fromCorner = place(x, top, angle);
        points = shapePoints(["RECT", w, h, radius], (dx, dy) => fromCorner(dx + w / 2, dy - h / 2));
      } else if (kind === "CIRCLE") {
        points = shapePoints(["ROUND", 2 * w], place(x, y, 0));
      } else {
        const poly = path === source && polygon.discretize ? polygon : globalThis.eda?.pcb_MathPolygon?.createPolygon?.(path);
        if (poly?.discretize) points = await poly.discretize({ tolerance: 0.25 });
        else if (path.every((n) => Number.isFinite(n) || n === "L")) {
          const coords2 = path.filter(Number.isFinite);
          for (let i = 0; i + 1 < coords2.length; i += 2) points.push({ x: coords2[i], y: coords2[i + 1] });
        }
      }
      if (points.length < 3) throw new Error("\u65E0\u6CD5\u8BC6\u522B\u677F\u6846\u6216\u6316\u69FD\u8F6E\u5ED3");
      if (kind !== "R") {
        const box = pointsBounds(points);
        const mid = box.minY + box.maxY;
        const target = bounds && bounds.minY + bounds.maxY;
        if (!bounds || Math.abs(mid + target) <= Math.abs(mid - target)) {
          points = points.map((p) => ({ x: p.x, y: -p.y }));
        }
      }
      contours.push(points);
    }
    return contours;
  }
  function placeCustomPad(paths, local, box) {
    const transformed = paths.map((path) => path.map((p) => local(p.x, p.y)));
    if (!box) return transformed;
    const error = (contours) => {
      const bounds = pointsBounds(contours.flat());
      return ["minX", "minY", "maxX", "maxY"].reduce((sum, k) => sum + Math.abs(bounds[k] - box[k]), 0);
    };
    return error(transformed) < error(paths) ? transformed : paths;
  }
  async function readBoardFeatures(eda2, layers, pins, targetLayer = layers.TOP) {
    const multi = layers.MULTI ?? 12;
    const [freePads, vias, cutouts] = await Promise.all([
      eda2.pcb_PrimitivePad?.getAll() ?? [],
      eda2.pcb_PrimitiveVia?.getAll() ?? [],
      eda2.pcb_PrimitiveFill?.getAll(multi) ?? []
    ]);
    const features = [];
    function add(type, id, points) {
      if (points.length >= 3) features.push({ id, type, points, ...pointsBounds(points) });
    }
    const seen = /* @__PURE__ */ new Set();
    for (const { pad, parentLayer } of [...pins, ...freePads.map((pad2) => ({ pad: pad2 }))]) {
      const id = pad.getState_PrimitiveId?.();
      const x = pad.getState_X?.(), y = pad.getState_Y?.();
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const layer = pad.getState_Layer?.() ?? parentLayer;
      const rotation = pad.getState_Rotation?.() || 0;
      const local = place(x, y, rotation);
      const key = [id, x, y, layer].join("/");
      if (seen.has(key)) continue;
      seen.add(key);
      if (layer === multi || layer === targetLayer && (parentLayer == null || parentLayer === targetLayer)) {
        const special = pad.getState_SpecialPad?.()?.find(([a, b]) => a === targetLayer || b === targetLayer);
        const shape = special?.[2] ?? pad.getState_Pad?.();
        if (shape?.[0] === "POLYGON") {
          const box = await eda2.pcb_Primitive.getPrimitivesBBox([pad]);
          const paths = await polygonContours({ getSource: () => shape[1] }, box);
          placeCustomPad(paths, local, box).forEach((points, i) => add("pad", key + "/" + i, points));
        } else if (shape) {
          add("pad", key, shapePoints(shape, local));
        } else if (eda2.pcb_Primitive?.getPrimitivesBBox) {
          const box = await eda2.pcb_Primitive.getPrimitivesBBox([pad]);
          if (box) features.push({ ...box, id: key, type: "pad" });
        }
      }
      const hole = pad.getState_Hole?.();
      if (hole) {
        const p = local(pad.getState_HoleOffsetX?.() || 0, pad.getState_HoleOffsetY?.() || 0);
        const transform = place(p.x, p.y, rotation + (pad.getState_HoleRotation?.() || 0));
        add(hole[0] === "ROUND" ? "hole" : "slot", key + "/drill", shapePoints(hole, transform));
      }
    }
    for (const via of vias) {
      if (via.getState_ViaType?.() === 1) continue;
      add("via", via.getState_PrimitiveId(), shapePoints(
        ["ROUND", via.getState_HoleDiameter()],
        place(via.getState_X(), via.getState_Y(), 0)
      ));
    }
    for (const fill of cutouts) {
      if (fill.getState_Layer() !== multi) continue;
      const box = await eda2.pcb_Primitive.getPrimitivesBBox([fill]);
      const paths = await polygonContours(fill.getState_ComplexPolygon(), box);
      paths.forEach((points, i) => add("slot", fill.getState_PrimitiveId() + "/" + i, points));
    }
    return features;
  }

  // iframe/app.mjs
  var SVG_NS = "http://www.w3.org/2000/svg";
  var CONFIG_KEY = "easyedaColor.config.v1";
  var DEFAULT_CONFIG = Object.freeze({
    ...SETTINGS_DEFAULTS,
    engine: "local",
    modelMirror: "https://huggingface.co",
    localModelSource: "remote",
    importedModel: "",
    localBackend: "auto",
    avoidKeepouts: true,
    localSeed: 0,
    localSteps: 10,
    localGuidance: 7,
    backgroundThreshold: 24,
    paletteSize: 6,
    rasterSaturation: 1.15,
    rasterOpacity: 1,
    apiUrl: "https://openrouter.ai/api/v1/chat/completions",
    model: "deepseek/deepseek-v4-flash-vision-exp",
    apiKey: "",
    temperature: 0.5,
    timeout: 60,
    autoRepair: true
  });
  var ARTWORK_SCHEMA = {
    name: "easyeda_artwork_spec",
    strict: true,
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["version", "title", "background", "palette", "paths"],
      properties: {
        version: { const: 1 },
        title: { type: "string", maxLength: 80 },
        background: { type: "string" },
        palette: { type: "array", minItems: 1, maxItems: 8, items: { type: "string" } },
        paths: { type: "array", minItems: 1, maxItems: 40, items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "role", "d", "fill", "stroke", "strokeWidth", "opacity"],
          properties: {
            id: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,40}$" },
            role: { enum: ["hero", "flow", "accent"] },
            d: { type: "string", maxLength: 12e3 },
            fill: { type: "string" },
            stroke: { type: "string" },
            strokeWidth: { type: "number", minimum: 0, maximum: 80 },
            opacity: { type: "number", minimum: 0, maximum: 1 }
          }
        } }
      }
    }
  };
  var HEX = /^#[0-9a-fA-F]{6}$/;
  var PATH_CHARS = /^[0-9eE+.,\-\sMLCQAZ]+$/;
  function sanitizePathData(value) {
    if (typeof value !== "string" || value.length > 12e3 || !PATH_CHARS.test(value)) throw new Error("Path \u542B\u4E0D\u5141\u8BB8\u7684\u5B57\u7B26\u6216\u547D\u4EE4");
    const d = value.trim().replace(/\s+/g, " ");
    if (!/^M(?:\s|[-+0-9.])/.test(d) || !/[Z]$/.test(d)) throw new Error("Path \u5FC5\u987B\u4EE5\u7EDD\u5BF9 M \u5F00\u59CB\u5E76\u4EE5 Z \u95ED\u5408");
    const commands = d.match(/[A-Za-z]/g) || [];
    if (commands.some((c) => !"MLCQAZ".includes(c))) throw new Error("\u4EC5\u5141\u8BB8\u7EDD\u5BF9 M/L/C/Q/A/Z \u547D\u4EE4");
    return d;
  }
  function color(value, fallback = "none") {
    return value === "none" || HEX.test(value || "") ? value : fallback;
  }
  function validateArtworkSpec(raw) {
    if (!raw || raw.version !== 1 || !Array.isArray(raw.paths) || !raw.paths.length) throw new Error("\u6A21\u578B\u8FD4\u56DE\u7684 ArtworkSpec \u65E0\u6548");
    const ids = /* @__PURE__ */ new Set();
    const paths = raw.paths.slice(0, 40).map((p, index) => {
      const id = String(p.id || `path-${index + 1}`).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
      if (!id || ids.has(id)) throw new Error(`\u8DEF\u5F84 ID \u91CD\u590D\u6216\u65E0\u6548: ${id}`);
      ids.add(id);
      if (!["hero", "flow", "accent"].includes(p.role)) throw new Error(`\u8DEF\u5F84\u89D2\u8272\u65E0\u6548: ${id}`);
      return {
        id,
        role: p.role,
        d: sanitizePathData(p.d),
        fill: color(p.fill, "#ffffff"),
        stroke: color(p.stroke),
        strokeWidth: Math.max(0, Math.min(80, Number(p.strokeWidth) || 0)),
        opacity: Math.max(0, Math.min(1, Number(p.opacity ?? 1)))
      };
    });
    return {
      version: 1,
      title: String(raw.title || "AI Artwork").slice(0, 80),
      background: color(raw.background, "#14202b"),
      palette: (Array.isArray(raw.palette) ? raw.palette : []).map((v) => color(v, "#ffffff")).slice(0, 8),
      paths
    };
  }
  function boxesIntersect(a, b) {
    return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
  }
  function inflateBox(b, amount) {
    return { ...b, minX: b.minX - amount, minY: b.minY - amount, maxX: b.maxX + amount, maxY: b.maxY + amount };
  }
  function normalizeScene(raw) {
    const b = raw.boardBounds;
    const side = raw.side ?? "top";
    const flipX = side === "bottom";
    const width = Math.max(1, b.maxX - b.minX);
    const height = Math.max(1, b.maxY - b.minY);
    const viewWidth = 1e3;
    const viewHeight = 1e3 * height / width;
    const sx = viewWidth / width;
    const sy = sx;
    const point = (x, y) => ({ x: (flipX ? b.maxX - x : x - b.minX) * sx, y: (b.maxY - y) * sy });
    const box = (o) => {
      if (flipX && o.rotation != null) o = { ...o, rotation: (360 - o.rotation) % 360 };
      if (o.points?.length) {
        const points = o.points.map((p) => point(p.x, p.y));
        return { ...o, ...pointsBounds(points), points };
      }
      const p1 = point(o.minX, o.minY);
      const p2 = point(o.maxX, o.maxY);
      return { ...o, minX: Math.min(p1.x, p2.x), minY: Math.min(p1.y, p2.y), maxX: Math.max(p1.x, p2.x), maxY: Math.max(p1.y, p2.y) };
    };
    const segments = (raw.outlineSegments || []).map((s) => ({ ...s, a: point(s.a.x, s.a.y), b: point(s.b.x, s.b.y), angle: flipX || s.angle === void 0 ? s.angle : -s.angle, radius: s.radius ? s.radius * sx : void 0 }));
    const components = (raw.components || []).map(box);
    const keepouts = (raw.keepouts || raw.components || []).map(box);
    const features = (raw.features || []).map(box);
    return withKeepouts({
      version: 1,
      side,
      pcbId: raw.pcbId,
      units: "normalized-svg",
      viewBox: { width: viewWidth, height: viewHeight },
      boardBounds: { minX: 0, minY: 0, maxX: viewWidth, maxY: viewHeight },
      sourceBounds: b,
      boardPath: stitchOutline(segments, viewWidth, viewHeight),
      components,
      originalKeepouts: keepouts,
      features,
      transform: { sx, sy, originX: flipX ? b.maxX : b.minX, originY: b.maxY, flipX, flipY: true }
    }, keepouts);
  }
  function withKeepouts(scene, keepouts) {
    const manufacturingKeepouts = [...scene.features, ...keepouts];
    const anchors = findAnchors(manufacturingKeepouts, scene.viewBox.width, scene.viewBox.height);
    return { ...scene, keepouts, manufacturingKeepouts, anchors };
  }
  function maskRegions(scene, avoidKeepouts = true) {
    return avoidKeepouts ? scene.manufacturingKeepouts : [...scene.features, ...scene.keepouts.filter((k) => k.manual)];
  }
  function rgbaPixelsToMask(pixels, pixelCount) {
    if (pixels.length !== pixelCount * 4) throw new Error("Canvas RGBA \u6570\u636E\u957F\u5EA6\u4E0D\u5339\u914D");
    const mask = new Uint8Array(pixelCount);
    for (let i = 0; i < pixelCount; i++) mask[i] = pixels[i * 4] > 127 ? 255 : 0;
    return mask;
  }
  function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
  function stitchOutline(segments, width, height) {
    if (!segments.length) return `M 0 0 L ${width} 0 L ${width} ${height} L 0 ${height} Z`;
    const remaining = [...segments];
    const contours = [];
    while (remaining.length) {
      let seg = remaining.shift();
      const start = seg.a;
      let current = seg.b;
      let d = `M ${fmt(start.x)} ${fmt(start.y)} ${segmentCommand(seg, false)}`;
      while (remaining.length && dist(current, start) > 1.5) {
        let best = -1, reverse = false, score = Infinity;
        remaining.forEach((candidate, i) => {
          const da = dist(current, candidate.a), db = dist(current, candidate.b);
          if (da < score) {
            best = i;
            reverse = false;
            score = da;
          }
          if (db < score) {
            best = i;
            reverse = true;
            score = db;
          }
        });
        if (score > 3) break;
        seg = remaining.splice(best, 1)[0];
        d += ` ${segmentCommand(seg, reverse)}`;
        current = reverse ? seg.a : seg.b;
      }
      contours.push(`${d} Z`);
    }
    return contours.join(" ");
  }
  function closedPointSegments(points) {
    const clean = (points || []).filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y));
    if (clean.length < 3) return [];
    return clean.map((point, index) => ({ kind: "line", a: point, b: clean[(index + 1) % clean.length] }));
  }
  function polygonSourceOutline(source) {
    if (!Array.isArray(source) || source[0] !== "R" || source.length < 7) return { segments: [], bounds: void 0 };
    const [x, y, width, height, rotation, rawRadius] = source.slice(1).map(Number);
    if (![x, y, width, height, rotation, rawRadius].every(Number.isFinite) || width <= 0 || height <= 0) return { segments: [], bounds: void 0 };
    const radius = Math.max(0, Math.min(rawRadius, width / 2, height / 2)), angle = rotation * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
    const point = (dx, dy) => ({ x: x + dx * c - dy * s, y: y + dx * s + dy * c });
    const corners3 = [point(0, 0), point(width, 0), point(width, -height), point(0, -height)];
    if (radius === 0) return { segments: closedPointSegments(corners3), bounds: pointsBounds(corners3) };
    const points = [point(radius, 0), point(width - radius, 0), point(width, -radius), point(width, -height + radius), point(width - radius, -height), point(radius, -height), point(0, -height + radius), point(0, -radius)];
    const segments = [];
    for (let index = 0; index < points.length; index++) segments.push({ kind: index % 2 ? "arc" : "line", a: points[index], b: points[(index + 1) % points.length], angle: index % 2 ? -90 : void 0, radius: index % 2 ? radius : void 0 });
    return { segments, bounds: pointsBounds(corners3) };
  }
  function segmentCommand(s, reverse) {
    const end = reverse ? s.a : s.b;
    if (s.kind !== "arc") return `L ${fmt(end.x)} ${fmt(end.y)}`;
    const angle = (Number(s.angle) || 0) * (reverse ? -1 : 1);
    return `A ${fmt(Math.abs(s.radius || 1))} ${fmt(Math.abs(s.radius || 1))} 0 ${Math.abs(angle) > 180 ? 1 : 0} ${angle >= 0 ? 1 : 0} ${fmt(end.x)} ${fmt(end.y)}`;
  }
  function fmt(n) {
    return Number(n.toFixed(3));
  }
  function findAnchors(keepouts, width, height) {
    const candidates = [
      { name: "center", x: 0.5 * width, y: 0.5 * height },
      { name: "upper-left", x: 0.24 * width, y: 0.25 * height },
      { name: "upper-right", x: 0.76 * width, y: 0.25 * height },
      { name: "lower-left", x: 0.24 * width, y: 0.75 * height },
      { name: "lower-right", x: 0.76 * width, y: 0.75 * height }
    ];
    return candidates.map((a) => ({ ...a, clearance: keepouts.reduce((m, b) => Math.min(m, Math.hypot(a.x - (b.minX + b.maxX) / 2, a.y - (b.minY + b.maxY) / 2)), Infinity) })).sort((a, b) => b.clearance - a.clearance).slice(0, 3);
  }
  function componentCategory(designator, name) {
    const s = `${designator} ${name}`.toUpperCase();
    if (/USB|TYPE.?C|CONN|J\d/.test(s)) return "connector";
    if (/LED|D\d/.test(s)) return "led";
    if (/MCU|ESP|STM|RP\d|U\d/.test(s)) return "ic";
    if (/SW|KEY|BTN/.test(s)) return "button";
    if (/H\d|HOLE|SCREW|MOUNT/.test(s)) return "mounting-hole";
    return "component";
  }
  function chooseComponentBox(fullBox, pinBox, category) {
    if (!pinBox || category === "connector" || category === "mounting-hole") return inflateBox(fullBox, 8);
    const width = Math.max(1, pinBox.maxX - pinBox.minX), height = Math.max(1, pinBox.maxY - pinBox.minY);
    const margin = Math.max(8, Math.min(40, Math.max(width, height) * 0.06));
    return inflateBox(pinBox, margin);
  }
  async function readEasyEdaScene(side = "top") {
    if (!globalThis.eda) throw new Error("\u4EC5\u80FD\u5728 EasyEDA Pro \u6269\u5C55 iframe \u4E2D\u8BFB\u53D6 PCB");
    const targetLayer = getLayer(side === "bottom" ? "BOTTOM" : "TOP");
    const pcbId = await currentPcbId();
    const outlineLayer = getLayer("BOARD_OUTLINE");
    const [lines, arcs, polylines] = await Promise.all([
      eda.pcb_PrimitiveLine.getAll(void 0, outlineLayer),
      eda.pcb_PrimitiveArc.getAll(void 0, outlineLayer),
      eda.pcb_PrimitivePolyline?.getAll?.(void 0, outlineLayer) ?? []
    ]);
    const outline = [...lines, ...arcs, ...polylines];
    const outlineBox = outline.length ? await eda.pcb_Primitive.getPrimitivesBBox(outline) : void 0;
    const polylineOutlines = [];
    for (const p of polylines) {
      const polygon = p.getState_Polygon(), source = polygon.getSource();
      const bounds = outline.length === 1 ? outlineBox : await eda.pcb_Primitive.getPrimitivesBBox([p]);
      if (source[0] === "R") {
        const rect = [...source];
        if (!bounds || Math.abs(-rect[2] - bounds.maxY) < Math.abs(rect[2] - bounds.maxY)) rect[2] *= -1;
        polylineOutlines.push(polygonSourceOutline(rect));
      } else {
        for (const points of await polygonContours(polygon, bounds)) {
          polylineOutlines.push({ segments: closedPointSegments(points), bounds: pointsBounds(points) });
        }
      }
    }
    const exactPolylineBounds = polylineOutlines.map((o) => o.bounds).filter(Boolean);
    let boardBounds = !lines.length && !arcs.length && exactPolylineBounds.length ? { minX: Math.min(...exactPolylineBounds.map((b) => b.minX)), minY: Math.min(...exactPolylineBounds.map((b) => b.minY)), maxX: Math.max(...exactPolylineBounds.map((b) => b.maxX)), maxY: Math.max(...exactPolylineBounds.map((b) => b.maxY)) } : outlineBox;
    const components = await eda.pcb_PrimitiveComponent.getAll();
    const sideBoxes = [], fallbackBoxes = [], boardPins = [];
    for (const comp of components) {
      const parentLayer = comp.getState_Layer(), onSide = parentLayer === targetLayer;
      const id = comp.getState_PrimitiveId();
      const pins = await (comp.getAllPins?.() ?? eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(id)) || [];
      for (const pad of pins) boardPins.push({ pad, parentLayer });
      if (boardBounds && !onSide) continue;
      const designator = String(comp.getState_Designator?.() || "");
      const name = String(comp.getState_Name?.() || comp.getState_Component?.()?.name || "");
      const category = componentCategory(designator, name);
      const b = await eda.pcb_Primitive.getPrimitivesBBox([comp]).catch(() => void 0);
      if (!b) continue;
      const pinBox = pins.length ? await eda.pcb_Primitive.getPrimitivesBBox(pins).catch(() => void 0) : void 0;
      const base = chooseComponentBox(b, pinBox, category), pinPoints = (pins || []).map((p) => ({ x: Number(p.getState_X?.()), y: Number(p.getState_Y?.()) })).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
      const region = componentRegion(base, pinPoints, category, { x: Number(comp.getState_X?.()), y: Number(comp.getState_Y?.()) }, Number(comp.getState_Rotation?.()) || 0);
      if (!boardBounds) fallbackBoxes.push(region);
      if (onSide) sideBoxes.push({ ...region, id, designator, name, category, type: "component" });
    }
    const features = await readBoardFeatures(eda, globalThis.EPCB_LayerId, boardPins, targetLayer);
    if (!boardBounds) {
      const all = [...fallbackBoxes, ...features];
      if (!all.length) throw new Error("\u5F53\u524D PCB \u6CA1\u6709\u53EF\u8BC6\u522B\u7684\u677F\u6846\u6216\u5668\u4EF6");
      boardBounds = inflateBox({ minX: Math.min(...all.map((x) => x.minX)), minY: Math.min(...all.map((x) => x.minY)), maxX: Math.max(...all.map((x) => x.maxX)), maxY: Math.max(...all.map((x) => x.maxY)) }, 100);
    }
    const outlineSegments = [
      ...lines.map((l) => ({ kind: "line", a: { x: l.getState_StartX(), y: l.getState_StartY() }, b: { x: l.getState_EndX(), y: l.getState_EndY() } })),
      ...arcs.map((a) => {
        const p = { x: a.getState_StartX(), y: a.getState_StartY() };
        const q = { x: a.getState_EndX(), y: a.getState_EndY() };
        const angle = a.getState_ArcAngle();
        const radius = dist(p, q) / (2 * Math.max(1e-3, Math.abs(Math.sin(angle * Math.PI / 360))));
        return { kind: "arc", a: p, b: q, angle, radius };
      })
    ];
    polylineOutlines.forEach((outline2) => outlineSegments.push(...outline2.segments));
    return normalizeScene({ side, pcbId, boardBounds, outlineSegments, components: sideBoxes, features });
  }
  function demoScene(side = "top") {
    const raw = { side, boardBounds: { minX: 0, minY: 0, maxX: 1600, maxY: 900 }, outlineSegments: [
      { kind: "line", a: { x: 0, y: 80 }, b: { x: 80, y: 0 } },
      { kind: "line", a: { x: 80, y: 0 }, b: { x: 1520, y: 0 } },
      { kind: "line", a: { x: 1520, y: 0 }, b: { x: 1600, y: 80 } },
      { kind: "line", a: { x: 1600, y: 80 }, b: { x: 1600, y: 820 } },
      { kind: "line", a: { x: 1600, y: 820 }, b: { x: 1520, y: 900 } },
      { kind: "line", a: { x: 1520, y: 900 }, b: { x: 80, y: 900 } },
      { kind: "line", a: { x: 80, y: 900 }, b: { x: 0, y: 820 } },
      { kind: "line", a: { x: 0, y: 820 }, b: { x: 0, y: 80 } }
    ], components: [
      { id: "U1", designator: "U1", name: "ESP32-S3", category: "ic", type: "component", minX: 620, minY: 280, maxX: 980, maxY: 620 },
      { id: "J1", designator: "J1", name: "USB-C", category: "connector", type: "component", minX: 0, minY: 330, maxX: 230, maxY: 570 },
      { id: "D1", designator: "D1", name: "RGB LED", category: "led", type: "component", minX: 1260, minY: 160, maxX: 1400, maxY: 300 },
      { id: "SW1", designator: "SW1", name: "BOOT", category: "button", type: "component", minX: 1240, minY: 650, maxX: 1440, maxY: 810 }
    ] };
    if (side === "bottom") raw.components = [
      { id: "U2", designator: "U2", name: "Flash", category: "ic", type: "component", minX: 310, minY: 410, maxX: 530, maxY: 610 },
      { id: "J2", designator: "J2", name: "Connector", category: "connector", type: "component", minX: 1080, minY: 100, maxX: 1330, maxY: 230 }
    ];
    raw.features = [{ id: "H1", type: "hole", minX: 90, minY: 80, maxX: 190, maxY: 180 }, { id: "H2", type: "hole", minX: 1410, minY: 720, maxX: 1510, maxY: 820 }];
    return normalizeScene(raw);
  }
  function compactScene(scene) {
    return {
      version: 1,
      side: scene.side,
      coordinateSystem: `0 0 ${scene.viewBox.width} ${scene.viewBox.height}`,
      boardPath: scene.boardPath,
      keepouts: scene.keepouts.map(({ id, type, designator, name, category, minX, minY, maxX, maxY, points, rotation }) => ({ id, type, designator, name, category, minX: fmt(minX), minY: fmt(minY), maxX: fmt(maxX), maxY: fmt(maxY), rotation, points: points?.map((p) => ({ x: fmt(p.x), y: fmt(p.y) })) })),
      anchors: scene.anchors.map((a) => ({ ...a, x: fmt(a.x), y: fmt(a.y), clearance: fmt(a.clearance) }))
    };
  }
  function promptFor(scene, theme, repair) {
    const repairText = repair ? `
\u8FD9\u662F\u552F\u4E00\u4E00\u6B21\u4FEE\u590D\u3002\u51B2\u7A81\u6E05\u5355\uFF1A${JSON.stringify(repair)}\u3002\u79FB\u52A8\u6216\u91CD\u7ED8\u8FD9\u4E9B\u8DEF\u5F84\uFF0C\u4FDD\u6301\u4E3B\u4F53\u8FA8\u8BC6\u5EA6\u3002` : "";
    return `\u4F60\u662F PCB \u5F69\u8272\u4E1D\u5370\u8BBE\u8BA1\u5E08\u3002\u6839\u636E\u56FE\u7247\u548C\u7CBE\u786E JSON \u53EA\u8FD4\u56DE\u7B26\u5408 schema \u7684 ArtworkSpec\u3002\u4E3B\u9898\uFF1A${theme}
` + (scene.side === "bottom" ? "\u573A\u666F\u5750\u6807\u5DF2\u7ECF\u662F\u4ECE\u677F\u5E95\u770B\u7684\u65B9\u5411\uFF0C\u8BF7\u76F4\u63A5\u6309\u56FE\u6784\u56FE\uFF0C\u65E0\u9700\u955C\u50CF\u3002" : "") + `\u5750\u6807\u5FC5\u987B\u5904\u4E8E viewBox\u3002\u5EFA\u7ACB\u4E09\u5C42\u5C42\u7EA7\uFF1A1 \u4E2A\u6E05\u6670\u4E3B\u4F53 hero\u30011\u20133 \u4E2A\u5BBD\u95ED\u5408 flow\u30013\u20138 \u4E2A\u5927\u5C0F\u4E0D\u540C\u4E14\u4E0D\u89C4\u5219\u5206\u5E03\u7684 accent\u3002\u4E3B\u4F53\u5FC5\u987B\u662F\u53EF\u8FA8\u8BC6\u7684\u95ED\u5408\u586B\u5145\u8F6E\u5ED3\uFF1B\u6D41\u7EBF\u662F\u5BBD\u95ED\u5408\u8272\u5E26\uFF0C\u4E0D\u80FD\u9760\u7EC6 stroke\uFF1B\u4E0D\u8981\u91CD\u590D\u7F51\u683C\u3002\u4EFB\u4F55\u56FE\u6848\u4E0D\u5F97\u7A7F\u8FC7\u7EA2\u8272\u5668\u4EF6\u7981\u533A\u6216\u677F\u5916\u3002\u710A\u76D8\u548C\u8FC7\u5B54\u4E0D\u51FA\u73B0\u5728\u573A\u666F SVG \u4E2D\uFF0C\u6700\u7EC8\u7531\u672C\u5730\u5236\u9020\u8499\u7248\u5F3A\u5236\u88C1\u526A\u3002\u4F18\u5148\u4F7F\u7528 JSON \u4E2D clearance \u6700\u5927\u7684 anchors\u3002\u6240\u6709 d \u53EA\u80FD\u7528\u7EDD\u5BF9 M/L/C/Q/A/Z \u5E76\u4EE5 Z \u95ED\u5408\u3002stroke \u4E0D\u7528\u65F6\u5199 none\u3002Few-shot: \u8760\u9CBC\u4E3B\u4F53\u53EF\u7528\u201CM 250 350 C 330 260 430 260 500 350 C 430 330 390 410 375 470 C 350 420 330 350 250 350 Z\u201D\uFF1B\u6D41\u7EBF\u53EF\u7528\u201CM 80 650 C 300 520 650 560 900 430 L 900 470 C 650 610 300 570 80 690 Z\u201D\u3002\u53CD\u4F8B\uFF1A\u7A7F\u8FC7\u5668\u4EF6\u3001\u7B49\u8DDD\u5706\u70B9\u9635\u5217\u3001\u5F00\u653E\u4E3B\u4F53\u8F6E\u5ED3\u3002${repairText}
\u7CBE\u786E\u573A\u666F JSON\uFF1A${JSON.stringify(compactScene(scene))}`;
  }
  async function svgToDataUrl(svg, mime = "image/png", maxPixels = 1400) {
    const xml = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([xml], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      await new Promise((ok, fail) => {
        img.onload = ok;
        img.onerror = fail;
        img.src = url;
      });
      const vb = svg.viewBox.baseVal;
      const scale = Math.min(maxPixels / vb.width, maxPixels / vb.height);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(vb.width * scale));
      canvas.height = Math.max(1, Math.round(vb.height * scale));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL(mime);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  async function callModel(config, scene, sceneImage2, theme, signal, repair) {
    const body = {
      model: config.model,
      temperature: Number(config.temperature),
      max_tokens: 5e3,
      reasoning: { effort: "none", exclude: true },
      response_format: { type: "json_schema", json_schema: ARTWORK_SCHEMA },
      messages: [{ role: "user", content: [{ type: "text", text: promptFor(scene, theme, repair) }, { type: "image_url", image_url: { url: sceneImage2 } }] }]
    };
    const response = await fetch(config.apiUrl, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}`, "HTTP-Referer": "https://pro.easyeda.com", "X-Title": "EasyEDA Color Silkscreen" }, body: JSON.stringify(body), signal });
    if (!response.ok) {
      let detail = "";
      try {
        detail = (await response.json())?.error?.message || "";
      } catch {
      }
      throw new Error(`API ${response.status}: ${detail || response.statusText}`);
    }
    const json = await response.json();
    const content = json?.choices?.[0]?.message?.content;
    if (!content) throw new Error("\u6A21\u578B\u6CA1\u6709\u8FD4\u56DE\u5185\u5BB9");
    return validateArtworkSpec(typeof content === "string" ? JSON.parse(content) : content);
  }
  function el(name, attrs = {}, textValue) {
    const n = document.createElementNS(SVG_NS, name);
    Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, String(v)));
    if (textValue !== void 0) n.textContent = textValue;
    return n;
  }
  function pathBBox(d) {
    const svg = el("svg");
    svg.style.position = "absolute";
    svg.style.visibility = "hidden";
    const p = el("path", { d });
    svg.append(p);
    document.body.append(svg);
    try {
      const b = p.getBBox();
      return { minX: b.x, minY: b.y, maxX: b.x + b.width, maxY: b.y + b.height };
    } finally {
      svg.remove();
    }
  }
  function conflictReport(spec, scene) {
    if (spec.style === "rainbow-circuit") return spec.paths.map((p) => ({ id: p.id, role: p.role, bbox: pathBBox(p.d), hits: circuitPathHits(p, spec, scene).map((k) => k.id), ratio: 0 }));
    return spec.paths.map((p) => {
      const b = pathBBox(p.d);
      const hits = scene.keepouts.filter((k) => boxesIntersect(b, k));
      const area = Math.max(1, (b.maxX - b.minX) * (b.maxY - b.minY));
      const overlap = hits.reduce((sum, k) => {
        const w = Math.max(0, Math.min(b.maxX, k.maxX) - Math.max(b.minX, k.minX));
        const h = Math.max(0, Math.min(b.maxY, k.maxY) - Math.max(b.minY, k.minY));
        return sum + w * h;
      }, 0);
      return { id: p.id, role: p.role, bbox: b, hits: hits.map((h) => h.id), ratio: Math.min(1, overlap / area) };
    });
  }
  function maskSpacing(scene, flux) {
    const unitsPerMm = scene.transform.sx / 0.0254;
    return flux ? { edge: 0.4 * unitsPerMm, gap: 0.35 * unitsPerMm } : { edge: Math.max(2, scene.viewBox.width * 6e-3), gap: 0 };
  }
  function createSvg(scene, spec, options2 = {}) {
    const { width, height } = scene.viewBox;
    const svg = el("svg", { viewBox: `0 0 ${width} ${height}`, "data-kind": "easyeda-color-artwork" });
    const defs = el("defs");
    const mask = el("mask", { id: "manufacturing-mask", maskUnits: "userSpaceOnUse", x: 0, y: 0, width, height });
    const { edge, gap } = maskSpacing(scene, spec?.model?.source === "flux");
    mask.append(el("path", { d: scene.boardPath, fill: "white", stroke: "black", "stroke-width": edge * 2, "fill-rule": "evenodd" }));
    const regionElement = (region, attrs = {}) => region.points?.length ? el("polygon", { points: regionPoints(region).map((p) => `${p.x},${p.y}`).join(" "), ...attrs }) : el("rect", { x: region.minX, y: region.minY, width: region.maxX - region.minX, height: region.maxY - region.minY, rx: region.manual ? 0 : Math.min(8, (region.maxX - region.minX) / 4), ...attrs });
    if (spec?.kind !== "raster" || options2.rasterView !== "raw") {
      const regions = maskRegions(scene, spec?.kind !== "raster" || spec.avoidKeepouts);
      regions.forEach((k) => mask.append(regionElement(k, { fill: "black", stroke: "black", "stroke-width": 2 * gap, "stroke-linejoin": "round" })));
    }
    defs.append(mask);
    svg.append(defs);
    svg.append(el("path", { d: scene.boardPath, fill: options2.transparent ? "none" : spec?.background || "#14202b", stroke: options2.transparent ? "none" : "#4c6378", "stroke-width": 2, "fill-rule": "evenodd" }));
    const original = el("g", { class: "original-art", "data-layer": "original" });
    const clipped = el("g", { mask: "url(#manufacturing-mask)", "data-layer": "artwork" });
    if (spec?.printBackground) clipped.append(el("path", { d: scene.boardPath, fill: spec.background, "fill-rule": "evenodd" }));
    if (spec?.kind === "raster") {
      const m = spec.mapping;
      const href = options2.rasterView === "raw" ? spec.rawDataUrl : spec.processedDataUrl;
      const attrs = { href, x: -m.offsetX * width / m.drawWidth, y: -m.offsetY * height / m.drawHeight, width: 512 * width / m.drawWidth, height: 512 * height / m.drawHeight, preserveAspectRatio: "none" };
      original.append(el("image", { ...attrs, href: spec.rawDataUrl }));
      clipped.append(el("image", attrs));
    } else (spec?.paths || []).forEach((p) => {
      const attrs = { d: p.d, fill: p.fill, stroke: p.stroke, "stroke-width": p.strokeWidth, opacity: p.opacity, "data-id": p.id, class: "art-path", "fill-rule": "evenodd" };
      original.append(el("path", attrs));
      clipped.append(el("path", attrs));
    });
    original.style.display = options2.showOriginal ? "" : "none";
    svg.append(original, clipped);
    const comps = el("g", { "data-layer": "components" });
    scene.components.forEach((c) => {
      comps.append(regionElement(c, { class: "component" }));
      comps.append(el("text", { x: c.minX + 4, y: c.minY + 14, fill: "#cbd5e1", "font-size": 11 }, `${c.designator || ""} ${c.category || ""}`));
    });
    comps.style.display = options2.showComponents === false ? "none" : "";
    svg.append(comps);
    const keeps = el("g", { "data-layer": "keepouts" });
    if (options2.showKeepouts !== false) {
      if (!options2.modelInput) scene.features.forEach((k) => keeps.append(regionElement(k, { class: "keepout", "data-type": k.type })));
      scene.keepouts.forEach((k) => keeps.append(regionElement(k, {
        class: k.manual ? "keepout manual" : "keepout",
        "data-type": k.type,
        "data-region": k.id,
        fill: "#ef4444"
      })));
    }
    svg.append(keeps);
    return svg;
  }
  function deepCopy(v) {
    return JSON.parse(JSON.stringify(v));
  }
  var state = {
    scene: null,
    spec: null,
    raster: null,
    history: [],
    selected: null,
    controller: null,
    localBusy: false,
    view: { x: 0, y: 0, w: 1e3, h: 600 },
    demo: false,
    boardBusy: false,
    canUndo: false,
    previews: /* @__PURE__ */ new Map()
  };
  var $ = (id) => document.getElementById(id);
  var keepoutEditor;
  async function loadConfig() {
    let saved = {};
    try {
      saved = globalThis.eda?.sys_Storage?.getExtensionUserConfig(CONFIG_KEY) || {};
      if (typeof saved === "string") saved = JSON.parse(saved);
    } catch {
    }
    const c = { ...DEFAULT_CONFIG, ...saved };
    ["apiUrl", "model", "apiKey", "temperature", "timeout", "modelMirror", "localModelSource", "importedModel", "localBackend", "localSeed", "localSteps", "localGuidance", "backgroundThreshold", "paletteSize", "rasterSaturation", "rasterOpacity"].forEach((k) => {
      if ($(k)) $(k).value = c[k];
    });
    $("avoidKeepouts").checked = c.avoidKeepouts === true;
    $("autoRepair").checked = c.autoRepair !== false;
    loadExtraSettings(saved, $);
    setEngine(c.engine === "cloud" ? "cloud" : "local");
    syncSettings(currentConfig(), $);
    return c;
  }
  function currentConfig() {
    return { ...readExtraSettings($), engine: $("localEngineBtn").classList.contains("active") ? "local" : "cloud", modelMirror: mirrorAddress($("mirrorPreset").value, $("modelMirror").value), localModelSource: $("localModelSource").value, importedModel: $("importedModel").value, localBackend: $("localBackend").value, avoidKeepouts: !$("avoidKeepouts").disabled && $("avoidKeepouts").checked, localSeed: Number($("localSeed").value) >>> 0, localSteps: Number($("localSteps").value), localGuidance: Number($("localGuidance").value), backgroundThreshold: Number($("backgroundThreshold").value), paletteSize: Number($("paletteSize").value), rasterSaturation: Number($("rasterSaturation").value), rasterOpacity: Number($("rasterOpacity").value), apiUrl: $("apiUrl").value.trim(), model: $("model").value.trim(), apiKey: $("apiKey").value.trim(), temperature: Number($("temperature").value), timeout: Number($("timeout").value), autoRepair: $("autoRepair").checked };
  }
  async function saveConfig() {
    const c = currentConfig();
    if (c.artworkStyle !== "rainbow-circuit" && c.engine === "cloud" && (c.cloudModelSource === "image" ? !c.imageApiUrl || !c.imageModel : !c.apiUrl || !c.model)) throw new Error("API URL \u548C\u6A21\u578B\u4E0D\u80FD\u4E3A\u7A7A");
    await eda.sys_Storage.setExtensionUserConfig(CONFIG_KEY, c);
    status("\u914D\u7F6E\u5DF2\u4FDD\u5B58");
  }
  function status(text) {
    $("status").textContent = text;
  }
  function options() {
    if (keepoutEditor?.active) return { showComponents: true, showKeepouts: true, rasterView: "processed" };
    return { showOriginal: $("showOriginal").checked, showComponents: $("showComponents").checked, showKeepouts: $("showKeepouts").checked, rasterView: $("rasterView").value };
  }
  function currentArtwork() {
    return state.raster || state.spec;
  }
  function setEngine(engine) {
    const local = engine === "local";
    $("localEngineBtn").classList.toggle("active", local);
    $("cloudEngineBtn").classList.toggle("active", !local);
    $("localSettings").hidden = !local;
    $("cloudSettings").hidden = local;
    $("rasterViewLabel").hidden = !state.raster;
    $("pathEditor").hidden = true;
    syncSettings(currentConfig(), $);
    if (state.scene) render();
  }
  function render() {
    if (!state.scene) return;
    $("rasterViewLabel").hidden = !state.raster;
    const artwork = currentArtwork();
    const svg = createSvg(state.scene, artwork, options());
    svg.setAttribute("viewBox", `${state.view.x} ${state.view.y} ${state.view.w} ${state.view.h}`);
    $("stage").replaceChildren(svg);
    $("emptyState").style.display = "none";
    if (!keepoutEditor?.active) svg.querySelectorAll(".art-path").forEach((p) => p.addEventListener("click", (e) => {
      e.stopPropagation();
      selectPath(p.dataset.id);
    }));
    if (state.spec) {
      const report = conflictReport(state.spec, state.scene);
      if ($("showConflicts").checked) {
        const g = el("g", { "data-layer": "conflicts" });
        report.filter((r) => r.hits.length).forEach((r) => g.append(el("rect", { x: r.bbox.minX, y: r.bbox.minY, width: r.bbox.maxX - r.bbox.minX, height: r.bbox.maxY - r.bbox.minY, class: "conflict" })));
        svg.append(g);
      }
      renderPathList(report);
      $("diagnostics").textContent = diagnosticText(report);
    } else if (state.raster) {
      $("pathList").replaceChildren();
      $("pathEditor").hidden = true;
      const r = state.raster;
      const lines = [
        `${r.backend === "cloud" ? "\u4E91\u7AEF\u56FE\u50CF" : "\u672C\u5730 ONNX"} \u6805\u683C\u4F5C\u54C1`,
        `\u6A21\u578B ${r.model.id}`,
        `revision ${r.model.revision}`,
        `\u540E\u7AEF ${r.backend} \xB7 ${r.steps} \u6B65 \xB7 seed ${r.seed}`
      ];
      if (r.imageLayout) lines.push(`UNet \u5185\u6838 ${r.unetKernelLayout || "unknown"} \xB7 VAE ${r.vaeBackend || "unknown"} \xB7 ${r.vaeDecodeMode || "unknown"} \xB7 \u8F93\u51FA ${r.declaredImageLayout || "unknown"} \u2192 ${r.imageLayout}`);
      if (r.scheduler) lines.push(`\u8C03\u5EA6\u5668 ${r.scheduler}`);
      if (r.conditioningDelta !== void 0) lines.push(`\u63D0\u793A\u8BCD\u6761\u4EF6\u5DEE ${r.conditioningDelta.toFixed(5)} \xB7 ${r.differingTokenCount} \u4E2A\u5DEE\u5F02 token`);
      if (r.constraintMode) lines.push(`\u7EA6\u675F ${r.constraintMode} \xB7 latent \u5F00\u653E\u7387 ${Math.round((r.latentSafeRatio ?? 1) * 100)}%`);
      if (r.processing?.focus) {
        const [x, y] = r.processing.focus;
        lines.push(`\u6784\u56FE\u5EFA\u8BAE\u4F4D\u7F6E \xB7 \u8DDD\u5DE6 ${Math.round(100 * x)}% \xB7 \u8DDD\u4E0A ${Math.round(100 * y)}%`);
      }
      lines.push("", r.avoidKeepouts ? `\u6309\u677F\u6846\u3001\u710A\u76D8\u3001\u5B54\u69FD\u548C${sideName(state.scene.side)}\u5668\u4EF6\u4F4D\u7F6E\u751F\u6210\u3002` : "\u6309\u677F\u6846\u3001\u710A\u76D8\u3001\u5B54\u69FD\u548C\u624B\u52A8\u907F\u8BA9\u533A\u88C1\u526A\u3002");
      $("diagnostics").textContent = lines.join("\n");
    } else {
      $("pathList").replaceChildren();
      $("diagnostics").textContent = "\u5C1A\u672A\u751F\u6210";
    }
    const scene = state.scene, count = (type) => scene.features.filter((f) => f.type === type).length;
    const view = scene.side === "bottom" ? "\u5E95\u5C42 \xB7 \u4ECE\u677F\u5E95\u770B" : "\u9876\u5C42 \xB7 \u4ECE\u677F\u9876\u770B";
    $("sceneStats").textContent = `${view}
\u677F\u9762 ${Math.round(scene.sourceBounds.maxX - scene.sourceBounds.minX)} \xD7 ${Math.round(scene.sourceBounds.maxY - scene.sourceBounds.minY)} mil
\u5668\u4EF6 ${scene.components.length} \xB7 \u710A\u76D8 ${count("pad")}
\u94BB\u5B54 ${count("hole")} \xB7 \u8FC7\u5B54 ${count("via")} \xB7 \u69FD ${count("slot")}
\u951A\u70B9 ${scene.anchors.map((a) => a.name).join("\u3001")}`;
    keepoutEditor?.renderOverlay(svg);
  }
  function diagnosticText(report) {
    const hit = report.filter((r) => r.hits.length);
    if (!hit.length) return "\u672A\u68C0\u6D4B\u5230\u907F\u8BA9\u533A\u51B2\u7A81\uFF0C\u5199\u56DE\u65F6\u4ECD\u4F1A\u5E94\u7528\u5236\u9020\u8499\u7248\u3002";
    const details = hit.map((r) => `${r.id} \xB7 ${r.hits.join(", ")}${r.ratio ? " (" + Math.round(r.ratio * 100) + "%)" : ""}`);
    return `${hit.length} \u6761\u8DEF\u5F84\u4E0E\u907F\u8BA9\u533A\u76F8\u4EA4\u3002
${details.join("\n")}

\u5199\u56DE\u65F6\u5C06\u88C1\u53BB\u76F8\u4EA4\u90E8\u5206\u3002`;
  }
  function renderPathList(report) {
    $("pathList").replaceChildren(...state.spec.paths.map((p) => {
      const r = report.find((x) => x.id === p.id);
      const n = document.createElement("div");
      const swatch = document.createElement("i");
      const name = document.createElement("span");
      const badge = document.createElement("small");
      n.className = `path-item${state.selected === p.id ? " selected" : ""}`;
      swatch.className = "swatch";
      badge.className = "badge";
      swatch.style.background = p.fill === "none" ? p.stroke : p.fill;
      name.textContent = p.id;
      badge.textContent = `${p.role}${r?.hits.length ? " \xB7 \u51B2\u7A81" : ""}`;
      n.append(swatch, name, badge);
      n.onclick = () => selectPath(p.id);
      return n;
    }));
  }
  function selectPath(id) {
    state.selected = id;
    const p = state.spec?.paths.find((x) => x.id === id);
    $("pathEditor").hidden = !p;
    if (p) {
      const item = conflictReport(state.spec, state.scene).find((r) => r.id === id);
      $("pathTitle").textContent = p.id;
      $("pathFill").value = p.fill === "none" ? "#ffffff" : p.fill;
      $("pathStroke").value = p.stroke === "none" ? "#000000" : p.stroke;
      $("pathOpacity").value = p.opacity;
      $("pathMeta").textContent = `\u89D2\u8272 ${p.role}\uFF1B${item?.hits.length ? `\u51B2\u7A81 ${item.hits.join("\u3001")}` : "\u65E0 BBOX \u51B2\u7A81"}`;
    }
    render();
  }
  function cloneArtwork() {
    return state.raster ? { type: "raster", value: { ...state.raster, rawRgba: new Uint8ClampedArray(state.raster.rawRgba), mask: new Uint8Array(state.raster.mask) } } : state.spec ? { type: "vector", value: deepCopy(state.spec) } : null;
  }
  function pushHistory() {
    const item = cloneArtwork();
    if (item) {
      state.history.push(item);
      if (state.history.length > 20) state.history.shift();
    }
  }
  function syncBoardControls() {
    const side = sideName($("silkscreenSide").value);
    const busy = state.boardBusy || state.localBusy;
    $("keepoutToolbar").hidden = !state.scene;
    $("editKeepoutsBtn").disabled = $("drawKeepoutBtn").disabled = busy;
    $("silkscreenSide").disabled = $("scanBtn").disabled = $("demoBtn").disabled = busy;
    $("generateBtn").disabled = busy || !state.scene;
    $("applyBtn").textContent = `\u5E94\u7528\u5230${side}`;
    $("applyBtn").title = state.demo ? "\u6F14\u793A\u677F\u4EC5\u7528\u4E8E\u9884\u89C8\uFF0C\u8BF7\u5237\u65B0\u677F\u9762\u8BFB\u53D6\u5B9E\u9645 PCB" : `\u5199\u56DE\u5F53\u524D PCB \u7684${side}\u5F69\u8272\u4E1D\u5370`;
    $("applyBtn").disabled = busy || !currentArtwork() || state.demo;
    $("undoApplyBtn").textContent = `\u64A4\u9500${side}\u5199\u56DE`;
    $("undoApplyBtn").disabled = busy || !state.canUndo;
    $("reprocessBtn").disabled = busy || !state.raster || state.raster.model.source === "flux";
  }
  async function boardAction(action) {
    if (state.boardBusy || state.localBusy) return;
    keepoutEditor?.finish();
    state.boardBusy = true;
    syncBoardControls();
    try {
      await action();
    } finally {
      state.boardBusy = false;
      syncBoardControls();
    }
  }
  function sameLayout(a, b) {
    return a.pcbId === b.pcbId && a.side === b.side && a.boardPath === b.boardPath && JSON.stringify(a.sourceBounds) === JSON.stringify(b.sourceBounds) && JSON.stringify(a.originalKeepouts) === JSON.stringify(b.originalKeepouts) && JSON.stringify(a.features) === JSON.stringify(b.features);
  }
  async function scan(useDemo = false) {
    const side = $("silkscreenSide").value;
    const name = sideName(side);
    if (state.demo !== useDemo) state.previews.clear();
    else if (state.scene && (currentArtwork() || state.scene.keepouts !== state.scene.originalKeepouts)) {
      const { scene, spec, raster } = state;
      state.previews.set(scene.side, { scene, spec, raster });
    }
    Object.assign(state, { demo: useDemo, scene: null, spec: null, raster: null, selected: null, history: [], canUndo: false });
    $("pathEditor").hidden = $("rasterViewLabel").hidden = true;
    $("stage").replaceChildren();
    $("pathList").replaceChildren();
    $("sceneStats").textContent = "\u2014";
    $("diagnostics").textContent = "\u5C1A\u672A\u751F\u6210";
    try {
      status(`\u6B63\u5728\u8BFB\u53D6${name}\u2026`);
      const scene = useDemo ? demoScene(side) : await readEasyEdaScene(side);
      state.scene = scene;
      const saved = state.previews.get(side);
      state.previews.delete(side);
      const restored = saved && sameLayout(saved.scene, scene);
      if (restored) {
        state.scene = saved.scene;
        state.spec = saved.spec;
        state.raster = saved.raster;
      }
      if (!useDemo) state.canUndo = Boolean(await appliedResult(scene).catch(() => void 0));
      fit();
      const source = useDemo ? "\u6F14\u793A\u677F\uFF08\u4EC5\u9884\u89C8\uFF09" : "PCB";
      const detail = saved ? restored ? "\uFF0C\u5DF2\u6062\u590D\u9884\u89C8" : "\uFF0C\u5E03\u5C40\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u751F\u6210" : "";
      status(`\u5DF2\u8BFB\u53D6 ${source} ${name}${detail}`);
    } catch (e) {
      state.scene = state.spec = state.raster = null;
      status(`\u8BFB\u53D6\u5931\u8D25\uFF1A${e.message}`);
      $("emptyState").style.display = "flex";
    }
  }
  function createManufacturingMask(scene, size = 512, avoidKeepouts = true, flux = false) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const scale = Math.min(size / scene.viewBox.width, size / scene.viewBox.height);
    const drawWidth = scene.viewBox.width * scale, drawHeight = scene.viewBox.height * scale;
    const offsetX = (size - drawWidth) / 2, offsetY = (size - drawHeight) / 2;
    const { edge, gap } = maskSpacing(scene, flux);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, size, size);
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);
    ctx.fillStyle = "#fff";
    ctx.strokeStyle = "#000";
    ctx.lineJoin = "round";
    ctx.lineWidth = edge * 2;
    const board = new Path2D(scene.boardPath);
    ctx.fill(board, "evenodd");
    ctx.stroke(board);
    ctx.fillStyle = "#000";
    ctx.lineWidth = Math.max(2 * gap, 1 / scale);
    for (const region of maskRegions(scene, avoidKeepouts)) {
      const points = regionPoints(region);
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
      ctx.closePath();
      ctx.fill();
      if (gap || !region.manual && region.type !== "component") ctx.stroke();
    }
    const mask = rgbaPixelsToMask(ctx.getImageData(0, 0, size, size).data, size * size);
    return { mask, mapping: { offsetX, offsetY, drawWidth, drawHeight, scale } };
  }
  function updateKeepouts(regions) {
    const scene = withKeepouts(state.scene, regions);
    const r = state.raster;
    if (r) {
      const flux = r.model.source === "flux";
      const { mask } = createManufacturingMask(scene, 512, r.avoidKeepouts, flux);
      const processedDataUrl = flux ? globalThis.EdaLocalOnnx.rgbaToDataUrl(applyFluxMask(r.rawRgba, mask), 512, 512) : globalThis.EdaLocalOnnx.processLocalRaster(r.rawRgba, mask, r.processing);
      state.raster = { ...r, mask, processedDataUrl };
    }
    state.scene = scene;
    render();
    status(currentArtwork() ? "\u5DF2\u6309\u65B0\u907F\u8BA9\u533A\u88C1\u526A\uFF0C\u91CD\u65B0\u751F\u6210\u53EF\u8C03\u6574\u6784\u56FE" : "\u5DF2\u66F4\u65B0\u5F53\u524D\u9762\u7684\u907F\u8BA9\u533A");
  }
  async function sceneImage(withArtwork = false) {
    const svg = createSvg(state.scene, withArtwork ? state.spec : null, { showComponents: false, showKeepouts: true, modelInput: true });
    if (withArtwork && state.spec) {
      const report = conflictReport(state.spec, state.scene);
      const g = el("g", { "data-layer": "repair-conflicts" });
      report.filter((r) => r.hits.length).forEach((r) => g.append(el("rect", { x: r.bbox.minX, y: r.bbox.minY, width: r.bbox.maxX - r.bbox.minX, height: r.bbox.maxY - r.bbox.minY, fill: "#ff000088", stroke: "#ff0000", "stroke-width": 5 })));
      svg.append(g);
    }
    return svgToDataUrl(svg, "image/png", 1200);
  }
  async function generateCloud() {
    if (!state.scene) return;
    const config = currentConfig();
    if (!config.apiKey) {
      status("\u8BF7\u5148\u586B\u5199 API Key");
      $("apiKey").focus();
      return;
    }
    if (currentArtwork()) pushHistory();
    state.controller = new AbortController();
    const timer = setTimeout(() => state.controller.abort(new DOMException("60 \u79D2\u8D85\u65F6", "TimeoutError")), Math.max(10, config.timeout) * 1e3);
    $("cancelBtn").disabled = false;
    status("\u6A21\u578B\u6B63\u5728\u751F\u6210\uFF0C\u4FDD\u7559\u4E0A\u4E00\u7248\u9884\u89C8\u2026");
    try {
      const image = await sceneImage(false);
      let spec = await callModel(config, state.scene, image, $("themePrompt").value, state.controller.signal);
      state.spec = spec;
      state.raster = null;
      render();
      let report = conflictReport(spec, state.scene);
      const severe = report.filter((r) => r.role === "hero" && r.ratio > 0.16 || r.ratio > 0.32);
      if (config.autoRepair && severe.length) {
        status(`\u4E3B\u4F53\u51B2\u7A81\u8F83\u91CD\uFF0C\u6B63\u5728\u6267\u884C\u552F\u4E00\u4E00\u6B21\u89C6\u89C9\u4FEE\u590D\u2026`);
        const repairImage = await sceneImage(true);
        spec = await callModel(config, state.scene, repairImage, $("themePrompt").value, state.controller.signal, severe.map((r) => ({ pathId: r.id, hitIds: r.hits, suggestedDirection: suggestDirection(r.bbox, state.scene) })));
        state.spec = spec;
        state.raster = null;
        render();
        report = conflictReport(spec, state.scene);
      }
      status(`\u751F\u6210\u5B8C\u6210\uFF1A${spec.paths.length} \u6761\u8DEF\u5F84\uFF0C${report.filter((r) => r.hits.length).length} \u6761\u7ECF\u5236\u9020\u8499\u7248\u88C1\u526A`);
    } catch (e) {
      if (e.name === "AbortError" || e.name === "TimeoutError") status("\u751F\u6210\u5DF2\u53D6\u6D88\u6216\u8D85\u65F6\uFF0C\u4E0A\u4E00\u6709\u6548\u7248\u672C\u5DF2\u4FDD\u7559");
      else status(`\u751F\u6210\u5931\u8D25\uFF1A${e.message}`);
    } finally {
      clearTimeout(timer);
      state.controller = null;
      $("cancelBtn").disabled = true;
    }
  }
  function suggestDirection(b, scene) {
    const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
    return `${cx < scene.viewBox.width / 2 ? "right" : "left"}-${cy < scene.viewBox.height / 2 ? "down" : "up"}`;
  }
  function processingOptions() {
    return { backgroundThreshold: Number($("backgroundThreshold").value), paletteSize: Number($("paletteSize").value), saturation: Number($("rasterSaturation").value), opacity: Number($("rasterOpacity").value) };
  }
  async function selectedModel(config) {
    if (config.localModelSource === "imported") {
      const record = globalThis.EdaLocalOnnx.listImportedModels().find((item) => item.id === config.importedModel);
      if (!record?.manifest) throw new Error("\u8BF7\u5BFC\u5165\u5E76\u9009\u62E9\u5B8C\u6574\u6A21\u578B\u76EE\u5F55\uFF1B\u65E7\u5BFC\u5165\u8BB0\u5F55\u9700\u8981\u91CD\u65B0\u5BFC\u5165");
      return record.manifest;
    }
    return globalThis.EdaLocalOnnx.resolveRemoteModel(config.localModelPreset, config.customModelUrl, config.modelMirror, state.controller?.signal);
  }
  function bindSettings() {
    $("artworkStyle").onchange = () => syncSettings(currentConfig(), $);
    $("circuitRandomBtn").onclick = () => {
      $("circuitSeed").value = crypto.getRandomValues(new Uint32Array(1))[0];
    };
    for (const id of ["localModelSource", "localModelPreset", "mirrorPreset", "customModelUrl", "modelMirror", "importedModel", "cloudModelSource"]) $(id).addEventListener("change", () => {
      syncSettings(currentConfig(), $);
      refreshModelStatus().catch((e) => {
        $("modelStatus").textContent = e.message;
      });
    });
  }
  async function generateCloudImage() {
    if (!state.scene) return;
    const config = currentConfig();
    state.controller = new AbortController();
    const signal = state.controller.signal;
    const timer = setTimeout(() => state.controller?.abort(new DOMException("\u56FE\u50CF\u751F\u6210\u8D85\u65F6", "TimeoutError")), Math.max(10, config.timeout) * 1e3);
    $("cancelBtn").disabled = false;
    status("\u4E91\u7AEF\u56FE\u50CF\u751F\u6210\u4E2D\uFF0C\u4FDD\u7559\u4E0A\u4E00\u7248\u9884\u89C8\u2026");
    try {
      const result = await requestCloudImage(config, $("themePrompt").value, signal);
      if (signal.aborted) throw signal.reason;
      const output = createManufacturingMask(state.scene, 512, false), process = processingOptions();
      const processedDataUrl = globalThis.EdaLocalOnnx.processLocalRaster(result.rgba, output.mask, process);
      pushHistory();
      state.raster = { kind: "raster", title: "Cloud Image Artwork", ...result, rawRgba: result.rgba, processedDataUrl, mask: output.mask, mapping: output.mapping, avoidKeepouts: false, backend: "cloud", steps: 0, seed: 0, processing: process, model: { id: config.imageModel, revision: "cloud", source: "cloud-image" } };
      state.spec = null;
      state.selected = null;
      render();
      status("\u4E91\u7AEF\u56FE\u50CF\u751F\u6210\u5B8C\u6210");
    } catch (e) {
      status(`\u4E91\u7AEF\u56FE\u50CF\u751F\u6210\u5931\u8D25\u6216\u5DF2\u53D6\u6D88\uFF1A${e.message}\uFF1B\u4E0A\u4E00\u4F5C\u54C1\u5DF2\u4FDD\u7559`);
    } finally {
      clearTimeout(timer);
      state.controller = null;
      $("cancelBtn").disabled = true;
    }
  }
  function localPrompt(text) {
    const pairs = [["\u6D77\u6D0B\u751F\u7269", "ocean life"], ["\u8760\u9CBC", "manta ray"], ["\u9B54\u9B3C\u9C7C", "manta ray"], ["\u9CB8\u9C7C", "whale"], ["\u9CA8\u9C7C", "shark"], ["\u7AE0\u9C7C", "octopus"], ["\u6C34\u6BCD", "jellyfish"], ["\u673A\u5668\u4EBA", "robot"], ["\u5B87\u822A\u5458", "astronaut"], ["\u732B", "cat"], ["\u9F99", "dragon"], ["\u82B1", "flowers"], ["\u6D41\u7EBF", "flowing ribbons"], ["\u661F\u7A7A", "starry sky"], ["\u8D5B\u535A\u670B\u514B", "cyberpunk"], ["\u7EA2\u8272", "red"], ["\u84DD\u8272", "blue"], ["\u7EFF\u8272", "green"], ["\u9EC4\u8272", "yellow"], ["\u7D2B\u8272", "purple"], ["\u6A59\u8272", "orange"]];
    let translated = text;
    for (const [source, target] of pairs) translated = translated.replaceAll(source, ` ${target} `);
    translated = translated.replace(/\b(?:PCB|printed circuit board|circuit board|silkscreen)\b/gi, " ");
    const hasChinese = /[\u3400-\u9fff]/u.test(translated);
    return { text: `${translated}. one large coherent subject made of broad continuous filled color regions, smooth bold contours, full-canvas flat poster illustration, background entirely solid black, 3 to 6 vivid solid colors, no text, no background texture`, hasUnsupportedChinese: hasChinese };
  }
  function progressText(p) {
    if (p.phase === "generate") return `\u672C\u5730\u53BB\u566A ${p.current}/${p.totalSteps}`;
    if (p.file && p.total) {
      const percent = Math.min(100, Math.round((p.loaded || 0) / p.total * 100));
      $("modelProgress").value = percent / 100;
      const speed = p.speed ? ` \xB7 ${formatBytes(p.speed)}/s` : "";
      const files = p.totalFiles ? `[${p.index}/${p.totalFiles}] ` : "";
      return `${files}${p.file} \xB7 ${percent}%${speed}`;
    }
    return p.message || p.phase;
  }
  function localSource(config) {
    if (config.localModelSource === "imported") {
      if (!config.importedModel) throw new Error("\u8BF7\u5148\u5BFC\u5165\u5E76\u9009\u62E9\u5B8C\u6574\u6A21\u578B\u76EE\u5F55");
      return { type: "imported", modelId: config.importedModel };
    }
    return { type: "remote", mirror: config.modelMirror || DEFAULT_CONFIG.modelMirror, manifest: config.resolvedManifest };
  }
  async function ensureLocalModel(config, verify = false) {
    const { signal } = state.controller;
    config.resolvedManifest = await selectedModel(config);
    signal.throwIfAborted();
    if (config.localModelSource === "imported") {
      if (config.resolvedManifest.pipeline === "flux") {
        const cached = await globalThis.EdaLocalOnnx.defaultModelStatus(config.resolvedManifest);
        signal.throwIfAborted();
        if (!cached.complete) throw new Error("FLUX.2 \u7F13\u5B58\u4E0D\u5B8C\u6574\uFF0C\u8BF7\u91CD\u65B0\u5BFC\u5165\u6A21\u578B\u76EE\u5F55");
      }
      return;
    }
    if (!verify) {
      const cached = await globalThis.EdaLocalOnnx.defaultModelStatus(config.resolvedManifest);
      signal.throwIfAborted();
      if (cached.complete) return;
    }
    ++modelStatusRevision;
    status("\u6B63\u5728\u4E0B\u8F7D\u5E76\u6821\u9A8C\u6A21\u578B\uFF0C\u53EF\u968F\u65F6\u53D6\u6D88\u2026");
    await globalThis.EdaLocalOnnx.downloadDefaultModel(config.modelMirror, (p) => {
      $("modelStatus").textContent = progressText(p);
    }, config.resolvedManifest);
    await refreshModelStatus();
    signal.throwIfAborted();
  }
  async function generateFluxArtwork(config, signal) {
    const prompt = $("themePrompt").value.trim();
    if (!prompt) throw new Error("\u8BF7\u586B\u5199\u4E3B\u9898\u63D0\u793A");
    const output = createManufacturingMask(state.scene, 512, true, true);
    const board = fluxMask(output);
    await ensureLocalModel(config);
    signal.throwIfAborted();
    ++modelStatusRevision;
    $("modelProgress").removeAttribute("value");
    $("modelStatus").textContent = "\u6B63\u5728\u52A0\u8F7D FLUX.2\u2026";
    status("\u6B63\u5728\u6D4F\u89C8\u5668\u4E2D\u751F\u6210 FLUX.2 \u4E1D\u5370\u2026");
    try {
      const result = await globalThis.EdaLocalOnnx.generateFlux({
        prompt,
        seed: config.localSeed,
        backend: config.localBackend,
        source: localSource(config),
        ...board,
        onProgress: (p) => {
          const message = progressText(p);
          if (p.phase === "load" && p.total) $("modelProgress").value = p.loaded / p.total;
          $("modelStatus").textContent = message;
          status(message);
        }
      });
      signal.throwIfAborted();
      const raster = fluxRaster(result, output, config.resolvedManifest);
      $("modelProgress").value = 1;
      $("modelStatus").textContent = "FLUX.2 Klein 4B \xB7 " + result.backend + " \xB7 " + result.steps + " \u6B65";
      return raster;
    } catch (e) {
      $("modelProgress").value = 0;
      $("modelStatus").textContent = signal.aborted ? "\u5DF2\u53D6\u6D88\u751F\u6210" : e.message;
      signal.throwIfAborted();
      throw e;
    }
  }
  async function generateSdArtwork(config) {
    await ensureLocalModel(config);
    state.controller.signal.throwIfAborted();
    config.avoidKeepouts = config.avoidKeepouts && globalThis.EdaLocalOnnx.isInpainting(config.resolvedManifest);
    const outputPkg = createManufacturingMask(state.scene, 512, config.avoidKeepouts);
    const prompt = localPrompt($("themePrompt").value);
    status(prompt.hasUnsupportedChinese ? "\u6B63\u5728\u672C\u5730\u751F\u6210\uFF1B\u672C\u5730\u6A21\u578B\u4E0D\u7406\u89E3\u7684\u4E2D\u6587\u8BCD\u53EF\u80FD\u88AB\u5FFD\u7565\uFF0C\u5EFA\u8BAE\u6539\u7528\u82F1\u6587\u2026" : "\u6B63\u5728\u672C\u5730\u751F\u6210\uFF1BPCB \u6570\u636E\u4E0D\u4F1A\u79BB\u5F00\u8BBE\u5907\u2026");
    const result = await globalThis.EdaLocalOnnx.generateLocal({ prompt: prompt.text, negativePrompt: "text, letters, typography, thin parallel lines, vertical stripes, barcode, hatching, crosshatch, grid, checkerboard, mosaic, tiled pattern, repeating texture, scanlines, glitch, noise, malformed, blurry", seed: config.localSeed, steps: config.localSteps, guidance: config.localGuidance, backend: config.localBackend, avoidKeepouts: config.avoidKeepouts, source: localSource(config), mask: outputPkg.mask, onProgress: (p) => status(progressText(p)) });
    const process = processingOptions();
    const processedDataUrl = globalThis.EdaLocalOnnx.processLocalRaster(result.rgba, outputPkg.mask, process);
    return { kind: "raster", title: "Local ONNX Artwork", rawDataUrl: result.rawDataUrl, processedDataUrl, rawRgba: result.rgba, mask: outputPkg.mask, mapping: outputPkg.mapping, avoidKeepouts: config.avoidKeepouts, seed: result.seed, steps: result.steps, backend: result.backend, unetKernelLayout: result.unetKernelLayout, vaeBackend: result.vaeBackend, vaeDecodeMode: result.vaeDecodeMode, imageLayout: result.imageLayout, declaredImageLayout: result.declaredImageLayout, scheduler: result.scheduler, conditioningDelta: result.conditioningDelta, differingTokenCount: result.differingTokenCount, latentSafeRatio: result.latentSafeRatio, constraintMode: result.constraintMode, processing: process, model: { id: config.localModelSource === "imported" ? config.importedModel : config.resolvedManifest.id, revision: config.localModelSource === "imported" ? "imported" : config.resolvedManifest.revision, source: config.localModelSource } };
  }
  async function generateLocalArtwork() {
    if (!state.scene || state.localBusy) return;
    const config = currentConfig(), flux = isFluxPreset(config);
    $("cancelBtn").disabled = false;
    state.localBusy = true;
    state.controller = new AbortController();
    if (flux) {
      $("localSettings").closest("aside").inert = true;
    }
    try {
      if (!globalThis.EdaLocalOnnx) throw new Error("\u672C\u5730\u63A8\u7406\u6A21\u5757\u672A\u52A0\u8F7D");
      const result = flux ? await generateFluxArtwork(config, state.controller.signal) : await generateSdArtwork(config);
      state.controller.signal.throwIfAborted();
      pushHistory();
      state.raster = result;
      state.spec = null;
      state.selected = null;
      render();
      localStorage.setItem("easyedaColor.recentArtwork.v1", JSON.stringify({ kind: "raster", seed: result.seed, steps: result.steps, backend: result.backend, model: result.model, createdAt: (/* @__PURE__ */ new Date()).toISOString() }));
      status(`\u672C\u5730\u751F\u6210\u5B8C\u6210\uFF1A${result.backend} \xB7 ${result.steps} \u6B65 \xB7 seed ${result.seed}`);
    } catch (e) {
      status(e.name === "AbortError" ? "\u672C\u5730\u751F\u6210\u5DF2\u53D6\u6D88\uFF0C\u4E0A\u4E00\u4F5C\u54C1\u5DF2\u4FDD\u7559" : `\u672C\u5730\u751F\u6210\u5931\u8D25\uFF1A${e.message}\u3002\u4E0A\u4E00\u4F5C\u54C1\u5DF2\u4FDD\u7559\u3002`);
    } finally {
      if (flux) {
        $("localSettings").closest("aside").inert = false;
      }
      state.controller = null;
      state.localBusy = false;
      $("cancelBtn").disabled = true;
    }
  }
  function reprocessRaster() {
    if (!state.raster || state.raster.model.source === "flux") return;
    pushHistory();
    const process = processingOptions();
    state.raster.processedDataUrl = globalThis.EdaLocalOnnx.processLocalRaster(state.raster.rawRgba, state.raster.mask, process);
    state.raster.processing = process;
    render();
    status("\u5DF2\u91CD\u65B0\u5904\u7406\u5E76\u518D\u6B21\u5E94\u7528\u5236\u9020\u8499\u7248");
  }
  async function generateCircuit() {
    if (!state.scene) return;
    status("\u6B63\u5728\u6309\u5668\u4EF6\u5E03\u5C40\u89C4\u5212\u5F69\u8679\u88C5\u9970\u8D70\u7EBF\u2026");
    await new Promise((resolve) => setTimeout(resolve, 30));
    try {
      const c = currentConfig(), ctx = document.createElement("canvas").getContext("2d"), board = new Path2D(state.scene.boardPath);
      const spec = generateCircuitArtwork(state.scene, {
        seed: c.circuitSeed,
        density: c.circuitDensity,
        lineWidth: c.circuitLineWidth,
        clearance: c.circuitClearance,
        isInside: (x, y, r) => [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, r], [r, -r], [-r, -r]].every(([dx, dy]) => ctx.isPointInPath(board, x + dx, y + dy, "evenodd"))
      });
      pushHistory();
      state.spec = spec;
      state.raster = null;
      state.selected = null;
      render();
      status(`\u5F69\u8679\u7535\u8DEF\u5B8C\u6210\uFF1A${spec.routeCount} \u6761\u88C5\u9970\u8D70\u7EBF \xB7 seed ${spec.seed} \xB7 \u5DF2\u6309\u907F\u8BA9\u533A\u7ED5\u884C`);
    } catch (e) {
      status(`\u5F69\u8679\u7535\u8DEF\u751F\u6210\u5931\u8D25\uFF1A${e.message}\uFF1B\u4E0A\u4E00\u4F5C\u54C1\u4FDD\u7559`);
    }
  }
  async function generate() {
    if (state.localBusy) return;
    if (currentConfig().artworkStyle === "rainbow-circuit") return generateCircuit();
    return currentConfig().engine === "local" ? generateLocalArtwork() : currentConfig().cloudModelSource === "image" ? generateCloudImage() : generateCloud();
  }
  function cancelGeneration() {
    state.controller?.abort();
    if (state.localBusy) {
      globalThis.EdaLocalOnnx?.cancelLocal();
      status("\u6B63\u5728\u53D6\u6D88\u672C\u5730\u64CD\u4F5C\u2026");
    }
  }
  async function renderArtworkPng() {
    const svg = createSvg(state.scene, currentArtwork(), { transparent: true, showComponents: false, showKeepouts: false, rasterView: "processed" });
    let size = 1800, data;
    do {
      data = await svgToDataUrl(svg, "image/png", size);
      size = Math.floor(size * 0.72);
    } while (Math.ceil((data.length - data.indexOf(",") - 1) * 0.75) > 2 * 1024 * 1024 && size > 500);
    if (Math.ceil((data.length - data.indexOf(",") - 1) * 0.75) > 2 * 1024 * 1024) throw new Error("PNG \u65E0\u6CD5\u538B\u7F29\u5230 2 MiB \u5185");
    return data;
  }
  async function applyToPcb() {
    const { scene, spec, raster } = state;
    if (!scene || !currentArtwork() || state.demo) return;
    const name = sideName(scene.side);
    try {
      status(`\u6B63\u5728\u6E32\u67D3\u5E76\u5199\u56DE${name}\u5F69\u8272\u4E1D\u5370\u2026`);
      const config = currentConfig();
      const artwork = raster ? {
        kind: "raster",
        seed: raster.seed,
        steps: raster.steps,
        backend: raster.backend,
        processing: raster.processing,
        model: raster.model,
        mapping: raster.mapping
      } : spec;
      const svg = spec ? new XMLSerializer().serializeToString(createSvg(scene, spec, { transparent: true, showComponents: false, showKeepouts: false })) : void 0;
      const metadata = {
        type: raster ? "raster" : "vector",
        svg,
        artwork,
        scene: compactScene(scene),
        parameters: { engine: config.engine, model: raster?.model || config.model, theme: $("themePrompt").value, createdAt: (/* @__PURE__ */ new Date()).toISOString() }
      };
      const result = await writeSilkscreen(scene, await renderArtworkPng(), metadata, raster);
      state.canUndo = true;
      status(`\u5DF2\u5199\u56DE\u5E76\u9501\u5B9A${name}\u5F69\u8272\u4E1D\u5370 \xB7 ${result.warning || result.filename}`);
    } catch (e) {
      status(`\u5199\u56DE\u5931\u8D25\uFF1A${e.message}`);
    }
  }
  async function undoApply() {
    if (!state.scene || state.demo) return;
    const name = sideName(state.scene.side);
    try {
      const removed = await undoSilkscreen(state.scene);
      state.canUndo = false;
      status(removed ? `\u5DF2\u64A4\u9500\u672C\u6269\u5C55\u5728${name}\u7684\u5199\u56DE` : `${name}\u6CA1\u6709\u53EF\u64A4\u9500\u7684\u5199\u56DE\u8BB0\u5F55`);
    } catch (e) {
      status(`\u64A4\u9500\u5931\u8D25\uFF1A${e.message}`);
    }
  }
  function fit() {
    if (!state.scene) return;
    state.view = { x: 0, y: 0, w: state.scene.viewBox.width, h: state.scene.viewBox.height };
    render();
  }
  function zoom(factor) {
    const v = state.view, cx = v.x + v.w / 2, cy = v.y + v.h / 2;
    v.w *= factor;
    v.h *= factor;
    v.x = cx - v.w / 2;
    v.y = cy - v.h / 2;
    render();
  }
  function bindPan() {
    let start;
    const stage = $("stage");
    stage.onpointerdown = (e) => {
      if (!state.scene || e.button !== 0 || keepoutEditor.pointerDown(e)) return;
      const scale = stage.querySelector("svg").getScreenCTM().a;
      start = { x: e.clientX, y: e.clientY, v: { ...state.view }, scale };
      stage.setPointerCapture(e.pointerId);
      stage.classList.add("dragging");
    };
    stage.onpointermove = (e) => {
      if (!start || !state.scene) return;
      state.view.x = start.v.x - (e.clientX - start.x) / start.scale;
      state.view.y = start.v.y - (e.clientY - start.y) / start.scale;
      render();
    };
    stage.onpointerup = stage.onpointercancel = stage.onlostpointercapture = () => {
      start = null;
      stage.classList.remove("dragging");
    };
    stage.onwheel = (e) => {
      e.preventDefault();
      if (state.scene && !keepoutEditor.dragging) zoom(e.deltaY > 0 ? 1.12 : 0.89);
    };
  }
  function formatBytes(value) {
    return value >= 1e9 ? `${(value / 1e9).toFixed(2)} GB` : `${(value / 1e6).toFixed(1)} MB`;
  }
  async function refreshImportedModels() {
    const records = globalThis.EdaLocalOnnx?.listImportedModels?.() || [];
    const select = $("importedModel"), selected = select.value;
    select.replaceChildren(...records.map((record) => {
      const option = document.createElement("option");
      option.value = record.id;
      option.dataset.pipeline = record.manifest?.pipeline || "";
      option.textContent = `${record.name} \xB7 ${formatBytes(record.size)}`;
      return option;
    }));
    if (records.some((r) => r.id === selected)) select.value = selected;
    if (!records.length) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "\u5C1A\u672A\u5BFC\u5165";
      select.append(option);
    }
  }
  var modelStatusRevision = 0;
  async function refreshModelStatus() {
    if (!globalThis.EdaLocalOnnx) return;
    const revision = ++modelStatusRevision;
    const config = currentConfig();
    syncSettings(config, $);
    if (config.localModelSource === "imported") {
      const record = globalThis.EdaLocalOnnx.listImportedModels().find((r) => r.id === config.importedModel);
      $("modelProgress").value = record ? 1 : 0;
      $("modelStatus").textContent = record ? `\u672C\u5730\u6A21\u578B\uFF1A${record.name} \xB7 ${formatBytes(record.size)}` : "\u8BF7\u9009\u62E9\u672C\u5730\u6A21\u578B\u76EE\u5F55";
      return;
    }
    if (config.localModelPreset === "custom") {
      $("modelProgress").value = 0;
      $("modelStatus").textContent = "\u70B9\u51FB\u4E0B\u8F7D/\u6821\u9A8C\uFF0C\u89E3\u6790\u81EA\u5B9A\u4E49\u6A21\u578B\u94FE\u63A5\u5E76\u68C0\u67E5\u7F13\u5B58";
      return;
    }
    const manifest = await selectedModel(config);
    const value = await globalThis.EdaLocalOnnx.defaultModelStatus(manifest);
    if (revision !== modelStatusRevision) return;
    $("modelProgress").value = value.total ? value.cached / value.total : 0;
    $("modelStatus").textContent = `${manifest.displayName} \xB7 ${value.complete ? "\u5DF2\u7F13\u5B58" : "\u5DF2\u7F13\u5B58 " + formatBytes(value.cached) + " /"} ${formatBytes(value.total)}`;
  }
  async function transferModel(transfer) {
    if (state.boardBusy || state.localBusy) return;
    state.controller = new AbortController();
    state.localBusy = true;
    $("localSettings").inert = true;
    syncBoardControls();
    $("cancelBtn").disabled = false;
    try {
      await transfer(state.controller.signal);
    } finally {
      state.controller = null;
      state.localBusy = false;
      $("localSettings").inert = false;
      syncBoardControls();
      $("cancelBtn").disabled = true;
    }
  }
  async function downloadModel() {
    try {
      await transferModel(async () => {
        await ensureLocalModel(currentConfig(), true);
        status("\u6A21\u578B\u4E0B\u8F7D\u548C SHA-256 \u6821\u9A8C\u5B8C\u6210\uFF0C\u53EF\u79BB\u7EBF\u751F\u6210");
      });
    } catch (e) {
      status(e.name === "AbortError" ? "\u5DF2\u53D6\u6D88\u4E0B\u8F7D\uFF0C\u5DF2\u7F13\u5B58\u6587\u4EF6\u53EF\u7EE7\u7EED\u4F7F\u7528" : `\u6A21\u578B\u4E0B\u8F7D\u5931\u8D25\uFF1A${e.message}`);
      await refreshModelStatus().catch((error) => {
        $("modelStatus").textContent = error.message;
      });
    }
  }
  async function importModel(event) {
    const files = event.target.files;
    if (!files?.length) return;
    try {
      await transferModel(async (signal) => {
        ++modelStatusRevision;
        $("modelProgress").value = 0;
        status("\u6B63\u5728\u5BFC\u5165\u5E76\u6821\u9A8C\u6A21\u578B\u76EE\u5F55\u2026");
        const record = await globalThis.EdaLocalOnnx.importModelFolder(files, (p) => {
          $("modelStatus").textContent = progressText(p);
        }, signal);
        await refreshImportedModels();
        $("importedModel").value = record.id;
        $("localModelSource").value = "imported";
        status(`\u5DF2\u5BFC\u5165 ${record.name}\uFF08${formatBytes(record.size)}\uFF09`);
      });
    } catch (e) {
      status(e.name === "AbortError" ? "\u5DF2\u53D6\u6D88\u5BFC\u5165" : `\u5BFC\u5165\u5931\u8D25\uFF1A${e.message}`);
    } finally {
      event.target.value = "";
      await refreshModelStatus().catch((error) => {
        $("modelStatus").textContent = error.message;
      });
    }
  }
  async function deleteModel() {
    const id = $("importedModel").value;
    if (!id) {
      status("\u6CA1\u6709\u53EF\u5220\u9664\u7684\u5BFC\u5165\u6A21\u578B");
      return;
    }
    await globalThis.EdaLocalOnnx.deleteImportedModel(id);
    await refreshImportedModels();
    await refreshModelStatus();
    status("\u5DF2\u5220\u9664\u6240\u9009\u5BFC\u5165\u6A21\u578B\u53CA\u5176\u4E13\u7528\u7F13\u5B58");
  }
  async function init() {
    const loaded = await loadConfig();
    await refreshImportedModels();
    if (loaded.importedModel) $("importedModel").value = loaded.importedModel;
    await refreshModelStatus().catch((e) => {
      $("modelStatus").textContent = `\u7F13\u5B58\u68C0\u67E5\u5931\u8D25\uFF1A${e.message}`;
    });
    keepoutEditor = bindKeepoutEditor({ $, el, state, render, fit, update: updateKeepouts, status });
    bindPan();
    bindSettings();
    $("silkscreenSide").onchange = () => boardAction(() => scan(state.demo));
    $("scanBtn").onclick = () => boardAction(() => scan(false));
    $("demoBtn").onclick = () => boardAction(() => scan(true));
    $("saveConfigBtn").onclick = () => saveConfig().catch((e) => status(e.message));
    $("generateBtn").onclick = () => boardAction(generate);
    $("cancelBtn").onclick = cancelGeneration;
    $("applyBtn").onclick = () => boardAction(applyToPcb);
    $("undoApplyBtn").onclick = () => boardAction(undoApply);
    $("localEngineBtn").onclick = () => setEngine("local");
    $("cloudEngineBtn").onclick = () => setEngine("cloud");
    $("downloadModelBtn").onclick = downloadModel;
    $("importModelInput").onchange = importModel;
    $("deleteModelBtn").onclick = () => deleteModel().catch((e) => status(`\u5220\u9664\u5931\u8D25\uFF1A${e.message}`));
    $("randomSeedBtn").onclick = () => {
      $("localSeed").value = crypto.getRandomValues(new Uint32Array(1))[0];
    };
    $("reprocessBtn").onclick = reprocessRaster;
    $("rasterView").onchange = render;
    ["showComponents", "showKeepouts", "showOriginal", "showConflicts"].forEach((id) => $(id).onchange = render);
    $("pathFill").oninput = (e) => editSelected((p) => p.fill = e.target.value);
    $("pathStroke").oninput = (e) => editSelected((p) => p.stroke = e.target.value);
    $("pathOpacity").oninput = (e) => editSelected((p) => p.opacity = Number(e.target.value));
    $("deletePathBtn").onclick = () => {
      pushHistory();
      state.spec.paths = state.spec.paths.filter((p) => p.id !== state.selected);
      state.selected = null;
      render();
    };
    await boardAction(() => scan(false));
    try {
      const recent = JSON.parse(localStorage.getItem("easyedaColor.recentArtwork.v1") || "null");
      if (recent) $("diagnostics").textContent += `

\u6700\u8FD1\u4F5C\u54C1\u5143\u6570\u636E\uFF1A${recent.backend} \xB7 ${recent.steps} \u6B65 \xB7 seed ${recent.seed}`;
    } catch {
    }
  }
  var editTimer;
  function editSelected(change) {
    const p = state.spec?.paths.find((x) => x.id === state.selected);
    if (!p) return;
    if (!editTimer) {
      pushHistory();
      editTimer = setTimeout(() => editTimer = null, 400);
    }
    change(p);
    render();
  }
  if (typeof window !== "undefined" && typeof document !== "undefined") window.addEventListener("DOMContentLoaded", () => init().catch((e) => status(`\u521D\u59CB\u5316\u5931\u8D25\uFF1A${e.message}`)));
})();
