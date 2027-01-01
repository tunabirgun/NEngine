use super::*;
use crate::effects::Emitter;

fn xyz(
    ui: &mut Ui,
    title: &str,
    v: &mut Vec3,
    range: std::ops::RangeInclusive<f32>,
    speed: f64,
) -> bool {
    ui.label(title);
    let mut changed = false;
    ui.horizontal(|ui| {
        let width = ((ui.available_width() - 2. * ui.spacing().item_spacing.x) / 3.).floor();
        for (i, name) in ["X  ", "Y  ", "Z  "].into_iter().enumerate() {
            changed |= ui
                .add_sized(
                    [width, 25.],
                    DragValue::new(&mut v[i])
                        .prefix(name)
                        .speed(speed)
                        .range(range.clone())
                        .max_decimals(3),
                )
                .changed();
        }
    });
    changed
}
fn slider(ui: &mut Ui, label: &str, n: &mut f32, min: f32, max: f32) -> bool {
    ui.add(
        Slider::new(n, min..=max)
            .text(label)
            .clamping(egui::SliderClamping::Edits),
    )
    .changed()
}
fn color(ui: &mut Ui, label: &str, v: &mut Vec3) -> bool {
    ui.horizontal(|ui| {
        let mut rgb = v.to_array();
        let response = ui.color_edit_button_rgb(&mut rgb);
        ui.label(label);
        if response.changed() {
            *v = Vec3::from(rgb);
        }
        response.changed()
    })
    .inner
}
fn world(ui: &mut Ui, s: &mut Scene) -> bool {
    ui.strong("Camera");
    let mut changed = slider(ui, "Lens angle", &mut s.camera.fov, 5., 120.);
    changed |= slider(ui, "Aperture", &mut s.aperture, 0., 1.);
    if s.aperture > 0. {
        changed |= ui
            .add(
                DragValue::new(&mut s.focus)
                    .range(0.01..=10000.)
                    .speed(0.01)
                    .prefix("Focus distance "),
            )
            .changed();
        if ui.button("Focus on view center").clicked() {
            s.focus = s.camera.distance;
            changed = true;
        }
    }
    changed |= slider(ui, "Vignette", &mut s.vignette, 0., 1.);
    changed |= slider(ui, "Exposure", &mut s.exposure, -5., 5.);
    changed |= ui
        .checkbox(&mut s.soft_highlights, "Soft highlight roll-off")
        .changed();
    changed |= color(ui, "Background", &mut s.background);
    ui.separator();
    ui.strong("Sun");
    let mut dir = s.sun;
    if xyz(ui, "Direction to light", &mut dir, -1.0..=1., 0.01) && dir.length() > 0.001 {
        s.sun = dir;
        changed = true;
    }
    changed |= slider(ui, "Energy", &mut s.energy, 0., 12.);
    changed |= ui
        .add(
            Slider::new(&mut s.sun_angle, 0.1..=20.)
                .logarithmic(true)
                .text("Diameter")
                .suffix("°")
                .max_decimals(2),
        )
        .on_hover_text(
            "Angular diameter of the sun. Larger disks soften shadows and broaden reflections.",
        )
        .changed();
    if s.environment.is_none() {
        changed |= slider(ui, "Ambient", &mut s.ambient, 0., 2.);
    }
    changed |= ui.checkbox(&mut s.reflections, "Screen-space reflections")
        .on_hover_text("Reflect visible geometry on glossy surfaces. Hidden or off-camera geometry cannot be reflected.")
        .changed();
    ui.collapsing("Ambient occlusion", |ui| {
        changed |= ui.add(Slider::new(&mut s.occlusion.strength,0.0..=1.0).text("Strength"))
            .on_hover_text("Darken nearby contacts in the studio renderer. Zero skips this step. The path tracer uses its own indirect lighting.")
            .changed();
        let mut auto=s.occlusion.radius==0.;
        if ui.checkbox(&mut auto,"Follow camera distance").changed() {
            s.occlusion.radius=if auto {0.} else {s.occlusion.distance(s.camera.distance).clamp(0.0001,10000.)};
            changed=true;
        }
        if !auto {
            changed|=ui.add(Slider::new(&mut s.occlusion.radius,0.0001..=10000.).logarithmic(true).text("Radius"))
                .on_hover_text("Fixed distance in scene units. The screen search stops at 55 pixels.")
                .changed();
        }
        if ui.small_button("Reset occlusion").clicked() {
            s.occlusion=Default::default();
            changed=true;
        }
    });
    ui.separator();
    ui.strong("Local lights");
    changed |= ui
        .checkbox(&mut s.local_shadows, "Point and spot shadows")
        .on_hover_text(
            "Depth maps add shadows from local lights. Point lights render six views per light.",
        )
        .changed();
    changed |= ui
        .checkbox(&mut s.sample_light_radius, "Sample light radius")
        .on_hover_text("Spread highlights over the emitter. Disable for quicker rendering.")
        .changed();
    ui.add_enabled_ui(s.lights.len() < 8, |ui| {
        ui.horizontal(|ui| {
            for (label, spot) in [("Add point", false), ("Add spot", true)] {
                if ui.button(label).clicked() {
                    s.lights.push(crate::scene::Light::new(
                        s.camera.target,
                        spot,
                        (s.camera.distance / 8.).clamp(0.01, 100.),
                    ));
                    changed = true;
                }
            }
        });
    });
    let mut remove = None;
    for (index, l) in s.lights.iter_mut().enumerate() {
        ui.scope_builder(
            UiBuilder::new()
                .id_salt(index)
                .accessibility_role(egui::Role::Group)
                .accessibility_label(format!("Local light {}", index + 1)),
            |ui| {
                ui.separator();
                ui.horizontal(|ui| {
                    let kind = if l.angle > 0. { "Spot" } else { "Point" };
                    changed |= ui
                        .checkbox(&mut l.visible, format!("{kind} {}", index + 1))
                        .changed();
                    if ui.small_button("Remove").clicked() {
                        remove = Some(index);
                    }
                });
                changed |= color(ui, "Light color", &mut l.color);
                changed |= xyz(ui, "Position", &mut l.position, -10000.0..=10000., 0.02);
                changed |= ui
                    .add(
                        DragValue::new(&mut l.power)
                            .prefix("Power ")
                            .range(0.0..=1e6)
                            .speed(0.5),
                    )
                    .changed();
                changed |= slider(ui, "Radius", &mut l.radius, 0.001, 2.);
                if l.angle > 0. {
                    changed |= slider(ui, "Cone (°)", &mut l.angle, 1., 179.);
                    let mut d = l.direction;
                    if xyz(ui, "Direction", &mut d, -1.0..=1., 0.01) && d.length() > 0.001 {
                        l.direction = d.normalize();
                        changed = true;
                    }
                    if ui.button("Aim at view center").clicked()
                        && let Some(d) = (s.camera.target - l.position).try_normalize()
                    {
                        l.direction = d;
                        changed = true;
                    }
                }
            },
        );
    }
    if let Some(i) = remove {
        s.lights.remove(i);
        changed = true;
    }
    changed
}
#[test]
fn world_exposes_named_groups_for_all_eight_local_lights() {
    let ctx = Context::default();
    ctx.enable_accesskit();
    let mut scene = Scene::empty();
    scene.lights = (0..8)
        .map(|i| crate::scene::Light::new(Vec3::ZERO, i % 2 == 1, 1.))
        .collect();
    let mut result = ctx.run_ui(RawInput::default(), |ui| {
        ScrollArea::vertical().show(ui, |ui| {
            world(ui, &mut scene);
        });
    });
    result.textures_delta.clear();
    let tree = result.platform_output.accesskit_update.unwrap();
    for i in 1..=8 {
        let name = format!("Local light {i}");
        let groups = tree
            .nodes
            .iter()
            .filter(|(_, n)| n.role() == egui::Role::Group && n.label() == Some(name.as_str()))
            .count();
        assert_eq!(groups, 1, "{name}");
    }
}

