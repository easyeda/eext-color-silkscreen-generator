import { dragOutline, dragRegion, drawRegion, regionPoints } from './regions.mjs';
import { sideName } from './silkscreen.mjs';

const corners=['nw','ne','se','sw'], edges=['n','e','s','w'];
const coords = region => regionPoints(region).map(p=>p.x+','+p.y).join(' ');
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
const sameBounds = (a,b) => ['minX','minY','maxX','maxY'].every(k=>Math.abs(a[k]-b[k])<1e-7);
const nameOf = r => r.designator || r.name || r.id;

// Resolve the actual edge under the pointer, including rotated components.
export function handleAt(region, point, tolerance) {
  const points=regionPoints(region);
  let nearest='move', best=tolerance;
  for(let i=0;i<4;i++){
    const d=distance(points[i],point);
    if(d<best){nearest=corners[i];best=d;}
  }
  if(nearest!=='move')return nearest;
  for(let i=0;i<4;i++){
    const a=points[i], b=points[(i+1)%4], dx=b.x-a.x, dy=b.y-a.y;
    const t=Math.max(0,Math.min(1,((point.x-a.x)*dx+(point.y-a.y)*dy)/(dx*dx+dy*dy||1)));
    const d=distance(point,{x:a.x+t*dx,y:a.y+t*dy});
    if(d<best){nearest=edges[i];best=d;}
  }
  return nearest;
}

function cursorFor(region,handle){
  if(handle==='move')return 'move';
  const pts=regionPoints(region), i=corners.indexOf(handle), j=edges.indexOf(handle);
  const p=i>=0?pts[i]:pts[j], q=i>=0?pts[(i+2)%4]:pts[(j+1)%4];
  const angle=Math.atan2(q.y-p.y,q.x-p.x)+(i<0?Math.PI/2:0);
  return ['ew','nwse','ns','nesw'][(Math.round(angle*4/Math.PI)+4)%4]+'-resize';
}

