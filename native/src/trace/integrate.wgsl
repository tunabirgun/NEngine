// Scene-linear path integration. One invocation owns one pixel of a row tile.
override glass_enabled:bool=false;
struct LocalLight {
    position_radius2:vec4f,
    intensity_outer:vec4f,
    direction_inner:vec4f,
    shadow:vec4f,
}
struct Parameters {
    eye:vec4f,
    right:vec4f, // camera basis, sine of sun radius
    up:vec4f, // camera basis, cosine of sun radius
    forward:vec4f, // optical axis, total samples
    sky:vec4f,
    sun:vec4f,
    lens:vec4f, // lens radius, axial focus distance, vignette, fog
    extent:vec4u,  // width, height, depth limit, local light count
    tile:vec4u,    // first row, rows, first sample, samples in batch
    lights:array<LocalLight,8>,
    environment:vec4f,
    distribution:vec4u,
}
struct Node {lo:vec3f, first:u32, hi:vec3f, count:u32,}
struct Vertex {position_u:vec4f, normal_v:vec4f, color:vec4f,}
struct Surface {base:vec4f, finish:vec4f, pattern:vec4f, image:vec4u, finish_image:vec4u, inverse:mat4x4f, optics:vec4f,}
@group(0) @binding(0) var<uniform> params:Parameters;
@group(0) @binding(1) var<storage,read> nodes:array<Node>;
@group(0) @binding(2) var<storage,read> triangles:array<vec4u>;
@group(0) @binding(3) var<storage,read> vertices:array<Vertex>;
@group(0) @binding(4) var<storage,read> surfaces:array<Surface>;
@group(0) @binding(5) var<storage,read> texels:array<u32>;
@group(0) @binding(6) var<storage,read_write> sums:array<vec4f>;
@group(0) @binding(7) var<storage,read_write> guides:array<vec4u>;
@group(0) @binding(8) var panorama:texture_2d<f32>;
@group(0) @binding(9) var panorama_filter:sampler;

