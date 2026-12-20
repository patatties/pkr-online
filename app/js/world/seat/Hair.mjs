/**
 * Interchangeable strand meshes, calibrated to the bundled seated rigs.
 * The file stores sampled centre lines in hundredths of a millimetre.
 * The build step lives in tools/groom.py. No geometry work in animation updates.
 */
import { BufferAttribute, BufferGeometry, DoubleSide, Matrix4, Mesh, MeshStandardMaterial } from 'three';

export const hairStyles = Object.freeze({
  wave: new URL('./assets/hair/wave.bin', import.meta.url).href,
  crop: new URL('./assets/hair/crop.bin', import.meta.url).href,
  knot: new URL('./assets/hair/knot.bin', import.meta.url).href
});
export const hairColors = Object.freeze({
  black:    [0.026, 0.020, 0.019],
  espresso: [0.065, 0.026, 0.015],
  chestnut: [0.118, 0.050, 0.024],
  copper:   [0.340, 0.087, 0.030],
  honey:    [0.540, 0.324, 0.147],
  silver:   [0.472, 0.464, 0.438]
});
for (const v of Object.values(hairColors)) Object.freeze(v);
const levels = {close:[1,1,1], table:[5,2,4.2], wide:[13,4,10]};
const mounts = {
  // local orientation and origin of the scalp in Bip01_Head coordinates
  bm04: [0.151188,0.988505,0.10674428,-0.00281265,-0.00349999],
  fp02: [0.157943,0.987448,0.09057135,-0.00118003,0]
};

async function read(id, input) {
  let bytes;
  if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
  else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer,input.byteOffset,input.byteLength);
  else {
    const response = await fetch(input);
    if (!response.ok) throw new Error('Cannot load hair: '+id+' ('+response.status+')');
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  if (bytes.length < 16) throw new Error('Truncated hair file: '+id);
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const count = view.getUint32(4,true), samples = view.getUint32(8,true);
  if (view.getUint32(0,false)!==0x48415231 || view.getUint32(12,true)!==16 ||
      !count || samples<5 || (samples-1)%4 || count*samples>2_000_000 ||
      bytes.length!==16+16*count*samples) throw new Error('Bad HAR1 asset: '+id);
  return {bytes,view,count,samples};
}
function buildGeometry(id,modelId,level,{bytes,view,count,samples}) {
  const [stride,step,thickness] = levels[level];
  const n = Math.ceil(count/stride), width = 1+(samples-1)/step;
  const total = 2*n*width, tris = 2*n*(width-1);
  const pos = new Float32Array(3*total);
  const nor = new Int16Array(3*total);
  const tint = new Uint8Array(3*total);
  const idx = total<65535 ? new Uint16Array(3*tris) : new Uint32Array(3*tris);
  const man = modelId==='bm04';
  let v=0,i=0;
  for(let strand=0;strand<count;strand+=stride) {
    for(let k=0;k<samples;k+=step) {
      const o=16+16*(strand*samples+k);
      let x=view.getInt16(o,true)*.00001, y=view.getInt16(o+2,true)*.00001, z=view.getInt16(o+4,true)*.00001;
      if(man) {
        const f=Math.max(0,Math.min(1,(y+.012)/.078));
        const s=1+f*f*(3-2*f)*(id==='wave' ? .017 : .056);
        x*=1.13*s; y*=1.088*s; z*=1.024*s;
      }
      const nx=view.getInt8(o+6), ny=view.getInt8(o+7), nz=view.getInt8(o+8);
      const sx=view.getInt8(o+9), sy=view.getInt8(o+10), sz=view.getInt8(o+11);
      const r=bytes[o+12]*thickness*.000002/Math.sqrt(sx*sx+sy*sy+sz*sz || 1);
      if(k>0) {
        idx[i++]=v-2; idx[i++]=v-1; idx[i++]=v;
        idx[i++]=v-1; idx[i++]=v+1; idx[i++]=v;
      }
      for(let edge=-1;edge<=1;edge+=2) {
        const a=3*v++, b=edge*.34;
        pos[a]=x+edge*r*sx; pos[a+1]=y+edge*r*sy; pos[a+2]=z+edge*r*sz;
        const u=nx+b*sx,w=ny+b*sy,h=nz+b*sz;
        const unit=32767/Math.sqrt(u*u+w*w+h*h || 1);
        nor[a]=u*unit; nor[a+1]=w*unit; nor[a+2]=h*unit;
        tint[a]=bytes[o+13];tint[a+1]=bytes[o+14];tint[a+2]=bytes[o+15];
      }
    }
  }
  const geo=new BufferGeometry();
  geo.name='Hair_'+id+'_'+level+'_'+modelId;
  geo.setAttribute('position',new BufferAttribute(pos,3));
  geo.setAttribute('normal',new BufferAttribute(nor,3,true));
  geo.setAttribute('color',new BufferAttribute(tint,3,true));
  geo.setIndex(new BufferAttribute(idx,1));
  geo.computeBoundingSphere();
  geo.userData={style:id,level,strands:n,triangles:tris};
  return geo;
}

