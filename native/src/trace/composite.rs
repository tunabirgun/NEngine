//! The path integrator develops straight-alpha display pixels on the CPU.
//! Share the viewport's GPU pass for these pixels only. Linear EXR samples
//! bypass it and stay premultiplied.
use super::*;
use crate::compositor::{Composite,Compositor};

pub(super) struct Post {
    pipeline: Compositor,
    input: wgpu::Texture,
    readback:Option<wgpu::Buffer>,
}

impl Post {
    pub(super) fn new(device:&wgpu::Device,[width,height]:[u32;2])->Self {
        use wgpu::TextureUsages as Usage;
        let input=device.create_texture(&wgpu::TextureDescriptor{
            label:Some("Developed path image"),
            size:wgpu::Extent3d{width,height,depth_or_array_layers:1},
            mip_level_count:1,
            sample_count:1,
            dimension:wgpu::TextureDimension::D2,
            format:wgpu::TextureFormat::Rgba8Unorm,
            usage:Usage::TEXTURE_BINDING|Usage::COPY_DST|Usage::COPY_SRC,
            view_formats:&[],
        });
        Self{pipeline:Compositor::new(device),input,readback:None}
    }

    pub(super) fn apply(&mut self,device:&wgpu::Device,queue:&wgpu::Queue,settings:&Composite, image:&mut Image)->Result<(),String>{
        queue.write_texture(self.input.as_image_copy(),&image.rgba,wgpu::TexelCopyBufferLayout{
            offset:0,
            bytes_per_row:Some(self.input.width()*4),
            rows_per_image:None,
        },self.input.size());
        let output=self.pipeline.apply(device,queue,&self.input,settings);
        if output!=self.input {
            image.rgba=crate::gpu::read_texture(&mut self.readback,device,queue,&output)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::Object;
    use crate::mesh::Mesh;

    #[test]
    #[ignore="requires a working native compute adapter"]
    fn display_effects_leave_linear_paths_and_their_coverage_unchanged(){
        let (device,queue)=crate::offscreen().unwrap();
        let mut scene=Scene::empty();
        let mut card=Object::new("Glow",Mesh::cube(),false);
        card.material.color=Vec3::new(0.25,0.5,1.);
        card.material.emission=1.6;
        scene.objects.push(card);
        scene.transparent_background=true;
        let cancel=AtomicBool::new(false);
        let options=Options{size:[57,41],samples:4,bounces:1,denoise:false,shutter:0,motion_steps:2};
        let mut film=Film::new(&device,&queue,&scene,options,&cancel,false).unwrap();
        let original=film.frame(&device,&queue,&scene,&cancel,None).unwrap();
        assert!(film.post.is_none());
        scene.composite=Composite::prism();
        let mut preview=false;
        let adjusted=film.frame(&device,&queue,&scene,&cancel,Some(&mut |_,data|preview|=data.is_some())).unwrap();
        assert!(preview);
        assert!(original.linear==adjusted.linear);
        assert!(original.rgba!=adjusted.rgba);
        assert_eq!(adjusted.rgba.len(),57*41*4);
        scene.composite=Composite::default();
        let restored=film.frame(&device,&queue,&scene,&cancel,None).unwrap();
        assert!(restored.rgba==original.rgba);
    }
}