fn hash_word(x:u32)->u32{
    var a=(x^(x>>16u))*0x7feb352du;
    a=(a^(a>>15u))*0x846ca68bu;
    return a^(a>>16u);
}
fn unit(x:u32)->f32{return f32(x>>8u)/16777216.;}
// Give every ray a separate random dimension for stochastic opacity.
// Hashing the previous dimension here would correlate coverage with direction.
fn advance(state:ptr<function,u32>)->u32{
    *state+=0x9e3779b9u;
    return *state;
}
fn next(state:ptr<function,u32>)->f32{
    return unit(hash_word(advance(state)));
}
fn texel(layer:vec4u,p:vec2i,srgb:bool)->vec4f{
    let dims=vec2i(layer.yz);
    let xy=vec2u(((p%dims)+dims)%dims);
    let v=unpack4x8unorm(texels[layer.x+xy.y*layer.y+xy.x]);
    if !srgb{return v;}
    return vec4f(select(pow((v.rgb+.055)/1.055,vec3f(2.4)),v.rgb/12.92,v.rgb<=vec3f(.04045)),v.a);
}
fn image_uv(a:Vertex,b:Vertex,c:Vertex,w:vec3f)->vec2f{
    return vec2f(dot(w,vec3f(a.position_u.w,b.position_u.w,c.position_u.w)),
                 dot(w,vec3f(a.normal_v.w,b.normal_v.w,c.normal_v.w)));
}
fn sample_image(layer:vec4u,uv:vec2f,srgb:bool)->vec4f{
    let x=fract(uv)*vec2f(layer.yz)-.5;
    let p=vec2i(floor(x));
    let f=fract(x);
    return mix(mix(texel(layer,p,srgb),texel(layer,p+vec2i(1,0),srgb),f.x),
        mix(texel(layer,p+vec2i(0,1),srgb),texel(layer,p+vec2i(1,1),srgb),f.x),f.y);
}
fn base_texel(s:Surface, a:Vertex,b:Vertex,c:Vertex,w:vec3f)->vec4f{
    let tint=a.color+(b.color-a.color)*w.y+(c.color-a.color)*w.z;
    if s.image.y==0u{return tint;}
    let v=sample_image(s.image,image_uv(a,b,c,w),true);
    return tint*vec4f(v.rgb,select(1.,v.a,s.pattern.w>.5));
}
fn surface_color(s:Surface,a:Vertex,b:Vertex,c:Vertex,w:vec3f,p:vec3f)->vec4f{
    var color=s.base.rgb*base_texel(s,a,b,c,w).rgb;
    var rough=s.finish.x;
    if s.pattern.x>.5{
        let local=(s.inverse*vec4f(p,1.)).xyz;
        let detail=finish(u32(s.pattern.x),local*s.pattern.y,vec3f(0.));
        color=saturate(color*mix(1.,detail.x,s.pattern.z));
        rough+=detail.y*s.pattern.z;
    }
    rough=clamp(rough,select(.045,0.,glass_enabled && s.optics.x>0.),1.);
    return vec4f(color,rough);
}
struct Ray {o:vec3f,d:vec3f,}
struct Hit {t:f32, tri:u32, uv:vec2f,}
const MISS:u32=0xffffffffu;
fn entry(node:Node,o:vec3f,invd:vec3f)->f32{
    let u=(node.lo-o)*invd;
    let v=(node.hi-o)*invd;
    let near=min(u,v);
    let far=max(u,v);
    let start=max(0.,max(max(near.x,near.y),near.z));
    return select(1e30,start,start<=min(min(far.x,far.y),far.z));
}
// Project onto the plane transverse to the dominant ray axis. Adjacent
// triangles evaluate their common edge from the same two projected vertices.
fn permute(p:vec3f,axis:u32)->vec3f{
    return select(select(p,p.yzx,axis==0u),p.zxy,axis==1u);
}
fn trace_ray(ray:Ray, start:f32, limit:f32, shadow:bool, any_hit:bool, nonce:u32, inside:u32)->Hit{
    let invd=1./select(ray.d,vec3f(1e-30),abs(ray.d)<vec3f(1e-30));
    let ad=abs(ray.d);
    let axis=select(select(2u,1u,ad.y>ad.z),0u,ad.x>max(ad.y,ad.z));
    let aligned=permute(ray.d,axis);
    let shear=aligned.xy/aligned.z;
    var hit=Hit(limit,MISS,vec2f(0.));
    var stack:array<u32,48>;
    var top=0u;
    var id=0u;
    loop {
        let node=nodes[id];
        if node.count==0u{
            let left=entry(nodes[node.first],ray.o,invd);
            let right=entry(nodes[node.first+1u],ray.o,invd);
            if min(left,right)<hit.t{
                let near=node.first+select(0u,1u,right<left);
                if max(left,right)<hit.t{
                    stack[top]=node.first+select(1u,0u,right<left);
                    top+=1u;
                }
                id=near;
                continue;
            }
        }else{
            for(var i=node.first;i<node.first+node.count;i++){
                let tri=triangles[i];
                let mat=surfaces[tri.w];
                if shadow && mat.image.w==0u {continue;}
                let a=vertices[tri.x];let b=vertices[tri.y];let c=vertices[tri.z];
                let pa=permute(a.position_u.xyz-ray.o,axis);
                let pb=permute(b.position_u.xyz-ray.o,axis);
                let pc=permute(c.position_u.xyz-ray.o,axis);
                let z=vec3f(pa.z,pb.z,pc.z);
                let x=vec3f(pa.x,pb.x,pc.x)-shear.x*z;
                let y=vec3f(pa.y,pb.y,pc.y)-shear.y*z;
                // Canonical endpoint order keeps shared edges consistent under FMA.
                let flip=tri.yzx>tri.zxy;
                let x0=select(x.yzx,x.zxy,flip);
                let x1=select(x.zxy,x.yzx,flip);
                let y0=select(y.yzx,y.zxy,flip);
                let y1=select(y.zxy,y.yzx,flip);
                let signed_edge=x0*y1-y0*x1;
                let edge=select(signed_edge,-signed_edge,flip);
                if any(edge<vec3f(0.)) && any(edge>vec3f(0.)){continue;}
                let det=edge.x+edge.y+edge.z;
                if abs(det)<1e-20{continue;}
                let t=dot(edge,z)/(det*aligned.z);
                if t<=start || t>=hit.t{continue;}
                let u=edge.y/det;
                let v=edge.z/det;
                // Stochastic coverage estimates the mixture of a surface and
                // an unobstructed ray, with deterministic alpha-test cutouts.
                // For a closed glass object, coverage decides whether the
                // ray enters the volume. A second random choice on the far
                // wall would leave unmatched boundaries and wrong absorption.
                var paired_exit=false;
                if glass_enabled && mat.optics.z>0. {
                    let normal=cross(b.position_u.xyz-a.position_u.xyz,c.position_u.xyz-a.position_u.xyz);
                    paired_exit=dot(normal,ray.d)>0.;
                    if paired_exit && tri.w!=inside {continue;}
                }
                if !paired_exit && (mat.finish.z<1. || mat.finish.w>=0. || mat.pattern.w>.5 ||
                    min(a.color.w,min(b.color.w,c.color.w))<1.) {
                    let alpha=mat.finish.z*base_texel(mat,a,b,c,vec3f(1.-u-v,u,v)).a;
                    let rejected = alpha < mat.finish.w;
                    if select(alpha <= unit(hash_word(nonce^i)), rejected, mat.finish.w >= 0.){continue;}
                }
                hit=Hit(t,i,vec2f(u,v));
                if any_hit{return hit;}
            }
        }
        if top==0u{break;}
        top-=1u;
        id=stack[top];
    }
    return hit;
}
fn light_direction(axis:vec3f,r:f32,a:f32,b:f32)->vec3f{
    let tangent=normalize(cross(axis,select(vec3f(0.,1.,0.),vec3f(1.,0.,0.),abs(axis.y)>.99)));
    let x=r*sqrt(a);
    let angle=b*6.283185307;
    return axis*sqrt(max(0.,1.-x*x))+(tangent*cos(angle)+cross(axis,tangent)*sin(angle))*x;
}
// The alias table shares the texture storage buffer. A cell spans equal
// steps of longitude and latitude. Its stored density is per steradian.
fn sky_index(uv:vec2f)->u32 {
    let size=params.distribution.xy;
    let p=min(vec2u(uv*vec2f(size)),size-1u);
    return params.distribution.z+3u*(p.x+p.y*size.x);
}

