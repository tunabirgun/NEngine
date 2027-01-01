// Relative indices are incident / outgoing. Total internal reflection
// includes the critical angle, except when both media have the same index.
fn glass_fresnel(cos_i:f32,ratio:f32)->f32{
    if ratio==1. {return 0.;}
    let sin2_t=ratio*ratio*max(0.,1.-cos_i*cos_i);
    if sin2_t>=1. {return 1.;}
    let cos_t=sqrt(1.-sin2_t);
    let s=(ratio*cos_i-cos_t)/(ratio*cos_i+cos_t);
    let p=(cos_i-ratio*cos_t)/(cos_i+ratio*cos_t);
    return saturate(.5*(s*s+p*p));
}

// Sample the GGX distribution of visible normals in a local tangent frame.
// The spherical cap maps uniformly onto the projected visible surface.
fn glass_facet(n:vec3f,v:vec3f,alpha:f32,uv:vec2f)->vec3f{
    if alpha==0. {return n;}
    let t=normalize(cross(select(vec3f(0.,1.,0.),vec3f(1.,0.,0.),abs(n.y)>.99),n));
    let b=cross(n,t);
    let stretched=normalize(vec3f(alpha*dot(v,t),alpha*dot(v,b),dot(v,n)));
    let z=1.-uv.x*(1.+stretched.z);
    let r=sqrt(max(0.,1.-z*z));
    let phi=6.28318530718*uv.y;
    let h=stretched+vec3f(r*cos(phi),r*sin(phi),z);
    return normalize((t*h.x+b*h.y)*alpha+n*max(h.z,1e-7));
}

struct GlassRay { direction:vec3f, gain:f32, transmitted:bool, }
fn sample_glass(v:vec3f,n:vec3f,face:vec3f,rough:f32,ratio:f32,u:vec3f)->GlassRay{
    if ratio==1.{return GlassRay(-v,1.,true);}
    let alpha=select(rough*rough,0.,rough<=.025);
    var h=glass_facet(n,v,alpha,u.xy);
    // A smoothed silhouette can direct a perfect event back through its
    // supporting triangle. Fall back to the actual boundary normal there.
    var incoming=saturate(dot(v,h));
    let reflected=u.z<glass_fresnel(incoming,ratio);
    var direction=select(refract(-v,h,ratio),reflect(-v,h),reflected);
    if select(dot(direction,face)>=0.,dot(direction,face)<=0.,reflected){
        if alpha>0. {return GlassRay(face,0.,false);}
        h=face;
        incoming=saturate(dot(v,h));
        if u.z<glass_fresnel(incoming,ratio){return GlassRay(reflect(-v,h),1.,false);}
        return GlassRay(normalize(refract(-v,h,ratio)),ratio*ratio,true);
    }
    let cosine=abs(dot(n,direction));
    let projected=bsdf_projected(cosine,alpha);
    let mask=select(1.,2.*cosine/max(cosine+projected,1e-8),alpha>0.);
    return GlassRay(normalize(direction),mask*select(ratio*ratio,1.,reflected),!reflected);
}

fn absorption(tint:vec3f,inverse_distance:f32)->vec3f{
    return -log(max(saturate(tint),vec3f(1e-8)))*inverse_distance;
}
