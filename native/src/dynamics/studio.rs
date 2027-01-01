//! A single four-second dolly around a lacquered tabletop. The striker
//! reaches the rack after about one second. All movement comes from the bake.
use super::*;
use crate::{
    mesh::Mesh,
    scene::{Camera, Light},
};
use glam::vec3;

fn cube(name: &str, position: Vec3, half: Vec3, tint: Vec3) -> Object {
    let mut o = Object::new(name, Mesh::cube(), false);
    o.transform.position = position;
    o.transform.scale = half;
    o.material.color = tint;
    o
}

fn setup() -> Scene {
    let mut s = Scene::empty();
    s.end = 120;
    s.fps = 30;
    s.grid = false;
    s.shutter = 120;
    s.export_samples = 8;
    s.soft_highlights = true;
    s.ambient = 0.24;
    s.energy = 3.7;
    s.sun = vec3(-0.44, 0.87, 0.48);
    s.background = vec3(0.032, 0.049, 0.072);
    s.vignette = 0.23;
    s.camera = Camera {
        target: vec3(0., 0.84, 0.57),
        yaw: 0.43,
        pitch: 0.36,
        distance: 8.25,
        fov: 36.,
    };
    s.camera_keys.insert(1, s.camera);
    s.camera_keys.insert(
        s.end,
        Camera {
            target: vec3(0., 0.50, -1.0),
            yaw: -0.26,
            pitch: 0.52,
            distance: 9.9,
            fov: 40.,
        },
    );
    let mut light = Light::new(Vec3::ZERO, false, 1.);
    light.position = vec3(2.7, 3.6, -3.5);
    light.color = vec3(1., 0.66, 0.41);
    light.power = 124.;
    light.radius = 0.61;
    s.lights.push(light);

    let mut ball = Object::new("Ivory striker", Mesh::sphere(), true);
    ball.transform.position = vec3(0.13, 0.38, 2.83);
    ball.transform.scale = Vec3::splat(0.38);
    ball.material.color = vec3(0.99, 0.81, 0.53);
    ball.material.roughness = 0.15;
    ball.material.metallic = 0.22;
    ball.body = Body {
        mode: Mode::Dynamic,
        shape: Shape::Sphere,
        mass: 5.4,
        velocity: vec3(0., 0., -3.25),
        spin: vec3((-3.25_f32 / 0.38).to_degrees(), 0., 0.),
        restitution: 0.45,
        ..Default::default()
    };
    s.objects.push(ball);

    let tile = Object::new("Tile", Mesh::rounded_cube(), true);
    let colors = [
        vec3(0.034, 0.34, 0.45),
        vec3(0.84, 0.13, 0.038),
        vec3(0.048, 0.54, 0.52),
        vec3(0.98, 0.50, 0.065),
    ];
    for (row, color) in colors.into_iter().enumerate() {
        let count = 4 - row;
        for col in 0..count {
            let mut o = tile.clone();
            o.name = format!("Block {}.{}", row + 1, col + 1);
            o.transform.position = vec3(
                (col as f32 - (count - 1) as f32 * 0.5) * 0.62,
                0.30 + row as f32 * 0.60,
                -0.7,
            );
            o.transform.scale = Vec3::splat(0.30);
            o.material.color = color;
            o.material.metallic = 0.13;
            o.material.roughness = 0.21;
            o.body = Body {
                mode: Mode::Dynamic,
                mass: 0.36,
                restitution: 0.25,
                friction: 0.50,
                ..Default::default()
            };
            s.objects.push(o);
        }
    }

    let mut table = cube(
        "Tabletop",
        vec3(0., -0.15, -1.),
        vec3(4.2, 0.15, 6.1),
        vec3(0.052, 0.12, 0.16),
    );
    table.material.roughness = 0.39;
    s.objects.push(table);
    let brass = vec3(0.80, 0.43, 0.13);
    for sign in [-1., 1.] {
        let mut rail = cube(
            &format!("Rail {sign}"),
            vec3(4.22 * sign, 0.04, -1.),
            vec3(0.10, 0.20, 6.1),
            brass,
        );
        rail.material.metallic = 0.78;
        rail.body.mode = Mode::Fixed;
        s.objects.push(rail);
        let mut line = cube(
            &format!("Inlay {sign}"),
            vec3(1.58 * sign, 0.0005, -1.),
            vec3(0.012, 0.001, 6.),
            brass,
        );
        line.material.metallic = 0.62;
        s.objects.push(line);
    }
    let mut stop = cube(
        "Back rail",
        vec3(0., 0.20, -7.),
        vec3(4.12, 0.28, 0.10),
        brass,
    );
    stop.body.mode = Mode::Fixed;
    stop.material.metallic = 0.62;
    s.objects.push(stop);
    let mut floor = cube(
        "Studio floor",
        vec3(0., -0.55, 0.),
        vec3(60., 0.12, 60.),
        s.background,
    );
    floor.material.roughness = 0.65;
    s.objects.push(floor);
    s
}

pub fn demo() -> Scene {
    let mut scene = setup();
    bake(&mut scene).expect("Built-in dynamics study must bake");
    scene
}