/**
 * Pass a trusted local catalog of URLs or ArrayBuffers. A subset also works.
 * Reuse one library across seats. Only selected combinations are expanded.
 */
export async function loadHairLibrary(sources=hairStyles) {
  const entries = Object.entries(sources);
  if (!entries.length || entries.some(([id])=>!Object.hasOwn(hairStyles,id))) throw new Error('Unknown or empty hair catalog');
  const data = new Map(await Promise.all(entries.map(async ([id,input])=>[id,await read(id,input)])));
  const cache = new Map();
  let active=0, closed=false;
  function geometry(id,model,level) {
    const key=[id,model,level].join('/');
    if(!cache.has(key)) cache.set(key,buildGeometry(id,model,level,data.get(id)));
    return cache.get(key);
  }
  const occupied=new WeakSet();
  return {
    get instanceCount(){return active},
    get available(){return [...data.keys()]},
    fit(actor,initial={}) {
      if(closed) throw new Error('Hair library disposed');
      const model=actor.modelId;
      if(!actor.head || !Object.hasOwn(mounts,model)) throw new Error('Unsupported head');
      if(occupied.has(actor.head)) throw new Error('This head already has a hair slot');
      const [s,c,x,y,z]=mounts[model];
      const transform=new Matrix4().set(0,-s,c,x, 0,-c,-s,y, 1,0,0,z, 0,0,0,1);
      let style=model==='bm04'?'crop':'wave',color='chestnut',detail='table',object=null,dead=false;
      if(!data.has(style)) style=data.keys().next().value;
      const mat=new MeshStandardMaterial({name:'Strands',side:DoubleSide,vertexColors:true,metalness:0,roughness:.60});
      const shadow=initial.shadows??true;
      function set(options={}) {
        if(dead) throw new Error('Hair slot disposed');
        const a=options.style??style,b=options.color??color,d=options.detail??detail;
        if(!data.has(a) && !(model==='bm04' && a==='none')) throw new RangeError('Hair style unavailable: '+a);
        if(!Object.hasOwn(hairColors,b) || typeof b!=='string') throw new RangeError('Unknown hair tint');
        if(!Object.hasOwn(levels,d) || typeof d!=='string') throw new RangeError('Unknown hair detail');
        if(a==='none'){
          object?.removeFromParent();
          object=null;
        }else{
          const g=geometry(a,model,d);
          if(!object) {
            object=new Mesh(g,mat);
            object.name='StrandHair';
            object.matrixAutoUpdate=false;
            object.matrix.copy(transform);
            object.castShadow=object.receiveShadow=shadow;
            actor.head.add(object);
          }else if(object.geometry!==g) object.geometry=g;
        }
        mat.color.setRGB(...hairColors[b]);
        style=a;color=b;detail=d;
      }
      try{set(initial)}catch(e){mat.dispose();throw e}
      occupied.add(actor.head);
      ++active;
      return {
        set,
        get object(){return object},
        get look(){return {style,color}},
        get detail(){return detail},
        setDetail(level){if(level!==detail) set({detail:level})},
        dispose(){
          if(dead) return;
          dead=true;
          object?.removeFromParent();
          object=null;
          mat.dispose();
          occupied.delete(actor.head);
          --active;
        }
      };
    },
    dispose(){
      if(closed)return;
      if(active)throw new Error('Remove hair from all seats first');
      for(const geo of cache.values())geo.dispose();
      cache.clear();
      data.clear();
      closed=true;
    }
  };
}
