export function regionPoints(region) {
  return Array.isArray(region?.points) && region.points.length >= 3 ? region.points : [
    {x:region.minX,y:region.minY},{x:region.maxX,y:region.minY},
    {x:region.maxX,y:region.maxY},{x:region.minX,y:region.maxY},
  ];
}

export function pointsBounds(points) {
  return {minX:Math.min(...points.map(p=>p.x)),minY:Math.min(...points.map(p=>p.y)),maxX:Math.max(...points.map(p=>p.x)),maxY:Math.max(...points.map(p=>p.y))};
}

export function pointInRegion(point,region,padding=0) {
  const points=regionPoints(region);let inside=false,minDistance=Infinity;
  for(let i=0,j=points.length-1;i<points.length;j=i++){
    const a=points[j],b=points[i];
    if((a.y>point.y)!==(b.y>point.y)&&point.x<(b.x-a.x)*(point.y-a.y)/(b.y-a.y)+a.x)inside=!inside;
    const dx=b.x-a.x,dy=b.y-a.y,length2=dx*dx+dy*dy;
    const t=length2?Math.max(0,Math.min(1,((point.x-a.x)*dx+(point.y-a.y)*dy)/length2)):0;
    minDistance=Math.min(minDistance,Math.hypot(point.x-(a.x+t*dx),point.y-(a.y+t*dy)));
  }
  return inside||minDistance<=padding;
}