fn sample_sky(state:ptr<function,u32>)->vec4f {
    let size=params.distribution.xy;
    let count=size.x*size.y;
    let column=min(u32(next(state)*f32(count)),count-1u);
    let start=params.distribution.z+column*3u;
    let cell=select(texels[start+1u],column,next(state)<bitcast<f32>(texels[start]));
    let density=bitcast<f32>(texels[params.distribution.z+cell*3u+2u]);
    let lon=((f32(cell%size.x)+next(state))/f32(size.x)-.5)*6.28318530718;
    let theta=3.14159265359/f32(size.y);
    let row=f32(cell/size.x);
    let y=mix(cos(row*theta),cos((row+1.)*theta),next(state));
    let r=sqrt(max(0.,1.-y*y));
    let d=vec3f(sin(lon)*r,y,-cos(lon)*r);
    let env=params.environment;
    return vec4f(env.y*d.x+env.x*d.z,y,-env.x*d.x+env.y*d.z,density);
}

fn power_weight(pdf:f32,other:f32)->f32 {
    return pdf*pdf/max(pdf*pdf+other*other,1e-30);
}
// Direct-light visibility uses a straight, attenuated segment. Refraction
// is evaluated on actual path continuations, not on these shadow queries.
fn visibility(start:vec3f,d:vec3f,length_limit:f32,inside:vec3f,body:u32,state:ptr<function,u32>)->vec3f{
    if !glass_enabled {
        let hit=trace_ray(Ray(start,d),.000001,length_limit,true,true,advance(state),MISS);
        return vec3f(select(0.,1.,hit.tri==MISS));
    }
    var weight=vec3f(1.);
    var extinction=inside;
    var enclosed=body;
    var previous=0.;
    var lower=.000001;
    for(var i=0u;i<12u;i++){
        let hit=trace_ray(Ray(start,d),lower,length_limit,true,false,advance(state),enclosed);
        if hit.tri==MISS {return weight*exp(-extinction*max(0.,length_limit-previous));}
        let ids=triangles[hit.tri];
        let m=surfaces[ids.w];
        if m.optics.x==0.{return vec3f(0.);}
        let a=vertices[ids.x];let b=vertices[ids.y];let c=vertices[ids.z];
        let n=normalize(cross(b.position_u.xyz-a.position_u.xyz,c.position_u.xyz-a.position_u.xyz));
        let leaving=dot(d,n)>0.;
        let f=glass_fresnel(saturate(abs(dot(d,n))),1./m.optics.x);
        weight*=exp(-extinction*(hit.t-previous))*(1.-f);
        enclosed=select(ids.w,MISS,leaving);
        extinction=vec3f(0.);
        if !leaving {
            let w=vec3f(1.-hit.uv.x-hit.uv.y,hit.uv);
            let tint=surface_color(m,a,b,c,w,start+hit.t*d).rgb;
            extinction=absorption(tint,m.optics.y);
        }
        previous=hit.t;
        lower=previous+max(0.000015,previous*0.000002);
    }
    return vec3f(0.);
}

