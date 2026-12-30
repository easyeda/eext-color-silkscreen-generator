import { pointsBounds } from './regions.mjs';

// Geometry stays in PCB coordinates (mil, positive Y up) until normalizeScene.
function place(x, y, degrees) {
  const angle = degrees * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
  return (dx, dy) => ({ x: x + dx*c - dy*s, y: y + dx*s + dy*c });
}

function shapePoints(shape, transform) {
  const [type, w, h = w, corner = 0] = shape;
  if (!(w > 0 && h > 0)) return [];
  if (type === 'ELLIPSE' || type === 'ROUND' || type === 'NGON') {
    const sides = type === 'NGON' ? Math.max(3, Math.min(256, h)) : 32;
    const height = type === 'NGON' ? w : h;
    return Array.from({ length: sides }, (_, i) => {
      const t = i * Math.PI * 2 / sides;
      return transform(w * Math.cos(t) / 2, height * Math.sin(t) / 2);
    });
  }
  const rectangle = type === 'RECT' || type === 'ROUND_RECT';
  if (!rectangle && type !== 'OVAL' && type !== 'SLOT') return [];
  // SLOT is specified as [diameter, total length], unlike OVAL [width, height].
  const a = (type === 'SLOT' ? Math.max(w, h) : w) / 2;
  const b = (type === 'SLOT' ? w : h) / 2;
  const r = rectangle ? Math.max(0, Math.min(a, b, corner)) : Math.min(a, b);
  const points = [];
  for (let i = 0; i < 4; i++) {
    const x = (i === 0 || i === 3 ? 1 : -1) * (a - r);
    const y = (i < 2 ? 1 : -1) * (b - r);
    for (let j = 0; j <= (r ? 8 : 0); j++) {
      const t = (i + j / 8) * Math.PI / 2;
      points.push(transform(x + r*Math.cos(t), y + r*Math.sin(t)));
    }
  }
  return points;
}

// Polygon sources use SVG Y in the current API. Some older hosts already
// return PCB coordinates, so match the primitive's physical bounding box.
export async function polygonContours(polygon, bounds) {
  const source = polygon.getSource();
  const contours = [];
  for (const path of Array.isArray(source[0]) ? source : [source]) {
    let points = [];
    const [kind, x, y, w, h, angle = 0, radius = 0] = path;
    if (kind === 'R') {
      const top = bounds && Math.abs(y - bounds.maxY) < Math.abs(-y - bounds.maxY) ? y : -y;
      const fromCorner = place(x, top, angle);
      points = shapePoints(['RECT', w, h, radius], (dx, dy) => fromCorner(dx + w/2, dy - h/2));
    } else if (kind === 'CIRCLE') {
      points = shapePoints(['ROUND', 2*w], place(x, y, 0));
    } else {
      const poly = path === source && polygon.discretize ? polygon : globalThis.eda?.pcb_MathPolygon?.createPolygon?.(path);
      if (poly?.discretize) points = await poly.discretize({ tolerance: 0.25 });
      else if (path.every(n => Number.isFinite(n) || n === 'L')) {
        const coords = path.filter(Number.isFinite);
        for (let i = 0; i + 1 < coords.length; i += 2) points.push({ x: coords[i], y: coords[i+1] });
      }
    }
    if (points.length < 3) throw new Error('无法识别板框或挖槽轮廓');
    if (kind !== 'R') {
      const box = pointsBounds(points);
      const mid = box.minY + box.maxY;
      const target = bounds && (bounds.minY + bounds.maxY);
      if (!bounds || Math.abs(mid + target) <= Math.abs(mid - target)) {
        points = points.map(p => ({ x: p.x, y: -p.y }));
      }
    }
    contours.push(points);
  }
  return contours;
}

// Custom pad polygons can be local to the pad origin or already placed.
// Compare them in board space against the host's actual primitive bounds.
function placeCustomPad(paths, local, box) {
  const transformed = paths.map(path => path.map(p => local(p.x, p.y)));
  if (!box) return transformed;
  const error = contours => {
    const bounds = pointsBounds(contours.flat());
    return ['minX', 'minY', 'maxX', 'maxY'].reduce((sum, k) => sum + Math.abs(bounds[k] - box[k]), 0);
  };
  return error(transformed) < error(paths) ? transformed : paths;
}

export async function readBoardFeatures(eda, layers, pins, targetLayer = layers.TOP) {
  const multi = layers.MULTI ?? 12;
  const [freePads, vias, cutouts] = await Promise.all([
    eda.pcb_PrimitivePad?.getAll() ?? [],
    eda.pcb_PrimitiveVia?.getAll() ?? [],
    eda.pcb_PrimitiveFill?.getAll(multi) ?? [],
  ]);
  const features = [];
  function add(type, id, points) {
    if (points.length >= 3) features.push({ id, type, points, ...pointsBounds(points) });
  }
  const seen = new Set();
  for (const { pad, parentLayer } of [...pins, ...freePads.map(pad => ({ pad }))]) {
    const id = pad.getState_PrimitiveId?.();
    const x = pad.getState_X?.(), y = pad.getState_Y?.();
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const layer = pad.getState_Layer?.() ?? parentLayer;
    const rotation = pad.getState_Rotation?.() || 0;
    const local = place(x, y, rotation);
    const key = [id, x, y, layer].join('/');
    if (seen.has(key)) continue;
    seen.add(key);
    // Through pads and drills reach both faces, even on an opposite-side footprint.
    if (layer === multi || (layer === targetLayer && (parentLayer == null || parentLayer === targetLayer))) {
      const special = pad.getState_SpecialPad?.()?.find(([a,b]) => a === targetLayer || b === targetLayer);
      const shape = special?.[2] ?? pad.getState_Pad?.();
      if (shape?.[0] === 'POLYGON') {
        const box = await eda.pcb_Primitive.getPrimitivesBBox([pad]);
        const paths = await polygonContours({ getSource: () => shape[1] }, box);
        placeCustomPad(paths, local, box).forEach((points, i) => add('pad', key + '/' + i, points));
      } else if (shape) {
        add('pad', key, shapePoints(shape, local));
      } else if (eda.pcb_Primitive?.getPrimitivesBBox) {
        const box = await eda.pcb_Primitive.getPrimitivesBBox([pad]);
        if (box) features.push({ ...box, id: key, type: 'pad' });
      }
    }
    const hole = pad.getState_Hole?.();
    if (hole) {
      const p = local(pad.getState_HoleOffsetX?.() || 0, pad.getState_HoleOffsetY?.() || 0);
      const transform = place(p.x, p.y, rotation + (pad.getState_HoleRotation?.() || 0));
      add(hole[0] === 'ROUND' ? 'hole' : 'slot', key + '/drill', shapePoints(hole, transform));
    }
  }
  for (const via of vias) {
    if (via.getState_ViaType?.() === 1) continue; // blind vias lack a layer span in this API
    add('via', via.getState_PrimitiveId(), shapePoints(['ROUND', via.getState_HoleDiameter()],
      place(via.getState_X(), via.getState_Y(), 0)));
  }
  // EasyEDA represents routed slots and unplated cutouts as MULTI fills.
  for (const fill of cutouts) {
    if (fill.getState_Layer() !== multi) continue;
    const box = await eda.pcb_Primitive.getPrimitivesBBox([fill]);
    const paths = await polygonContours(fill.getState_ComplexPolygon(), box);
    paths.forEach((points, i) => add('slot', fill.getState_PrimitiveId() + '/' + i, points));
  }
  return features;
}