export function componentRegion(fullBox,pinPoints,category,origin,rotation=0) {
  const angle=((Number(rotation)%360)+360)%360,axisDistance=Math.min(angle%90,90-angle%90);
  if(axisDistance<.01||!origin||!Number.isFinite(origin.x)||!Number.isFinite(origin.y)||pinPoints.length<2)return {...fullBox,rotation:angle};
  const radians=angle*Math.PI/180,c=Math.cos(radians),s=Math.sin(radians);
  const local=pinPoints.map(p=>({x:(p.x-origin.x)*c+(p.y-origin.y)*s,y:-(p.x-origin.x)*s+(p.y-origin.y)*c}));
  const localBounds=pointsBounds(local),span=Math.max(localBounds.maxX-localBounds.minX,localBounds.maxY-localBounds.minY);
  if(span<1)return {...fullBox,rotation:angle};
  const margin=Math.max(8,Math.min(40,span*(category==='connector'?.1:.06)));
  const corners=[{x:localBounds.minX-margin,y:localBounds.minY-margin},{x:localBounds.maxX+margin,y:localBounds.minY-margin},
    {x:localBounds.maxX+margin,y:localBounds.maxY+margin},{x:localBounds.minX-margin,y:localBounds.maxY+margin}]
    .map(p=>({x:origin.x+p.x*c-p.y*s,y:origin.y+p.x*s+p.y*c}));
  return {...fullBox,...pointsBounds(corners),points:corners,rotation:angle};
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function fitRegion(region, { minX, minY, maxX, maxY }) {
  const result = { ...region, minX, minY, maxX, maxY };
  if (region.points?.length) {
    const map = (value, from, to, start, end) => {
      if (from === start && to === end) return value;
      if (from === to) return (start + end) / 2;
      return start + (value - from) / (to - from) * (end - start);
    };
    result.points = region.points.map(p => ({
      ...p,
      x: map(p.x, region.minX, region.maxX, minX, maxX),
      y: map(p.y, region.minY, region.maxY, minY, maxY),
    }));
  }
  return result;
}

export function dragRegion(region, handle, dx, dy, viewBox, minSize = 1) {
  function axis(low, high, delta, limit, start, end) {
    if (!delta) return [low, high];
    // A footprint may already overhang the board. Allow it to move inward
    // smoothly without increasing the overhang or snapping a stationary edge.
    if (handle === 'move') {
      const shift = clamp(delta, Math.min(0, -low), Math.max(0, limit - high));
      return [low + shift, high + shift];
    }
    const size = Math.min(high - low, Math.max(0, minSize));
    const moved = edge => clamp(edge + delta, Math.min(0, edge), Math.max(limit, edge));
    if (handle.includes(start)) return [Math.min(moved(low), high - size), high];
    if (handle.includes(end)) return [low, Math.max(moved(high), low + size)];
    return [low, high];
  }
  const [minX, maxX] = axis(region.minX, region.maxX, dx, viewBox.width, 'w', 'e');
  const [minY, maxY] = axis(region.minY, region.maxY, dy, viewBox.height, 'n', 's');
  return fitRegion(region, { minX, minY, maxX, maxY });
}

export function drawRegion(start, end, { width, height }) {
  return {
    minX: clamp(Math.min(start.x, end.x), 0, width),
    minY: clamp(Math.min(start.y, end.y), 0, height),
    maxX: clamp(Math.max(start.x, end.x), 0, width),
    maxY: clamp(Math.max(start.y, end.y), 0, height),
  };
}

// The labels follow vertex order, even on a rotated or mirrored footprint.
const corners = ['nw', 'ne', 'se', 'sw'];

export function dragOutline(region, handle, dx, dy, viewBox, minSize = 1) {
  if (handle === 'move' || region.points?.length !== 4) {
    return dragRegion(region, handle, dx, dy, viewBox, minSize);
  }
  const [a, b, , d] = region.points;
  const u = { x: b.x - a.x, y: b.y - a.y };
  const v = { x: d.x - a.x, y: d.y - a.y };
  const det = u.x*v.y - u.y*v.x;
  if (Math.abs(det) < 1e-10) return fitRegion(region, region);

  const corner = region.points[corners.indexOf(handle)];
  if (corner) {
    // A corner can still slide along an edge of the board.
    dx = clamp(dx, Math.min(0, -corner.x), Math.max(0, viewBox.width - corner.x));
    dy = clamp(dy, Math.min(0, -corner.y), Math.max(0, viewBox.height - corner.y));
  }
  function travel(point, x, y) {
    const fraction = (p, delta, limit) => delta > 0 ? (limit - p) / delta : delta < 0 ? -p / delta : 1;
    return Math.max(0, Math.min(1, fraction(point.x, x, viewBox.width), fraction(point.y, y, viewBox.height)));
  }

  // Solve in the two local edge directions. An earlier numeric resize may
  // have turned a rotated rectangle into a non-orthogonal parallelogram.
  function shift(axis, amount, start, end) {
    const side = handle.includes(start) ? start : handle.includes(end) ? end : '';
    if (!side) return { side, x: 0, y: 0 };
    const shrink = clamp(1 - minSize / Math.hypot(axis.x, axis.y), 0, 1);
    const scale = side === start ? Math.min(shrink, amount) : Math.max(-shrink, amount);
    const x = axis.x * scale, y = axis.y * scale;
    let t = 1;
    region.points.forEach((point, i) => {
      if (point !== corner && corners[i].includes(side)) t = Math.min(t, travel(point, x, y));
    });
    return { side, x: t*x, y: t*y };
  }
  const horizontal = shift(u, (dx*v.y - dy*v.x) / det, 'w', 'e');
  const vertical = shift(v, (u.x*dy - u.y*dx) / det, 'n', 's');
  const t = corner ? travel(corner, horizontal.x + vertical.x, horizontal.y + vertical.y) : 1;
  const points = region.points.map((point, i) => {
    const next = { ...point };
    for (const delta of [horizontal, vertical]) {
      if (!delta.side || !corners[i].includes(delta.side)) continue;
      next.x += t * delta.x;
      next.y += t * delta.y;
    }
    // Remove floating-point overshoot when a vertex lands on a board edge.
    next.x = clamp(next.x, Math.min(0, point.x), Math.max(viewBox.width, point.x));
    next.y = clamp(next.y, Math.min(0, point.y), Math.max(viewBox.height, point.y));
    return next;
  });
  return { ...region, points, ...pointsBounds(points) };
}
