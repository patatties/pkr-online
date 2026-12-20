import { Group, Vector3, Matrix4, Mesh, MeshStandardMaterial, Shape, ShapeGeometry, CatmullRomCurve3, TubeGeometry, DoubleSide } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Original accessory. Offsets in metres, calibrated for the two included Bip01 heads only.
// Call once per seat, toggle .visible, dispose before removing the avatar.
export function fitGlasses(avatar) {
  const {head,bones}=avatar;
  const left=bones.get('Bip01_LEye'),right=bones.get('Bip01_REye');
  if(!left || !right || !head) throw new Error('Head and eye anchors are required');
  head.updateWorldMatrix(true,true);
  const localEye=bone=>head.worldToLocal(bone.getWorldPosition(new Vector3()));
  const l=localEye(left), r=localEye(right);
  const half=l.distanceTo(r)/2;
  const small=half<.031;
  const group=new Group();
  group.name='Frames';
  group.position.copy(l).lerp(r,.5);
  const c=Math.cos(.15),s=Math.sin(.15);
  group.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(
    new Vector3(0,0,-1),new Vector3(c,-s,0),new Vector3(-s,-c,0)));
  const frames=[],lenses=[];
  const point=(...p)=>new Vector3(...p);
  const tube=(pts,radius,segments,closed=false)=>{
    const line=new CatmullRomCurve3(pts,closed);
    frames.push(new TubeGeometry(line,segments,radius,7,closed));
  };
  const edge=small ? .022:.0238, cx=half+.0014, z=small ? -.0335:-.0375;
  const height=small ? .0158:.0166;
  const power=x=>Math.sign(x)*Math.abs(x)**.72;
  for(const sign of [-1,1]){
    const outline=[];
    for (let i=0;i<48;i++){
      const angle=Math.PI*2*i/48;
      outline.push(point(sign*cx+edge*power(Math.cos(angle)),height*power(Math.sin(angle))-.002,z));
    }
    tube(outline,.00153,64,true);
    const shape=new Shape(outline);
    const lens=new ShapeGeometry(shape);
    lens.translate(0,0,z);
    lenses.push(lens);
    const hinge=sign*(cx+edge-.0005), temple=sign*(small ? .071:.076);
    tube([point(hinge,.003,z), point(hinge+sign*.007,.003,z+.0008),
      point(temple*.949,.0025,z+.021),point(temple,.002,.025),
      point(temple,.001,.076),point(temple*.968,-.011,.108)],.00156,32);
  }
  const inX=cx-edge;
  tube([point(-inX,.001,z),point(-inX*.55,.004,z-.001),
    point(0,.0055,z-.002),point(inX*.55,.004,z-.001),point(inX,.001,z)],.00134,20);
  const frame=new Mesh(mergeGeometries(frames),new MeshStandardMaterial({color:0x382c29,roughness:.36,metalness:.33}));
  const glass=new Mesh(mergeGeometries(lenses),new MeshStandardMaterial({color:0x4c6267,roughness:.22,transparent:true,opacity:.14,depthWrite:false,side:DoubleSide}));
  glass.material.forceSinglePass=true;
  frame.name='Rims';
  glass.name='Lenses';
  for(const g of [...frames,...lenses])g.dispose();
  group.add(frame,glass);
  head.add(group);
  let disposed=false;
  return {
    object:group,
    set visible(v){group.visible=!!v},
    get visible(){return group.visible},
    dispose(){
      if(disposed)return;
      disposed=true;
      group.removeFromParent();
      for(const m of [frame,glass]){m.geometry.dispose();m.material.dispose()}
    }
  };
}