// Only the preview gets pointer targets and selection handles. The export SVG
// is rendered from the committed scene, never from this editing overlay.
export function bindKeepoutEditor({ $, el, state, render, fit, update, status }) {
  const stage=$('stage'), select=$('keepoutSelect');
  const fields=['keepoutX','keepoutY','keepoutWidth','keepoutHeight'].map($);
  const undo=[], redo=[];
  let active=false, drawing=false, selected='', initial, drag, overlay;
  let hitRegions=new Map();
  const regions=()=>state.scene.keepouts;
  const defaults=()=>state.scene.originalKeepouts;
  const current=()=>regions().find(r=>r.id===selected);
  const original=()=>defaults().find(r=>r.id===selected);
  const unitsPerMm=()=>state.scene.transform.sx/0.0254;
  const snapshot=()=>({regions:regions(),selected});

  function start(){
    if(!state.scene || state.boardBusy || state.localBusy)return;
    initial=regions();
    selected='';
    active=true;
    undo.length=redo.length=0;
    $('keepoutTitle').textContent=sideName(state.scene.side)+'避让区';
    $('generatorSettings').hidden=true;
    $('keepoutPanel').hidden=false;
    $('keepoutTools').hidden=false;
    $('keepoutSummary').hidden=true;
    $('editKeepoutsBtn').textContent='完成编辑';
    $('editKeepoutsBtn').setAttribute('aria-pressed','true');
    stage.classList.add('editing');
    status('拖动轮廓调整尺寸，拖动内部移动，选中后可删除');
    render();
  }

  function finish(cancel=false){
    if(!active)return;
    cancelDrag();
    setDrawing(false);
    active=false;
    stage.classList.remove('editing');
    $('generatorSettings').hidden=false;
    $('keepoutPanel').hidden=true;
    $('keepoutTools').hidden=true;
    $('keepoutSummary').hidden=false;
    $('editKeepoutsBtn').textContent='编辑避让区';
    $('editKeepoutsBtn').setAttribute('aria-pressed','false');
    $('removeKeepoutBtn').disabled=true;
    if(cancel && initial!==regions())update(initial);
    else render();
    undo.length=redo.length=0;
    initial=undefined;
    status(cancel?'已取消本次避让区编辑':'已完成避让区编辑');
  }

  function setDrawing(value){
    drawing=value;
    stage.classList.toggle('drawing',value);
    $('drawKeepoutBtn').setAttribute('aria-pressed',String(value));
    if(active)paintSelection(current());
  }

  function commit(next,id=selected){
    undo.push(snapshot());
    if(undo.length>50)undo.shift();
    redo.length=0;
    selected=id;
    update(next);
  }
  function travel(from,to){
    if(!from.length || drag)return;
    to.push(snapshot());
    const target=from.pop();
    selected=target.selected;
    update(target.regions);
  }

  function replace(region){
    if(sameBounds(current(),region))return syncPanel();
    commit(regions().map(r=>r.id===selected?{...region,manual:true}:r));
  }

  function remove(){
    if(!current())return;
    const name=nameOf(current());
    commit(regions().filter(r=>r.id!==selected),original()?selected:'');
    status(`已删除 ${name} 的避让区，焊盘和孔槽仍保留避让`);
  }

  function restore(){
    const base=original();
    if(!base)return;
    const next=regions().filter(r=>r.id!==selected);
    next.splice(defaults().indexOf(base),0,base);
    commit(next);
  }

  function syncFields(region){
    if(!region)return;
    const values=[region.minX,region.minY,region.maxX-region.minX,region.maxY-region.minY];
    fields.forEach((field,i)=>{field.value=Number((values[i]/unitsPerMm()).toFixed(3));});
  }

  function syncPanel(){
    const byId=new Map(regions().map(r=>[r.id,r]));
    const items=[...defaults(),...regions().filter(r=>r.type==='manual')];
    select.replaceChildren(new Option('选择区域或在板面框选',''),...items.map(base=>{
      const r=byId.get(base.id);
      const suffix=!r?' · 已删除':r.manual && r.type!=='manual'?' · 已调整':'';
      return new Option(nameOf(base)+suffix,base.id);
    }));
    select.value=selected;
    const region=current(), base=original();
    $('keepoutFields').hidden=!region;
    $('removeKeepoutBtn').disabled=!region;
    $('restoreKeepoutBtn').hidden=!base;
    $('restoreKeepoutBtn').disabled=region===base;
    $('undoKeepoutBtn').disabled=!undo.length;
    $('redoKeepoutBtn').disabled=!redo.length;
    $('resetKeepoutsBtn').disabled=regions().length===defaults().length && !regions().some(r=>r.manual);
    $('keepoutHelp').textContent=selected&&!region?'此区已删除，点击「恢复此区」可重新避让。':
      '手动新增或调整的区域在普通生图和云端图像模式下也会被裁去。';
    syncFields(region);
  }

  function paintSelection(region,ghost=false){
    overlay?.replaceChildren();
    if(!overlay || !region || (drawing && !ghost))return;
    overlay.append(el('polygon',{points:coords(region),class:ghost?'region-ghost':'region-outline'}));
    if(ghost)return;
    const size=9/overlay.getScreenCTM().a;
    const points=regionPoints(region);
    const grip=(x,y,handle)=>overlay.append(el('rect',{x:x-size/2,y:y-size/2,width:size,height:size,
      rx:size*.15,class:'region-grip','data-handle':handle,cursor:cursorFor(region,handle)}));
    points.forEach((p,i)=>{
      const q=points[(i+1)%4];
      grip(p.x,p.y,corners[i]);
      if(distance(p,q)>3*size)grip((p.x+q.x)/2,(p.y+q.y)/2,edges[i]);
    });
  }

  function renderOverlay(svg){
    const count=regions().filter(r=>r.manual).length;
    $('keepoutSummary').textContent=`${regions().length} 个避让区${count?' · 手动 '+count+' 个':''}`;
    hitRegions=new Map();
    if(!active && !$('showKeepouts').checked)return;
    const hits=el('g',{'data-layer':'region-hits'});
    for(const r of regions()){
      hitRegions.set(r.id,r);
      hits.append(el('polygon',{points:coords(r),class:'region-hit','data-hit':r.id}));
    }
    overlay=el('g',{'data-layer':'region-editor'});
    svg.append(hits,overlay);
    if(!active)return;
    syncPanel();
    paintSelection(current());
  }

  function choose(id){
    selected=id;
    setDrawing(false);
    syncPanel();
  }

  // Use the actual SVG transform, including the letterboxing around wide boards.
  function position(event){
    return new DOMPoint(event.clientX,event.clientY).matrixTransform(overlay.getScreenCTM().inverse());
  }
  function pointerDown(e){
    if(e.shiftKey || e.button!==0 || state.boardBusy || state.localBusy)return false;
    if(drag)return true;
    const hit=drawing?null:hitRegions.get(e.target.dataset.hit);
    if(!active && !hit)return false;
    const grip=e.target.dataset.handle;
    if(!active)start();
    const origin=position(e);
    const id=drawing?'':grip?selected:hit?.id || '';
    const handle=grip || (hit && handleAt(hit,origin,6/overlay.getScreenCTM().a));
    if(!drawing)choose(id);
    drag={pointer:e.pointerId,start:origin,region:id?current():null,handle:handle||'move'};
    stage.focus({preventScroll:true});
    stage.setPointerCapture(e.pointerId);
    return true;
  }
  function pointerMove(e){
    if(!drag){
      const hit=hitRegions.get(e.target.dataset.hit);
      if(hit)e.target.style.cursor=e.shiftKey?'grab':cursorFor(hit,handleAt(hit,position(e),6/overlay.getScreenCTM().a));
      return;
    }
    if(drag?.pointer!==e.pointerId)return;
    const end=position(e), {region,start,handle}=drag;
    const {viewBox}=state.scene;
    drag.preview=region?dragOutline(region,handle,end.x-start.x,end.y-start.y,viewBox,unitsPerMm()*.01)
      :drawRegion(start,end,viewBox);
    paintSelection(drag.preview,true);
    syncFields(drag.preview);
  }
  function cancelDrag(){
    if(!drag)return;
    const {pointer}=drag;
    drag=null;
    if(stage.hasPointerCapture(pointer))stage.releasePointerCapture(pointer);
    paintSelection(current());
    syncFields(current());
  }
  function pointerUp(e){
    if(drag?.pointer!==e.pointerId)return;
    pointerMove(e);
    const {preview,region}=drag;
    cancelDrag();
    if(region)return replace(preview);
    const minimum=Math.max(3/overlay.getScreenCTM().a,unitsPerMm()*.01);
    if(preview.maxX-preview.minX<minimum || preview.maxY-preview.minY<minimum)return;
    let n=1;
    while(regions().some(r=>r.id==='manual-'+n) || defaults().some(r=>r.id==='manual-'+n))n++;
    const id='manual-'+n;
    setDrawing(false);
    commit([...regions(),{...preview,id,type:'manual',name:'矩形 '+n,manual:true}],id);
  }

  fields.forEach((input,i)=>{
    input.onkeydown=e=>{if(e.key==='Enter')input.blur();};
    input.onchange=()=>{
      const r=current(), value=input.valueAsNumber*unitsPerMm();
      if(!r || !Number.isFinite(value) || (i>=2 && value<=0))return syncFields(r);
      const dx=i===0?value-r.minX:i===2?value-(r.maxX-r.minX):0;
      const dy=i===1?value-r.minY:i===3?value-(r.maxY-r.minY):0;
      replace(dragRegion(r,['move','move','e','s'][i],dx,dy,state.scene.viewBox,unitsPerMm()*.01));
    };
  });
  document.addEventListener('keydown',e=>{
    if(!active || e.target.matches('input,select,textarea'))return;
    if(e.key==='Escape'){
      if(drag)cancelDrag();
      else choose('');
    }else if(drag)return;
    else if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z')e.shiftKey?travel(redo,undo):travel(undo,redo);
    else if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='y')travel(redo,undo);
    else if(e.key==='Delete')remove();
    else return;
    e.preventDefault();
  });
  select.onchange=()=>choose(select.value);
  $('editKeepoutsBtn').onclick=()=>active?finish():start();
  $('cancelKeepoutsBtn').onclick=()=>finish(true);
  $('drawKeepoutBtn').onclick=()=>{
    if(!active)start();
    if(drawing)setDrawing(false);
    else {choose('');setDrawing(true);}
    status(drawing?'在板面上拖出矩形避让区，按 Esc 取消':'拖动轮廓调整尺寸，拖动内部移动');
  };
  $('undoKeepoutBtn').onclick=()=>travel(undo,redo);
  $('redoKeepoutBtn').onclick=()=>travel(redo,undo);
  $('removeKeepoutBtn').onclick=remove;
  $('restoreKeepoutBtn').onclick=restore;
  $('resetKeepoutsBtn').onclick=()=>commit(defaults(),'');
  $('fitBtn').onclick=fit;
  stage.addEventListener('pointermove',pointerMove);
  stage.addEventListener('pointerup',pointerUp);
  stage.addEventListener('pointercancel',cancelDrag);
  stage.addEventListener('lostpointercapture',cancelDrag);
  return {get active(){return active;},get dragging(){return Boolean(drag);},pointerDown,renderOverlay,finish};
}