fn effects(ui: &mut Ui, s: &mut Scene) -> bool {
    ui.strong("Atmosphere");
    let mut changed = slider(ui, "Bloom", &mut s.bloom, 0., 2.);
    changed |= slider(ui, "Fog", &mut s.fog, 0., 0.35);
    ui.separator();
    ui.strong("Particles");
    let e = &mut s.emitter;
    ui.horizontal_wrapped(|ui| {
        for (label, preset) in [
            ("Embers", Emitter::embers as fn() -> Emitter),
            ("Fountain", Emitter::fountain),
            ("Snow", Emitter::snow),
        ] {
            if ui.button(label).clicked() {
                *e = preset();
                changed = true;
            }
        }
    });
    changed |= ui.checkbox(&mut e.enabled, "Enable emitter").changed();
    if e.enabled {
        changed |= xyz(ui, "Origin", &mut e.origin, -10000.0..=10000., 0.02);
        changed |= color(ui, "Color", &mut e.color);
        changed |= ui
            .add(
                Slider::new(&mut e.count, 1..=4096)
                    .logarithmic(true)
                    .text("Count"),
            )
            .changed();
        changed |= slider(ui, "Size", &mut e.size, 0.003, 0.25);
        changed |= slider(ui, "Speed", &mut e.speed, -20., 20.);
        changed |= slider(ui, "Spread", &mut e.spread, 0., 20.);
        changed |= slider(ui, "Gravity", &mut e.gravity, -20., 20.);
        changed |= slider(ui, "Life (s)", &mut e.lifetime, 0.1, 10.);
        changed |= slider(ui, "Emission", &mut e.emission, 0., 20.);
        changed |= ui
            .add(DragValue::new(&mut e.seed).prefix("Seed "))
            .changed();
    }
    changed
}
fn surface(ui: &mut Ui, o: &mut crate::scene::Object, status: &mut String) -> bool {
    let m = &mut o.material;
    let mut changed = false;
    ui.strong("Material");
    ui.horizontal_wrapped(|ui| {
        for (label, c, r, metal, emit) in [
            ("Porcelain", [0.78, 0.8, 0.82], 0.25, 0., 0.),
            ("Copper", [0.95, 0.38, 0.16], 0.22, 0.96, 0.),
            ("Satin", [0.02, 0.29, 0.37], 0.44, 0.2, 0.),
            ("Lamp", [1., 0.56, 0.21], 0.56, 0., 4.),
        ] {
            if ui.button(label).clicked() {
                *m = crate::scene::Material {
                    color: c.into(),
                    roughness: r,
                    metallic: metal,
                    emission: emit,
                    ..Default::default()
                };
                changed = true;
            }
        }
    });
    let mut optical = m.glass.is_some();
    if ui
        .checkbox(&mut optical, "Optical glass")
        .on_hover_text(
            "Trace refraction through closed surfaces. The viewport approximates transmission.",
        )
        .changed()
    {
        m.glass = optical.then(crate::scene::Glass::default);
        changed = true;
    }
    if let Some(g) = &mut m.glass {
        ui.horizontal_wrapped(|ui| {
            for (name, value) in [("Water", 1.333), ("Crown", 1.52), ("Crystal", 1.67)] {
                if ui.button(name).clicked() {
                    g.ior = value;
                    changed = true;
                }
            }
        });
        changed |= slider(ui, "Index of refraction", &mut g.ior, 1., 2.5);
        changed |= ui
            .add(
                Slider::new(&mut g.distance, 0.001..=10000.)
                    .logarithmic(true)
                    .text("Tint distance"),
            )
            .changed();
        ui.weak("Use a closed mesh, outward normals and 8–12 bounces in Path trace.");
    }
    changed |= color(
        ui,
        if optical {
            "Transmission"
        } else {
            "Base color"
        },
        &mut m.color,
    );
    if o.vertex_colors.is_some()
        && ui
            .button("Remove vertex colors")
            .on_hover_text("Clear the imported RGBA layer from this mesh.")
            .clicked()
    {
        o.vertex_colors = None;
        changed = true;
    }
    changed |= slider(ui, "Roughness", &mut m.roughness, 0., 1.);
    if !optical {
        changed |= slider(ui, "Metallic", &mut m.metallic, 0., 1.);
    }
    changed |= slider(ui, "Emission", &mut m.emission, 0., 20.);
    changed |= slider(ui, "Opacity", &mut m.opacity, 0., 1.);
    if o.texture.is_some() {
        changed |= ui
            .checkbox(&mut m.use_texture_alpha, "Use image alpha")
            .on_hover_text("Multiply the material opacity by the image's alpha channel.")
            .changed();
    }
    let mut mask = m.alpha_cutoff.is_some();
    if ui
        .checkbox(&mut mask, "Alpha cutout")
        .on_hover_text("Keep only fragments at or above the threshold.")
        .changed()
    {
        m.alpha_cutoff = mask.then_some(0.5);
        changed = true;
    }
    if let Some(value) = &mut m.alpha_cutoff {
        changed |= ui
            .add(
                Slider::new(value, 0.0..=1.0)
                    .clamping(egui::SliderClamping::Edits)
                    .text("Threshold"),
            )
            .changed();
    }
    ui.separator();
    ui.strong("Image map");
    if ui.button("Choose PNG or JPEG…").clicked()
        && let Some(path) = FileDialog::new()
            .add_filter("Color image", &["png", "jpg", "jpeg"])
            .pick_file()
    {
        match crate::texture::Texture::load(&path, &o.mesh) {
            Ok(mut tex) => {
                if let Some(previous) = &o.texture {
                    tex.inherit_mapping(previous);
                }
                o.texture = Some(std::sync::Arc::new(tex));
                m.color = Vec3::ONE;
                changed = true;
            }
            Err(e) => *status = e,
        }
    }
    if let Some(t) = &mut o.texture {
        if t.finish_only() {
            ui.weak("Uniform base color");
        } else {
            ui.label(format!("{} × {} color", t.width, t.height));
        }
        ui.label("UV projection");
        ui.horizontal_wrapped(|ui| {
            for (label, u, v) in [("XY", 0, 1), ("XZ", 0, 2), ("ZY", 2, 1)] {
                if ui.button(label).clicked() {
                    std::sync::Arc::make_mut(t).project(&o.mesh, u, v);
                    changed = true;
                }
            }
        });
        if t.finish.is_some() && !t.finish_only() && ui.button("Remove color image").clicked() {
            let mut white = crate::texture::Texture::white(&o.mesh);
            white.inherit_mapping(t);
            *t = std::sync::Arc::new(white);
            m.use_texture_alpha = false;
            changed = true;
        }
        if ui
            .button(if t.finish.is_some() {
                "Remove all maps"
            } else {
                "Remove map"
            })
            .clicked()
        {
            o.texture = None;
            m.use_texture_alpha = false;
            changed = true;
        }
    }
    ui.separator();
    ui.strong("Metallic and roughness map");
    ui.weak(if optical {
        "Green × Roughness · Glass ignores metal"
    } else {
        "Green × Roughness · Blue × Metallic"
    });
    if ui.button("Load finish map…")
        .on_hover_text("Use a linear PNG or JPEG with the color image’s UVs. The first map sets the active factors to 1.")
        .clicked() && let Some(path)=FileDialog::new().add_filter("Linear image", &["png","jpg","jpeg"]).pick_file(){
        match crate::texture::FinishMap::load(&path).and_then(|map|o.set_finish(map)){
            Ok(())=>{changed=true;*status="Finish map loaded. Adjust the factors in Material.".into();}
            Err(e)=>*status=e,
        }
    }
    if let Some(t) = &mut o.texture
        && let Some(map) = &t.finish
    {
        ui.label(format!("{} × {} linear", map.width, map.height));
        if ui.button("Remove finish map").clicked() {
            if t.finish_only() {
                o.texture = None;
                o.material.use_texture_alpha = false;
            } else {
                std::sync::Arc::make_mut(t).finish = None;
            }
            changed = true;
        }
    }
    let m = &mut o.material;
    ui.separator();
    ui.strong("Surface pattern");
    ui.horizontal_wrapped(|ui| {
        for (i, name) in ["Plain", "Wood", "Marble", "Checker", "Brushed"]
            .iter()
            .enumerate()
        {
            changed |= ui
                .selectable_value(&mut m.pattern, i as u32, *name)
                .changed();
        }
    });
    if m.pattern != 0 {
        changed |= ui
            .add(
                Slider::new(&mut m.frequency, 0.01..=1000.)
                    .logarithmic(true)
                    .text("Frequency"),
            )
            .changed();
        changed |= slider(ui, "Contrast", &mut m.contrast, 0., 1.);
    }
    changed |= ui.checkbox(&mut o.smooth, "Smooth shading").changed();
    if o.blended() {
        ui.weak("Transparent surfaces receive shadows but do not cast them.");
    } else {
        changed |= ui.checkbox(&mut o.cast_shadow, "Cast shadows").changed();
    }
    changed
}
fn rig_editor(ui: &mut Ui, o: &mut crate::scene::Object, frame: u32) -> Result<bool, String> {
    ui.strong(&o.name);
    if o.cloth.is_some() {
        ui.label("Freeze or remove cloth in Physics before binding a rig.");
        return Ok(false);
    }
    if o.rig.is_none() {
        if o.base.is_some() {
            ui.label("Apply the modifiers in Object before binding a rig.");
        } else {
            let id = ui.make_persistent_id("bind-count");
            let mut count = ui.data(|d| d.get_temp::<usize>(id)).unwrap_or(4);
            ui.label("Bind along the longest local axis. Add branches in Rest and paint influence in Weights.");
            let bind = ui
                .horizontal_wrapped(|ui| {
                    ui.add(
                        DragValue::new(&mut count)
                            .prefix("Bones ")
                            .range(1..=crate::rig::MAX_BONES),
                    )
                    .on_hover_text(format!(
                        "Drag or type a chain length from 1 to {}.",
                        crate::rig::MAX_BONES
                    ));
                    ui.button("Bind rig").clicked()
                })
                .inner;
            ui.data_mut(|d| d.insert_temp(id, count));
            if bind {
                o.bind_rig_count(count)?;
                if let Some(rig) = o.rig.as_ref() {
                    rig.select_bone(ui.ctx(), usize::from(count > 1));
                }
                return Ok(true);
            }
        }
        return Ok(false);
    }
    ui.horizontal_wrapped(|ui| {
        if ui
            .button("Bake pose")
            .on_hover_text("Keep this frame as an editable mesh and remove the rig")
            .clicked()
        {
            o.bake();
        }
        if ui
            .button("Unbind")
            .on_hover_text("Restore the rest mesh and remove the rig")
            .clicked()
        {
            o.unbind();
        }
    });
    let Some(rig) = o.rig.as_mut() else {
        return Ok(true);
    };
    ui.separator();
    if rig.ui(ui, o.base.as_deref().ok_or("Missing rest mesh")?, frame)? {
        o.mesh = o.pose(frame)?;
        return Ok(true);
    }
    Ok(false)
}
impl App {
    pub(super) fn properties(&mut self, ui: &mut Ui) {
        egui::Panel::right("inspector")
            .default_size(300.)
            .min_size(270.)
            .max_size(480.)
            .frame(Frame::new().fill(PANEL).inner_margin(10))
            .show(ui, |ui| {
                if self.controls.gesture.is_some() {
                    ui.disable();
                }
                ui.horizontal(|ui| {
                    let old_mode = self.ed.mode;
                    self.outliner.collections(ui, &mut self.ed, &mut self.playing);
                    if old_mode == Mode::Paint && self.ed.mode == Mode::Object {
                        self.tab = Tab::Object;
                    }
                    let total = self.ed.local().map_or(self.ed.state.scene.objects.len(), |m| m.len());
                    let count = if !self.ed.state.others.is_empty() && self.ed.mode == Mode::Object {
                        format!("{} / {total} selected", self.ed.state.others.len() + 1)
                    } else if total == 1 {
                        "1 object".into()
                    } else {
                        format!("{total} objects")
                    };
                    ui.add_sized(
                        [(ui.available_width() - 64.).max(35.), 25.],
                        Label::new(RichText::new(&count).color(MUTED)).truncate(),
                    )
                    .on_hover_text(count);
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        ui.menu_button("+ Add", |ui| self.add(ui));
                    });
                });
                ui.separator();
                let mut toggle = None;
                let mut selected = None;
                let shift = ui.input(|x| self.outliner.click_shift(&x.events, x.modifiers.shift));
                let rows = self.outliner.rows(ui, &mut self.ed);
                let row_height = 27.;
                ScrollArea::vertical()
                    .id_salt("objects")
                    .max_height((ui.available_height() * 0.31).clamp(80., 228.))
                    .auto_shrink([false, false])
                    .show_rows(ui, row_height - 6., rows.len(), |ui, range| {
                        for &i in &rows[range] {
                            let o = &self.ed.state.scene.objects[i];
                            ui.push_id(i, |ui| {
                                ui.horizontal(|ui| {
                                    let mut visible = o.visible;
                                    if ui
                                        .checkbox(&mut visible, "")
                                        .on_hover_text("Change object visibility in the project and render")
                                        .changed()
                                    {
                                        toggle = Some(i);
                                    }
                                    let current = self.ed.state.selected == Some(i);
                                    let chosen = current
                                        || (self.ed.mode == Mode::Object
                                            && self.ed.state.others.contains(&i));
                                    let label = if o.name.is_empty() {
                                        "Untitled"
                                    } else {
                                        &o.name
                                    };
                                    let row = ui.add_sized(
                                            [ui.available_width(), 22.],
                                            Button::selectable(
                                                chosen,
                                                RichText::new(label).color(if current {
                                                    GOLD
                                                } else if chosen {
                                                    Color32::from_rgb(105, 220, 248)
                                                } else if visible {
                                                    Color32::from_gray(225)
                                                } else {
                                                    MUTED
                                                }),
                                            )
                                            .truncate(),
                                        );
                                    if row.clicked() {
                                        let extend = if row.clicked_by(PointerButton::Primary) {
                                            shift
                                        } else {
                                            ui.input(|x| x.modifiers.shift)
                                        };
                                        selected = Some((i, extend));
                                    }
                                    if !o.collection.is_empty() {
                                        row.on_hover_text(format!("{} / {label}", o.collection));
                                    }
                                })
                            });
                        }
                    });
                if let Some(i) = toggle {
                    self.ed.change(|s| {
                        s.scene.objects[i].visible ^= true;
                        if !s.scene.objects[i].visible && !s.others.is_empty() {
                            s.deselect(i);
                        }
                    });
                }
                if let Some((i, extend)) = selected {
                    if extend && self.ed.mode == Mode::Object {
                        self.ed.state.toggle(i);
                    } else {
                        self.ed.state.select(Some(i));
                    }
                }
                ui.separator();
                for row in [
                    &[
                        (Tab::Object, "Object"),
                        (Tab::Surface, "Surface"),
                        (Tab::Rig, "Rig"),
                        (Tab::Paint, "Paint"),
                    ][..],
                    &[
                        (Tab::World, "World"),
                        (Tab::Effects, "FX"),
                        (Tab::Physics, "Physics"),
                        (Tab::Composite, "Composite"),
                    ][..],
                ] {
                    ui.horizontal(|ui| {
                        ui.spacing_mut().button_padding.x = 3.;
                        ui.spacing_mut().item_spacing.x = 4.;
                        let width = ((ui.available_width()
                            - (row.len() - 1) as f32 * ui.spacing().item_spacing.x)
                            / row.len() as f32)
                            .floor();
                        for &(tab, label) in row {
                            if ui
                                .add_sized([width, 25.], Button::selectable(self.tab == tab, label))
                                .clicked()
                            {
                                self.tab = tab;
                                ui.ctx().request_repaint();
                                if tab == Tab::Rig {
                                    self.camera_track = false;
                                }
                                if tab == Tab::Paint {
                                    if !self.ed.state.others.is_empty() {
                                        self.ed.state.select(self.ed.state.selected);
                                    }
                                    self.ed.mode = Mode::Paint;
                                    self.playing = false;
                                    self.camera_preview = false;
                                } else if self.ed.mode == Mode::Paint {
                                    self.ed.mode = Mode::Object;
                                }
                            }
                        }
                    });
                }
                ui.separator();
                self.look.selection(self.ed.state.selected);
                // A separate accessible group per tab keeps a long light list
                // from flattening into the scene tree and reusing widget IDs.
                let body = UiBuilder::new()
                    .id_salt(("properties", self.tab as u8))
                    .accessibility_role(egui::Role::Group)
                    .accessibility_label(match self.tab {
                        Tab::Physics => "Physics",
                        Tab::Object => "Object properties",
                        Tab::Surface => "Surface properties",
                        Tab::Paint => "Paint tools",
                        Tab::Rig => "Rig tools",
                        Tab::World => "World settings",
                        Tab::Effects => "Effects",
                        Tab::Composite => "Compositor",
                    });
                ScrollArea::vertical()
                    .id_salt(("inspector-body", self.tab as u8))
                    .auto_shrink([false, false])
                    .show(ui, |ui| ui.scope_builder(body, |ui| {
                        ui.spacing_mut().slider_width = (ui.available_width() - 125.).max(95.);
                        if self.tab == Tab::Physics {
                            self.physics(ui);
                            return;
                        }
                        if self.ed.mode==Mode::Object && !self.ed.state.others.is_empty()
                            && matches!(self.tab, Tab::Object | Tab::Surface) {
                            ui.weak("Fields edit the active object. Use G, R or S to transform the selection.");
                        }
                        let before = self.ed.state.clone();
                        let s = &mut self.ed.state;
                        let frame = s.scene.frame;
                        if self.tab == Tab::Paint {
                            self.paint.set_scene_bytes(
                                s.scene.composite.overlay().map_or(0, |t| t.rgba.len())
                                    + s.scene
                                        .objects
                                        .iter()
                                        .map(|o| o.texture.as_ref().map_or(0, |t| t.image_bytes()) +
                                            o.vertex_colors.as_ref().map_or(0, |v|v.len()*size_of::<glam::Vec4>()))
                                        .sum::<usize>(),
                            );
                        }
                        let mut changed = false;
                        match self.tab {
                            Tab::World => {
                                if self.allow_close
                                    || self.pending.is_some()
                                    || self.loading.is_some()
                                    || ui.input(|i| i.viewport().close_requested())
                                {
                                    ui.disable();
                                }
                                changed = panorama::controls(
                                    ui,
                                    &mut s.scene,
                                    &mut self.panorama,
                                    &mut self.ed.status,
                                );
                                changed |= world(ui, &mut s.scene);
                            }
                            Tab::Effects => changed = effects(ui, &mut s.scene),
                            Tab::Composite => changed = s.scene.composite.ui(ui),
                            tab => {
                                let Some(o) = s.active_mut() else {
                                    ui.label(
                                        "Select a mesh in the viewport or add one to the scene.",
                                    );
                                    return;
                                };
                                if tab == Tab::Paint {
                                    changed = self.paint.ui(ui, o, &mut self.ed.status);
                                } else if tab == Tab::Rig {
                                    match rig_editor(ui, o, frame) {
                                        Ok(did_edit) => changed = did_edit,
                                        Err(e) => {
                                            self.ed.state = before;
                                            self.ed.status = e;
                                            return;
                                        }
                                    }
                                } else if tab == Tab::Surface {
                                    changed = self.look.ui(ui, &self.gpu, o);
                                    changed |= surface(ui, o, &mut self.ed.status);
                                    if changed {
                                        ui.ctx().request_repaint();
                                    }
                                } else {
                                    changed |= ui
                                        .add(
                                            TextEdit::singleline(&mut o.name)
                                                .desired_width(f32::INFINITY)
                                                .char_limit(256),
                                        )
                                        .changed();
                                    ui.colored_label(
                                        MUTED,
                                        format!(
                                            "{} vertices    {} triangles",
                                            o.mesh.positions.len(),
                                            o.mesh.triangles.len()
                                        ),
                                    );
                                    changed |= xyz(
                                        ui,
                                        "Position",
                                        &mut o.transform.position,
                                        -1e6..=1e6,
                                        0.01,
                                    );
                                    changed |= xyz(
                                        ui,
                                        "Rotation (°)",
                                        &mut o.transform.rotation,
                                        -1e7..=1e7,
                                        0.5,
                                    );
                                    changed |= xyz(
                                        ui,
                                        "Scale",
                                        &mut o.transform.scale,
                                        0.001..=10000.,
                                        0.01,
                                    );
                                    if ui.button("Reset transform").clicked() {
                                        o.transform = Transform::default();
                                        changed = true;
                                    }
                                    ui.separator();
                                    changed |=
                                        ui.checkbox(&mut o.smooth, "Smooth shading").changed();
                                }
                            }
                        }
                        if changed {
                            if self.tab == Tab::Rig {
                                self.ed.state.invalidate_mask();
                            }
                            if matches!(self.tab, Tab::Surface | Tab::Composite | Tab::Rig)
                                && let Err(e) = self.ed.state.scene.validate()
                            {
                                self.ed.state = before;
                                self.ed.status = e;
                                return;
                            }
                            let rig_grew = self.tab == Tab::Rig
                                && self.ed.state.active().and_then(|o|o.rig.as_ref()).is_some_and(|rig|
                                    before.active().and_then(|o|o.rig.as_ref()).is_none_or(|old|
                                        rig.len()>old.len() || rig.frames().len()>old.frames().len()));
                            let resized_texture = matches!(self.tab,Tab::Surface | Tab::Paint)
                                && self.ed.state.active().and_then(|o|o.texture.as_ref()).is_some_and(|t|
                                    before.active().and_then(|o|o.texture.as_ref()).is_none_or(|old|old.image_bytes()!=t.image_bytes()));
                            if (rig_grew || resized_texture)
                                && let Err(e)=crate::files::check_project_size(&self.ed.state.scene){
                                self.ed.state=before;
                                self.ed.status=e;
                                return;
                            }
                            self.ed.record_pose(
                                before,
                                ui.input(|i| {
                                    i.pointer.primary_down() || i.pointer.primary_released()
                                }),
                            );
                        }
                        if self.tab == Tab::Object
                            && self
                                .ed
                                .state
                                .active()
                                .is_some_and(|o| o.rig.is_none() && o.cloth.is_none())
                        {
                            if self
                                .ed
                                .state
                                .active()
                                .is_some_and(|o| o.lettering.is_some())
                            {
                                if ui.button("Edit 3D text…").clicked() {
                                    self.typeset(true);
                                }
                                if ui.button("Convert text to mesh")
                                    .on_hover_text("Keep the geometry and discard editable text settings. Undo to restore the text.")
                                    .clicked() {
                                    self.ed.change(|s| s.active_mut().unwrap().lettering = None);
                                }
                            } else if self.ed.state.active().is_some_and(|o|o.sweep.is_some()) {
                                if ui.button("Edit sweep…").on_hover_text("Adjust the curve and its cross section before modifiers").clicked() {
                                    self.new_sweep(true);
                                }
                                if ui.button("Convert sweep to mesh").on_hover_text("Keep geometry and modifiers. Undo restores the editable curve.").clicked(){
                                    self.ed.change(|s| s.active_mut().unwrap().sweep = None);
                                }
                            } else if ui
                                .button("Edit revolved profile…")
                                .on_hover_text("Adjust the outline of an unmodified lathed mesh")
                                .clicked()
                            {
                                self.edit_profile();
                            }
                            if ui
                                .button("Motion array…")
                                .on_hover_text(
                                    "Arrange copies on a line, grid or ring with staggered motion",
                                )
                                .clicked()
                            {
                                self.new_motion_array();
                            }
                            if ui.button("Follow path…").on_hover_text("Draw a 3D route and generate editable transform keys").clicked() {
                                self.new_flight(false);
                            }
                            if ui.button("Boolean…").on_hover_text("Use another mesh to cut, join or intersect the active object").clicked(){
                                self.new_boolean();
                            }
                            let mut stack = self.ed.state.active().unwrap().modifiers.clone();
                            ui.separator();
                            ui.strong("Modifiers");
                            if crate::modifiers::edit_stack(ui, &mut stack) {
                                let before = self.ed.state.clone();
                                let result = self
                                    .ed
                                    .state
                                    .active_mut()
                                    .unwrap()
                                    .set_modifiers(stack)
                                    .and_then(|_| self.ed.state.scene.validate())
                                    .and_then(|_| {
                                        if self.ed.state.active().is_some_and(|o|o.has_boolean())
                                            && !ui.input(|i|i.pointer.primary_down()){
                                            crate::files::check_project_size(&self.ed.state.scene)?;
                                        }
                                        Ok(())
                                    });
                                if let Err(e) = result {
                                    self.ed.state = before;
                                    self.ed.status = e;
                                } else {
                                    self.ed.state.components.clear();
                                    self.ed.state.invalidate_mask();
                                    self.ed
                                        .record(before, ui.input(|i| i.pointer.primary_down()));
                                }
                            }
                            if self.ed.state.active().unwrap().base.is_some()
                                && ui.button("Apply modifiers").clicked()
                            {
                                self.ed.change(|s| s.active_mut().unwrap().bake());
                            }
                            ui.separator();
                            ui.horizontal_wrapped(|ui| {
                                if ui.button("Subdivide").clicked() {
                                    self.ed.edit(Edit::Subdivide(false))
                                }
                                if ui.button("Smooth subdivide").clicked() {
                                    self.ed.edit(Edit::Subdivide(true))
                                }
                                if ui.button("Flip normals").clicked() {
                                    self.ed.edit(Edit::Flip)
                                }
                            });
                            ui.horizontal(|ui| {
                                ui.label("Mirror");
                                for (i, a) in ["X", "Y", "Z"].into_iter().enumerate() {
                                    if ui.button(a).clicked() {
                                        self.ed.edit(Edit::Mirror(i))
                                    }
                                }
                            });
                            ui.separator();
                            ui.horizontal_wrapped(|ui| {
                                if ui.button("Duplicate").clicked() {
                                    self.ed.duplicate()
                                }
                                if ui.button("Delete").clicked() {
                                    self.ed.remove()
                                }
                            });
                        }
                    }));
            });
    }
}
