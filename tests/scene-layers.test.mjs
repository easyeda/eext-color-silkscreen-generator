import assert from 'node:assert/strict';
import test from 'node:test';
import { compactScene, readEasyEdaScene } from '../iframe/app.mjs';
import { pointInRegion } from '../iframe/regions.mjs';
import { polygonContours, readBoardFeatures } from '../iframe/pcb-geometry.mjs';

const layers = { TOP: 1, BOTTOM: 2, TOP_SILKSCREEN: 3, BOARD_OUTLINE: 11, MULTI: 12 };
const component = (id, layer, x) => ({
  getState_PrimitiveId: () => id,
  getState_Designator: () => id,
  getState_Layer: () => layer,
  bounds: { minX: x, maxX: x + 40, minY: 80, maxY: 120 },
});
const top = component('U1', layers.TOP, 100);
const bottom = component('U2', layers.BOTTOM, 600);

function mockBoard(t, components, { outline = true, ignoreFilter = false } = {}) {
  const pinReads = [];
  const board = {
    getState_Polygon: () => ({ getSource: () => ['R', 0, 500, 1000, 500, 0, 0] }),
    bounds: { minX: 0, maxX: 1000, minY: 0, maxY: 500 },
  };
  globalThis.EPCB_LayerId = layers;
  globalThis.eda = {
    pcb_PrimitiveLine: { getAll: async () => [] },
    pcb_PrimitiveArc: { getAll: async () => [] },
    pcb_PrimitivePolyline: { getAll: async () => outline ? [board] : [] },
    pcb_Primitive: { getPrimitivesBBox: async ([item]) => item.bounds },
    pcb_PrimitiveComponent: {
      getAll: async layer => components.filter(c => ignoreFilter || layer === undefined || c.getState_Layer() === layer),
      getAllPinsByPrimitiveId: async id => { pinReads.push(id); return []; },
    },
  };
  t.after(() => { delete globalThis.eda; delete globalThis.EPCB_LayerId; });
  return pinReads;
}

test('top silkscreen uses only top components for preview, masks and model input', async t => {
  const pinReads = mockBoard(t, [bottom, top]);
  const scene = await readEasyEdaScene();
  for (const regions of [scene.components, scene.keepouts, scene.manufacturingKeepouts, compactScene(scene).keepouts]) {
    assert.deepEqual(regions.map(r => r.id), ['U1']);
  }
  assert.deepEqual(pinReads, ['U2', 'U1']);
});

test('a bottom-only board has no keepouts even if the host returns both layers', async t => {
  const pinReads = mockBoard(t, [bottom], { ignoreFilter: true });
  const scene = await readEasyEdaScene();
  assert.deepEqual(scene.keepouts, []);
  assert.deepEqual(pinReads, ['U2']);
  assert.deepEqual(scene.viewBox, { width: 1000, height: 500 });
});

test('without an outline bottom components can still establish bounds without blocking artwork', async t => {
  mockBoard(t, [bottom], { outline: false });
  const scene = await readEasyEdaScene();
  assert.deepEqual(scene.sourceBounds, { minX: 492, maxX: 748, minY: -28, maxY: 228 });
  assert.deepEqual(scene.components, []);
  assert.deepEqual(scene.keepouts, []);
});

function pad(id, layer, x, shape, hole = null) {
  return {
    getState_PrimitiveId: () => id,
    getState_Layer: () => layer,
    getState_X: () => x,
    getState_Y: () => 100,
    getState_Pad: () => shape,
    getState_Hole: () => hole,
  };
}

test('bottom through pads reach top silk without excluding bottom SMT pads or the footprint body', async t => {
  mockBoard(t, [bottom]);
  const plated = pad('thru', 12, 680, ['ELLIPSE', 60, 60], ['ROUND', 30]);
  eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId = async () =>
    [plated, pad('smd', 2, 620, ['RECT', 30, 24, 0])];
  eda.pcb_PrimitivePad = { getAll: async () => [
    plated, pad('top', 1, 200, ['RECT', 50, 30, 0]), pad('bottom', 2, 500, ['OVAL', 80, 25]),
  ] };
  const scene = await readEasyEdaScene();
  assert.equal(scene.components.length, 0);
  assert.deepEqual(scene.features.map(f => f.type).sort(), ['hole', 'pad', 'pad']);
  const blocked = x => scene.manufacturingKeepouts.some(f => pointInRegion({ x, y: 400 }, f));
  assert.deepEqual([200, 500, 620, 680, 706, 720].map(blocked), [true, false, false, true, true, false]);
});

