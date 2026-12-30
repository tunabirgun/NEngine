/** Metre-space deck and roof finishes, shared by the three passenger ships.
 * Haliç yard records confirm timber decks, renewed stanchions and plating.
 * https://sehirhatlari.istanbul/tr/haberler/halic-tersanesi-bakimonarim-calismalari-baris-manco-vapuru-2005
 * https://www.arti.tc/pdf/6.pdf
 * Board widths, joints and local wear are illustrative. */
import { hash2 } from '../core/math.js';
import { noise,step } from './streetscape/raster.js';

const stock=new WeakMap();
const W=1024,H=2048,boards=1536,roof=448;
const fraction=x=>x-Math.floor(x);
const dist=x=>Math.abs(fraction(x+.5)-.5);

// One atlas per class. Grain, black paying compound and the end joints
// are baked together so the narrow seams filter away at a distance.
function sheet(K,kind){
  if(!stock.has(K))stock.set(K,new Map());
  const cache=stock.get(K);
  if(cache.has(kind))return cache.get(kind);
  const commuter=kind==='kucuksu',classic=kind==='pasabahce';
  const seed=commuter?152:classic?52:73;
  const px=new Uint8ClampedArray(W*H*4).fill(255);
  const width=commuter?.108:classic?.134:.121;
  for(let i=0;i<W;i++){
    const x=((i+.5)/W-.5)*14,u=x/width,index=Math.floor(u);
    const edge=dist(u),gum=1-step(.008,.085,edge);
    const pitch=3.78+hash2(index,15,seed)*1.78;
    const joint=hash2(index,91,seed)*.54+index*.378;
    for(let j=0;j<boards;j++){
      const z=(j+.5)*80/boards, end=z/pitch+joint;
      const cut=1-step(.002,.014,dist(end));
      const tone=hash2(index,Math.floor(end),seed)-.5;
      const fibre=6.8*Math.sin(22*u+7*noise(x*6,z*.89,seed)+tone*9);
      const wear=noise(x*1.41,z*.684,seed)-.5;
      const peg=Math.abs(dist(end)-.013)<.005&&Math.abs(edge-.216)<.066?12:0;
      const light=tone*24+wear*13+fibre+9*(hash2(i,j,seed)-.5)-58*gum-44*cut-peg;
      const k=(j*W+i)*4;
      px[k]=(classic?145:commuter?146:164)+light;
      px[k+1]=(classic?107:commuter?117:128)+light;
      px[k+2]=(classic?77:commuter?94:94)+light*.92;
    }
    for(let j=0;j<roof;j++){
      // Soft streaks run down the camber to the drip edge. The joins in
      // the canopy over the upper terrace are also modelled in relief.
      const z=(j+.5)/roof*18;
      const damp=step(3.76,5.25,Math.abs(x))*noise(x*.67,z*5,seed);
      const panel=hash2(Math.floor(x/.8716),Math.floor(z/4.5),seed);
      const light=9*(panel-.5)+14*(noise(x*1.13,z*.85,seed)-.5)
        +6*(hash2(i,j,seed)-.5)-damp*25-8*(1-step(.001,.014,dist(z/4.5)));
      const k=((boards+j)*W+i)*4;
      px[k]=228+light;px[k+1]=229+light;px[k+2]=222+light;
    }
  }
  const T=K.T, map=new T.DataTexture(new Uint8Array(px.buffer),W,H);
  Object.assign(map,{colorSpace:T.SRGBColorSpace,anisotropy:8,generateMipmaps:true,
    minFilter:T.LinearMipmapLinearFilter,magFilter:T.LinearFilter,needsUpdate:true});
  cache.set(kind,map);
  return map;
}

export function deckFinish(K,kind){
  return K.mat('#FFFFFF',.694,.035,{name:'ferry.weatherDeck',map:sheet(K,kind),unique:true});
}
export function dressSurface(mesh,canopy=false,centre=0){
  const {position:p,uv}=mesh.geometry.attributes;
  for(let i=0;i<p.count;i++){
    const z=p.getZ(i)-centre;
    uv.setXY(i,.5+p.getX(i)/14,(canopy?boards+roof*(.5+z/18):boards*(.5+z/80))/H);
  }
}

// The double-ended ship batches decks, hull plating and the pilothouse.
// The slab builder emits a separate cap for each finish. Only the walking
// surfaces and the pilothouse roof need UVs. The hull uses a white swatch.
export function dressShuttle(K,body,deckPaint,roofY){
  const {position:p,uv,color}=body.geometry.attributes;
  const tint=new K.T.Color(deckPaint);
  for(let i=0;i<p.count;i++){
    const deck=Math.abs(color.getX(i)-tint.r)+Math.abs(color.getY(i)-tint.g)+Math.abs(color.getZ(i)-tint.b)<.00001;
    const top=Math.abs(p.getY(i)-roofY)<.001&&color.getZ(i)>.76;
    if(!deck&&!top){uv.setXY(i,.5,.985);continue;}
    color.setXYZ(i,1,1,1);
    uv.setXY(i,.5+p.getX(i)/14,(deck?boards*(.5+p.getZ(i)/80):boards+roof*(.5+p.getZ(i)/18))/H);
  }
  body.material=K.mat('#ffffff',.58,.08,{name:'ferry.shuttlePlating',vertexColors:true,
    map:sheet(K,'kucuksu'),unique:true});
}