// Finite light disks are analytic in the direct pass. A specular glass
// continuation can also see those disks along its own reflected direction.
fn glass_highlights(ray:Ray,limit:f32,medium:vec3f)->vec3f{
    var radiance=vec3f(0.);
    if limit>=1e27 && dot(params.sun.xyz,ray.d)>params.up.w {
        radiance+=vec3f(params.sun.w/(3.14159265*params.right.w*params.right.w));
    }
    for(var i=0u;i<params.extent.w;i++){
        let source=params.lights[i];
        let delta=source.position_radius2.xyz-ray.o;
        let t=dot(delta,ray.d);
        let radius2=source.position_radius2.w;
        let offset=cross(delta,ray.d);
        if t<=0. || t>=limit || dot(offset,offset)>=radius2 {continue;}
        var flux=source.intensity_outer.rgb;
        if source.intensity_outer.w>=0.{
            flux*=smoothstep(source.intensity_outer.w,source.direction_inner.w,dot(-normalize(delta),source.direction_inner.xyz));
        }
        radiance+=flux*exp(-medium*t)/max(3.14159265*radius2,1e-8);
    }
    return radiance;
}
fn integrate(ray0:Ray,state:ptr<function,u32>,guide:ptr<function,vec4u>)->vec4f{
    var ray=ray0;
    var energy=vec3f(1.);
    var result=vec3f(0.);
    var sky_pdf=0.;
    var medium=vec3f(0.);
    var enclosed=MISS;
    var camera_path=true;
    var specular=false;
    // Viewport clipping planes are perpendicular to the optical axis.
    let axial=max(dot(params.forward.xyz,ray0.d),1e-8);
    var near=.01/axial;
    var far=10000./axial;
    for(var depth=0u;depth<params.extent.z;depth++){
        let hit=trace_ray(ray,near,far,false,false,advance(state),enclosed);
        near=.000001;
        far=1e28;
        if glass_enabled && specular {result+=energy*glass_highlights(ray,hit.t,medium);}
        if hit.tri==MISS{
            // Only a primary miss punches through the film. Refracted rays,
            // reflections and all other light paths still see the world.
            if transparent_film && depth==0u {return vec4f(0.);}
            var sky=select(vec3f(params.sky.w),params.sky.rgb,camera_path);
            if params.environment.z>=0. && (!camera_path || params.environment.w>0.){
                let uv=panorama_uv(panorama_axis(ray.d,params.environment));
                sky=textureSampleLevel(panorama,panorama_filter,uv,0.).rgb*params.environment.z;
                if sky_pdf>0. {
                    let pdf=bitcast<f32>(texels[sky_index(uv)+2u]);
                    sky*=power_weight(sky_pdf,pdf);
                }
            }
            result+=energy*sky;
            break;
        }
        if glass_enabled{energy*=exp(-medium*hit.t);}
        if depth==0u && params.lens.w>0. {
            let transmission=exp(-params.lens.w*hit.t);
            result+=params.sky.rgb*(1.-transmission);
            energy*=transmission;
        }
        let ids=triangles[hit.tri];
        let a=vertices[ids.x];let b=vertices[ids.y];let c=vertices[ids.z];
        var s=surfaces[ids.w];
        let w=vec3f(1.-hit.uv.x-hit.uv.y,hit.uv);
        if s.finish_image.y!=0u {
            let factors=sample_image(s.finish_image,image_uv(a,b,c,w),false).gb;
            s.finish.x*=factors.x;
            s.finish.y*=factors.y;
        }
        let p=ray.o+hit.t*ray.d;
        let v=-ray.d;
        var face=normalize(cross(b.position_u.xyz-a.position_u.xyz,c.position_u.xyz-a.position_u.xyz));
        let leaving=dot(face,v)<0.;
        if leaving{face=-face;}
        var n=a.normal_v.xyz*w.x+b.normal_v.xyz*w.y+c.normal_v.xyz*w.z;
        if dot(n,n)<1e-10{n=face;}else{
            n=normalize(n);
            if dot(n,face)<0.{n=-n;}
            if dot(n,v)<1e-4{n=face;}
        }
        let bias=max(0.000015,0.000002*max(dot(abs(p),abs(face)),hit.t));
        let origin=p+bias*face;
        let surface=surface_color(s,a,b,c,w,p);
        let color=surface.rgb;
        let rough=surface.w;
        let metal=s.finish.y;
        // A transparent surface may be missed on sample zero. Keep the nearest
        // accepted camera surface across all batches, including later coverage.
        if depth==0u && params.eye.w>0. && ((*guide).w==0u || hit.t<bitcast<f32>((*guide).z)) {
            *guide=vec4u(encode_normal(n),pack4x8unorm(vec4f(color,rough)),
                bitcast<u32>(hit.t),ids.w+1u);
        }
        if glass_enabled && s.optics.x>0. {
            let sigma=absorption(color,s.optics.y);
            if depth==0u && leaving {enclosed=ids.w;medium=sigma;energy*=exp(-sigma*hit.t);}
            result+=energy*color*s.base.w;
            if depth+1u==params.extent.z {break;}
            let ratio=select(1./s.optics.x,s.optics.x,leaving);
            let u0=next(state);let u1=next(state);let u2=next(state);
            let scatter=sample_glass(v,n,face,rough,ratio,vec3f(u0,u1,u2));
            if scatter.gain<=0.{break;}
            if scatter.transmitted {
                enclosed=select(ids.w,MISS,leaving);
                medium=select(sigma,vec3f(0.),leaving);
            }else{camera_path=false;}
            energy*=scatter.gain;
            let offset=select(bias,-bias,scatter.transmitted);
            ray=Ray(p+face*offset,scatter.direction);
            sky_pdf=0.;
            // Straight shadow queries already estimate transmission between a
            // diffuse or metal bounce and a lamp. Only a reflection opens a
            // new route to a disk after that bounce.
            specular=specular || camera_path || !scatter.transmitted;
            continue;
        }
        specular=false;
        camera_path=false;
        var direct=color*s.base.w;
        for(var light=0u;light<=params.extent.w;light++){
            var l=params.sun.xyz;
            var distance=1e28;
            var spread=params.right.w;
            var flux=vec3f(params.sun.w);
            if light>0u{
                let source=params.lights[light-1u];
                let delta=source.position_radius2.xyz-origin;
                distance=max(length(delta),1e-6);
                l=delta/distance;
                let r2=source.position_radius2.w;
                spread=min(sqrt(r2)/distance,.999);
                flux=source.intensity_outer.rgb/max(distance*distance,r2);
                if source.intensity_outer.w>=0. {
                    flux*=smoothstep(source.intensity_outer.w,source.direction_inner.w,dot(-l,source.direction_inner.xyz));
                }
            }
            if max(flux.x,max(flux.y,flux.z))<=0. || dot(l,n)< -spread{continue;}
            let u0=next(state);let u1=next(state);
            let sampled=light_direction(l,spread,u0,u1);
            if dot(sampled,face)<=0. || dot(sampled,n)<=0.{continue;}
            let clear=visibility(origin,sampled,distance-bias,medium,enclosed,state);
            if any(clear>vec3f(0.)){
                direct+=evaluate_bsdf(n,v,sampled,color,rough,metal)*flux*clear/max(dot(l,sampled),1e-5);
            }
        }
        // Only add a proposal when the continuation ray can see the sky.
        // A BSDF hit on another surface retains all of its throughput.
        sky_pdf=0.;
        let compete=depth<params.distribution.w && depth+1u<params.extent.z;
        if compete {
            var rng=hash_word(*state ^ 0x52763fc1u);
            let proposal=sample_sky(&rng);
            let l=proposal.xyz;
            if proposal.w>0. && dot(face,l)>0. && dot(n,l)>0. {
                let nv=saturate(dot(n,v));
                let response=bsdf_response(n,v,l,nv,bsdf_prepare(nv,color,rough,metal));
                // Match the visibility of an escaping BSDF ray, including
                // stochastic coverage and geometry with local shadows off.
                let blocker=trace_ray(Ray(origin,l),.000001,1e28,false,true,advance(&rng),enclosed);
                if blocker.tri==MISS {
                    let uv=panorama_uv(panorama_axis(l,params.environment));
                    let radiance=textureSampleLevel(panorama,panorama_filter,uv,0.).rgb;
                    direct+=response.rgb*radiance*(params.environment.z*power_weight(proposal.w,response.w)/proposal.w);
                }
            }
        }
        result+=energy*direct;
        if depth+1u==params.extent.z {break;}
        let r0=next(state);let r1=next(state);let r2=next(state);
        let bounce=sample_bsdf(n,v,color,rough,metal,vec3f(r0,r1,r2));
        if dot(bounce.direction,face)<=0.{break;}
        if compete {sky_pdf=bounce.density;}
        energy*=bounce.weight;
        let peak=max(energy.x,max(energy.y,energy.z));
        if peak<=0.{break;}
        if depth>=2u{
            let survive=clamp(peak,.05,.95);
            if next(state)>survive{break;}
            energy/=survive;
        }
        ray=Ray(origin,bounce.direction);
    }
    return vec4f(result,1.);
}
@compute @workgroup_size(8,8)
fn trace(@builtin(global_invocation_id) id:vec3u){
    if id.x>=params.extent.x || id.y>=params.tile.y{return;}
    let pixel=id.xy+vec2u(0,params.tile.x);
    let slot=pixel.y*params.extent.x+pixel.x;
    var sum=select(vec4f(0.),sums[slot],params.tile.z>0u);
    var guide=vec4u(0u);
    var second=0.;
    if params.eye.w>0. && params.tile.z>0u {
        guide=guides[slot];
        if transparent_film {
            second=bitcast<f32>(guide.w);
            guide=vec4u(guide.x&65535u,guide.y,guide.z,surface_id(guide));
        }
    }
    let scramble=hash_word(slot);
    for(var i=0u;i<params.tile.w;i++){
        let sample=params.tile.z+i;
        var state=hash_word(scramble^hash_word(sample+17u));
        let jitter=fract(vec2f(unit(scramble),unit(hash_word(scramble+1u)))+
            vec2f(.754877666,.569840296)*f32(sample));
        let uv=(vec2f(pixel)+jitter)/vec2f(params.extent.xy)*2.-1.;
        let axis=params.forward.xyz+uv.x*params.right.xyz-uv.y*params.up.xyz;
        var ray=Ray(params.eye.xyz,normalize(axis));
        if params.lens.x>0. {
            // All rays from the aperture converge on the same axial plane.
            let distance=params.lens.x*sqrt(next(&state));
            let angle=6.283185307*next(&state);
            let delta=distance*(cos(angle)*normalize(params.right.xyz)+sin(angle)*normalize(params.up.xyz));
            ray=Ray(params.eye.xyz+delta,normalize(params.lens.y*axis-delta));
        }
        let vignette=1.-.85*params.lens.z*smoothstep(.08,2.,dot(uv,uv));
        let path=integrate(ray,&state,&guide);
        let contribution=path.rgb*vignette;
        let rgb=clamp(contribution,vec3f(0.),vec3f(64000.));
        let luma=dot(rgb,vec3f(.2126,.7152,.0722));
        if transparent_film {
            sum+=vec4f(rgb,path.a);
            second+=luma*luma;
        }else{
            sum+=vec4f(rgb,luma*luma);
        }
    }
    if params.eye.w>0. {
        if transparent_film {
            // Keep full precision for nearest-hit decisions until all camera
            // samples have been taken. Only the spatial filter needs the copy.
            if params.tile.z+params.tile.w==u32(params.forward.w) {
                guide.z=(guide.z&0xfffff800u)|u32(sum.w);
            }
            guide=vec4u(guide.x|(guide.w<<16u),guide.y,guide.z,bitcast<u32>(second));
        }
        guides[slot]=guide;
    }
    sums[slot]=sum;
}