test('slot drill offset and rotation follow the rotated pad in PCB coordinates', async () => {
  const drilled = {
    ...pad('slot', 12, 300, ['OVAL', 100, 40], ['SLOT', 10, 60]),
    getState_HoleOffsetX: () => 10, getState_Rotation: () => 90, getState_HoleRotation: () => 90,
    getState_SpecialPad: () => [[1, 1, ['RECT', 80, 30, 2]], [2, 2, ['ELLIPSE', 200, 200]]],
  };
  const [copper, slot] = await readBoardFeatures({}, layers, [{ pad: drilled, parentLayer: 2 }]);
  assert.deepEqual([copper.minX, copper.maxX, copper.minY, copper.maxY], [285, 315, 60, 140]);
  assert.equal(slot.type, 'slot');
  assert.deepEqual([slot.minX, slot.maxX, slot.minY, slot.maxY].map(Math.round), [270, 330, 105, 115]);
  assert.equal(pointInRegion({ x: 271, y: 106 }, slot), false);
});

test('MULTI cutouts, circular holes, vias and inner outline contours share the board transform', async t => {
  mockBoard(t, []);
  const outer = { getState_Polygon: () => ({ getSource: () => ['R', 100, -700, 1000, 500, 0, 0] }),
    bounds: { minX: 100, minY: 200, maxX: 1100, maxY: 700 } };
  const inner = { getState_Polygon: () => ({ getSource: () => ['CIRCLE', 200, -500, 20] }),
    bounds: { minX: 180, minY: 480, maxX: 220, maxY: 520 } };
  eda.pcb_PrimitivePolyline.getAll = async () => [outer, inner];
  eda.pcb_PrimitiveFill = { getAll: async layer => {
    assert.equal(layer, 12);
    return [{ getState_Layer: () => 1 }, {
      getState_Layer: () => 12, getState_PrimitiveId: () => 'slot',
      getState_ComplexPolygon: () => ({ getSource: () => [['R', 500, -600, 80, 130, 0, 25]] }),
      bounds: { minX: 500, minY: 470, maxX: 580, maxY: 600 },
    }];
  } };
  eda.pcb_PrimitiveVia = { getAll: async () => [{
    getState_PrimitiveId: () => 'v1', getState_HoleDiameter: () => 20,
    getState_X: () => 350, getState_Y: () => 610,
  }] };
  const scene = await readEasyEdaScene();
  assert.deepEqual(scene.sourceBounds, outer.bounds);
  assert.equal(scene.boardPath.match(/M /g).length, 2);
  const [via, slot] = scene.features;
  assert.deepEqual([via.minX, via.minY, via.maxX, via.maxY], [240, 80, 260, 100]);
  assert.deepEqual([slot.minX, slot.minY, slot.maxX, slot.maxY], [400, 100, 480, 230]);
  assert.equal(pointInRegion({ x: 401, y: 101 }, slot), false);
  assert.equal(pointInRegion({ x: 440, y: 165 }, slot), true);
});

test('non-rectangular cutout follows its actual contour', async () => {
  const [points] = await polygonContours({ getSource: () => [20, -30, 'L', 30, -40, 20, -50] });
  assert.deepEqual(points, [{ x: 20, y: 30 }, { x: 30, y: 40 }, { x: 20, y: 50 }]);
});

test('local polygon pads follow their footprint transform', async () => {
  const polygon = pad('custom', 1, 200, ['POLYGON', [-10,-5,'L',10,-5,10,5,-10,5]]);
  polygon.getState_Rotation = () => 90;
  const box = { minX: 195, maxX: 205, minY: 90, maxY: 110 };
  const [region] = await readBoardFeatures({ pcb_Primitive: { getPrimitivesBBox: async () => box } },
    layers, [{ pad: polygon, parentLayer: layers.TOP }]);
  for (const key of Object.keys(box)) assert.equal(region[key], box[key]);
  assert.equal(pointInRegion({ x: 200, y: 100 }, region), true);
});
