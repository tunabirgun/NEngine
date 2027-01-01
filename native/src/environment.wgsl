// Inverse of the artist's positive Y rotation. Longitude zero looks down -Z.
fn panorama_axis(d:vec3f,env:vec4f)->vec3f{
    return vec3f(env.y*d.x-env.x*d.z,d.y,env.x*d.x+env.y*d.z);
}
fn panorama_uv(d:vec3f)->vec2f{
    let longitude=atan2(d.x,select(-d.z,1.,d.x==0. && d.z==0.));
    return vec2f(.5+longitude*0.15915494309,acos(clamp(d.y,-1.,1.))*0.31830988618);
}
