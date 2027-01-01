use crate::{
    editor::{Edit, Editor, MeshOperation, Mode, State, Tool},
    files, gpu,
    mesh::{Brush, Mesh},
    scene::{Scene, Transform},
};
use eframe::{
    egui::{self, *},
    egui_wgpu::RenderState,
    wgpu,
};
use glam::Vec3;
use rfd::FileDialog;
use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

mod arrange;
mod boolean;
mod cuts;
mod export;
mod gizmo;
mod graph;
mod group;
mod input;
mod inspector;
mod library;
mod modeling;
mod motion_array;
mod outliner;
mod panorama;
mod paths;
mod player;
mod preview;
mod profile;
mod review;
mod simulation;
mod timeline;
mod tracing;
mod type_tool;
mod viewport;
const GOLD: Color32 = Color32::from_rgb(255, 192, 101);
const MUTED: Color32 = Color32::from_rgb(176, 189, 202);
const INK: Color32 = Color32::from_rgb(26, 30, 36);
const PANEL: Color32 = Color32::from_rgb(36, 41, 48);

#[derive(Clone, Copy, PartialEq)]
enum Tab {
    Physics,
    Object,
    Surface,
    Paint,
    Rig,
    World,
    Effects,
    Composite,
}
#[derive(Clone)]
enum Pending {
    Dynamics,
    Pendulum,
    Drape,
    New,
    Demo,
    Loggia,
    Walk,
    Lotus,
    Gallery(&'static str),
    Open(PathBuf),
    Quit,
}
struct Gesture {
    amount: String,
    original: State,
    start: Pos2,
    tool: Tool,
    axis: Option<usize>,
    keyboard: bool,
}
type Document = (Editor, Option<PathBuf>);
struct OpenJob {
    name: String,
    received: std::sync::mpsc::Receiver<Result<Document, String>>,
}
impl OpenJob {
    fn start(path: PathBuf, ctx: Context, fps: u32, clip: usize) -> Result<Self, String> {
        let name = filename(&path);
        let (tx, received) = std::sync::mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("Open project".into())
            .spawn(move || {
                let _ = tx.send(App::document(path, fps, clip));
                ctx.request_repaint();
            })
            .map_err(|e| e.to_string())?;
        Ok(Self { name, received })
    }
}
pub struct App {
    boolean: Option<boolean::Draft>,
    player: Option<player::Player>,
    motion_array: Option<motion_array::Draft>,
    profile: Option<profile::Studio>,
    typesetter: Option<type_tool::Typesetter>,
    tracing: tracing::Tracing,
    panorama: Option<panorama::Job>,
    cuts: cuts::Cuts,
    cuts_open: bool,
    baking: Option<simulation::Job>,
    library: library::Library,
    outliner: outliner::List,
    review: Option<review::Review>,
    import_clip: usize,
    import_fps: u32,
    loading: Option<OpenJob>,
    paint: crate::paint::Painter,
    paint_target: Option<usize>,
    controls: input::Controls,
    ed: Editor,
    path: Option<PathBuf>,
    tab: Tab,
    gpu: RenderState,
    renderer: gpu::Renderer,
    texture: Option<(wgpu::Texture, TextureId)>,
    playing: bool,
    clock: Instant,
    pending: Option<Pending>,
    allow_close: bool,
    add_menu: bool,
    separate_menu: bool,
    inspector: bool,
    resolution: [u32; 2],
    sequence: Option<export::Job>,
    ctx: Context,
    last_draw: Option<viewport::Draw>,
    camera_preview: bool,
    camera_track: bool,
    drag_key: Option<timeline::KeyDrag>,
    graph: graph::Graph,
    marker_ui: timeline::MarkerUi,
    timing_ui: timeline::TimingUi,
    show_graph: bool,
    paths: paths::Paths,
    bevel: modeling::Bevel,
    inset: f32,
    aspect: f32,
    help: bool,
    last_title: String,
}
impl App {
    fn document(file: PathBuf, fps: u32, clip: usize) -> Result<Document, String> {
        if files::extension(&file) == "glb" {
            let (scene, total) = crate::gltf_io::import_clip(&file, fps, clip)?;
            let mut ed = Editor::imported(scene);
            if total > 0 {
                ed.status = format!("Clip {clip} of {total} · {}", ed.status);
            }
            Ok((ed, None))
        } else {
            let scene = files::load(&file)?;
            if let Some(e) = &scene.environment {
                e.prepare();
            }
            Ok((Editor::new(scene), Some(file)))
        }
    }
    pub fn new(
        cc: &eframe::CreationContext<'_>,
        path: Option<PathBuf>,
    ) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let ctx = &cc.egui_ctx;
        ctx.set_theme(Theme::Dark);
        ctx.global_style_mut(|s| {
            s.spacing.item_spacing = vec2(7., 6.);
            s.spacing.button_padding = vec2(8., 5.);
            s.spacing.interact_size.y = 25.;
            s.spacing.slider_width = 120.;
            s.visuals.panel_fill = PANEL;
            s.visuals.window_fill = PANEL;
            s.visuals.extreme_bg_color = INK;
            s.visuals.override_text_color = Some(Color32::from_rgb(225, 231, 237));
            s.visuals.selection.bg_fill = Color32::from_rgb(54, 87, 111);
            s.visuals.selection.stroke = Stroke::new(1., GOLD);
            s.visuals.widgets.inactive.weak_bg_fill = Color32::from_rgb(51, 59, 69);
            s.visuals.widgets.hovered.weak_bg_fill = Color32::from_rgb(69, 81, 93);
            s.visuals.widgets.hovered.bg_stroke = Stroke::new(1., MUTED);
            s.visuals.widgets.noninteractive.bg_stroke =
                Stroke::new(1., Color32::from_rgb(57, 66, 77));
        });
        let gpu = cc
            .wgpu_render_state
            .clone()
            .ok_or("A native graphics device is required")?;
        let renderer = gpu::Renderer::new(&gpu.device);
        let mut player = None;
        let (cuts, cuts_open, path) = match path {
            Some(p) if files::extension(&p) == "mov" => {
                player = Some(player::Player::open(ctx.clone(), p)?);
                (Default::default(), false, None)
            }
            Some(p) if files::extension(&p) == "noeticcut" => {
                (cuts::Cuts::opening(ctx.clone(), p)?, true, None)
            }
            other => (Default::default(), false, other),
        };
        let loading = path
            .map(|p| OpenJob::start(p, ctx.clone(), 30, 1))
            .transpose()?;
        Ok(Self {
            player,
            tracing: Default::default(),
            panorama: None,
            cuts,
            cuts_open,
            library: Default::default(),
            outliner: Default::default(),
            baking: None,
            review: None,
            import_clip: 1,
            import_fps: 30,
            loading,
            paint: Default::default(),
            paint_target: None,
            ed: Editor::new(Scene::default()),
            controls: Default::default(),
            path: None,
            tab: Tab::Object,
            gpu,
            renderer,
            texture: None,
            playing: false,
            clock: Instant::now(),
            pending: None,
            allow_close: false,
            add_menu: false,
            separate_menu: false,
            profile: None,
            motion_array: None,
            boolean: None,
            typesetter: None,
            inspector: true,
            resolution: [1600, 1000],
            sequence: None,
            ctx: ctx.clone(),
            last_draw: None,
            camera_preview: false,
            camera_track: false,
            drag_key: None,
            graph: Default::default(),
            marker_ui: Default::default(),
            timing_ui: Default::default(),
            show_graph: false,
            paths: Default::default(),
            bevel: Default::default(),
            inset: 0.3,
            aspect: 1.6,
            help: false,
            last_title: String::new(),
        })
    }
    fn save(&mut self, as_new: bool) -> bool {
        let dest = if !as_new && self.path.is_some() {
            self.path.clone()
        } else {
            FileDialog::new()
                .add_filter("NoeticEngine project", &["noetic"])
                .set_file_name("Scene.noetic")
                .save_file()
        };
        let Some(path) = dest else { return false };
        let (path, replace) = match files::destination(path, &["noetic", "json"]) {
            Ok(dest) => dest,
            Err(message) => {
                self.ed.status = message;
                return false;
            }
        };
        match files::save(&self.ed.state.scene, &path, replace) {
            Ok(()) => {
                self.ed.mark_saved();
                self.ed.status = format!("Saved {}", filename(&path));
                self.path = Some(path);
                true
            }
            Err(e) => {
                self.ed.status = e;
                false
            }
        }
    }
    fn request(&mut self, p: Pending) {
        self.playing = false;
        if self.ed.dirty() {
            self.pending = Some(p)
        } else {
            self.execute(p)
        }
    }
    fn execute(&mut self, p: Pending) {
        let (editor, path) = match p {
            Pending::Quit => {
                self.allow_close = true;
                return;
            }
            Pending::Demo => (Editor::new(Scene::default()), None),
            Pending::Dynamics => (Editor::new(crate::dynamics::demo()), None),
            Pending::Pendulum => (Editor::new(crate::dynamics::pendulum()), None),
            Pending::Loggia => (Editor::new(crate::loggia::loggia()), None),
            Pending::Drape => match crate::gallery::drape() {
                Ok(scene) => {
                    let mut ed = Editor::new(scene);
                    ed.status = "Choose Bake cloth in Physics, then press Space".into();
                    (ed, None)
                }
                Err(e) => {
                    self.ed.status = e;
                    return;
                }
            },
            Pending::Walk => (Editor::new(crate::motion::walk()), None),
            Pending::Lotus => (Editor::new(crate::rig::lotus()), None),
            Pending::Gallery(id) => match crate::gallery::build(id) {
                Ok(scene) => (Editor::new(scene), None),
                Err(e) => {
                    self.ed.status = e;
                    return;
                }
            },
            Pending::New => (Editor::new(Scene::empty()), None),
            Pending::Open(file) => {
                match OpenJob::start(file, self.ctx.clone(), self.import_fps, self.import_clip) {
                    Ok(job) => self.loading = Some(job),
                    Err(e) => self.ed.status = e,
                }
                self.ctx.request_repaint();
                return;
            }
        };
        self.replace_document((editor, path));
    }
    fn replace_document(&mut self, (editor, path): Document) {
        self.motion_array = None;
        self.boolean = None;
        self.tracing.document_changed();
        self.panorama = None;
        self.outliner = Default::default();
        self.bevel = Default::default();
        self.baking = None;
        self.review = None;
        self.controls.gesture = None;
        self.controls.marquee = None;
        self.ed = editor;
        self.paint = Default::default();
        self.paint_target = None;
        self.drag_key = None;
        self.graph = Default::default();
        self.marker_ui = Default::default();
        self.timing_ui = Default::default();
        self.show_graph = false;
        self.paths = Default::default();
        self.camera_track = false;
        self.camera_preview = false;
        self.last_draw = None;
        self.path = path;
        self.tab = if self.ed.state.active().is_some_and(|o| o.rig.is_some()) {
            Tab::Rig
        } else if self
            .ed
            .state
            .scene
            .objects
            .iter()
            .any(|o| o.body.is_dynamic() || o.cloth.is_some())
        {
            Tab::Physics
        } else {
            Tab::Object
        };
    }
    fn open(&mut self) {
        if let Some(path) = FileDialog::new()
            .add_filter(
                "NoeticEngine project or GLB scene",
                &["noetic", "json", "glb"],
            )
            .pick_file()
        {
            self.request(Pending::Open(path))
        }
    }
    fn import(&mut self, path: &Path) {
        match files::import(path) {
            Ok(objects) => {
                let count = objects.len();
                let unit = if count == 1 { "object" } else { "objects" };
                self.ed.status = format!("Imported {count} {unit}");
                self.ed.append(objects);
                self.frame_selected();
            }
            Err(e) => self.ed.status = e,
        }
    }
    fn export(&mut self, format: &str) {
        if let Some(path) = FileDialog::new()
            .add_filter("Mesh", &[format])
            .set_file_name(format!("Scene.{format}"))
            .save_file()
        {
            self.ed.status = files::destination(path, &[format])
                .and_then(|(path, replace)| {
                    files::export(&self.ed.state.scene, &path, replace)?;
                    Ok(format!("Exported {}", filename(&path)))
                })
                .unwrap_or_else(|e| e);
        }
    }
    fn still(&mut self) {
        self.playing = false;
        if let Some(path) = FileDialog::new()
            .add_filter("PNG", &["png"])
            .set_file_name("Render.png")
            .save_file()
        {
            self.start_export(path, export::Format::Still);
        }
    }
    fn sequence(&mut self, format: export::Format) {
        self.playing = false;
        if let Some(folder) = FileDialog::new()
            .set_title("Choose an output folder for the frame sequence")
            .pick_folder()
        {
            self.start_export(folder, format);
        }
    }
    fn view_movie(&mut self, path: PathBuf) {
        self.playing = false;
        match player::Player::open(self.ctx.clone(), path) {
            Ok(player) => self.player = Some(player),
            Err(e) => self.ed.status = e,
        }
    }
    fn file_menu(&mut self, ui: &mut Ui) {
        if action(ui, "New project     Ctrl/Cmd N") {
            self.request(Pending::New)
        }
        if action(ui, "Open…    Ctrl/Cmd O") {
            self.open()
        }
        if action(ui, "View rendered movie…")
            && let Some(path) = FileDialog::new()
                .add_filter("NoeticEngine lossless movie", &["mov"])
                .pick_file()
        {
            self.view_movie(path);
        }
        if action(ui, "Open studio sample") {
            self.request(Pending::Demo)
        }
        if action(ui, "Open loggia still life") {
            self.request(Pending::Loggia)
        }
        if action(ui, "Open walking study") {
            self.request(Pending::Walk)
        }
        if action(ui, "Open lotus lamp") {
            self.request(Pending::Lotus)
        }
        if action(ui, "Open physics study") {
            self.request(Pending::Dynamics)
        }
        if action(ui, "Open pendulum study") {
            self.request(Pending::Pendulum)
        }
        if action(ui, "Open cloth study") {
            self.request(Pending::Drape)
        }
        if action(ui, "Scene gallery…") {
            self.browse();
        }
        ui.separator();
        if action(ui, "Save    Ctrl/Cmd S") {
            self.save(false);
        }
        if action(ui, "Save as…") {
            self.save(true);
        }
        ui.separator();
        ui.horizontal(|ui| {
            ui.label("GLB sampling");
            ui.add(
                DragValue::new(&mut self.import_clip)
                    .range(1..=100000)
                    .prefix("Clip "),
            );
            ui.add(
                DragValue::new(&mut self.import_fps)
                    .range(1..=240)
                    .suffix(" fps"),
            );
        });
        if action(ui, "Open animated GLB…")
            && let Some(path) = FileDialog::new()
                .add_filter("Animation and perspective camera", &["glb"])
                .pick_file()
        {
            self.request(Pending::Open(path))
        }
        if action(ui, "Append static OBJ or GLB…")
            && let Some(path) = FileDialog::new()
                .add_filter("Mesh", &["obj", "glb"])
                .pick_file()
        {
            self.import(&path)
        }
        if action(ui, "Export GLB…") {
            self.export("glb")
        }
        if action(ui, "Export OBJ…") {
            self.export("obj")
        }
    }
    fn add(&mut self, ui: &mut Ui) {
        if self.ed.mode == Mode::Object
            && self.ed.state.selected.is_some()
            && action(ui, "Boolean…")
        {
            self.new_boolean();
            return;
        }
        if self.ed.state.selected.is_some() && action(ui, "Motion array…") {
            self.new_motion_array();
            return;
        }
        if action(ui, "3D text…") {
            self.typeset(false);
            return;
        }
        if action(ui, "Revolve profile…") {
            self.new_profile();
            return;
        }
        for (name, mesh, smooth) in [
            ("Cube", Mesh::cube as fn() -> Mesh, false),
            ("Beveled cube", Mesh::rounded_cube, true),
            ("UV sphere", Mesh::sphere, true),
            ("Icosphere", Mesh::icosphere, true),
            ("Torus", Mesh::torus, true),
            ("Cylinder", Mesh::cylinder, false),
            ("Cone", Mesh::cone, false),
            ("Plane", Mesh::plane, false),
            ("Fabric grid", crate::cloth::sheet, true),
        ] {
            if action(ui, name) {
                self.ed.add(name, mesh(), smooth);
                self.add_menu = false;
                self.tab = if name == "Fabric grid" {
                    Tab::Physics
                } else {
                    Tab::Object
                };
            }
        }
    }
    fn header(&mut self, ui: &mut Ui) {
        egui::Panel::top("main")
            .frame(
                Frame::new()
                    .inner_margin(Margin::symmetric(10, 6))
                    .fill(INK),
            )
            .show(ui, |ui| {
                if self.controls.gesture.is_some() {
                    ui.disable();
                }
                ui.horizontal_wrapped(|ui| {
                    ui.label(RichText::new("NoeticEngine").strong().size(16.));
                    ui.separator();
                    ui.menu_button("File", |ui| self.file_menu(ui));
                    ui.menu_button("Edit", |ui| {
                        if action(ui, "Undo    Ctrl/Cmd Z") {
                            self.ed.undo()
                        }
                        if action(ui, "Redo    Ctrl/Cmd Shift Z") {
                            self.ed.redo()
                        }
                        ui.separator();
                        if action(ui, "Duplicate    Shift D") {
                            self.ed.duplicate()
                        }
                        if self.ed.mode==Mode::Object{
                            if action(ui, "Select visible    A"){self.ed.state.choose_all();}
                            if action(ui, "Deselect    Alt A"){self.ed.state.select(None);}
                            if action(ui, "Box select    B"){self.controls.begin_box(&mut self.ed);}
                            ui.separator();
                            if action(ui, "Join meshes    Ctrl/Cmd J") {
                                self.assemble_mesh(MeshOperation::Join);
                            }
                            if ui.button("Join using active surface")
                                .on_hover_text("Combine meshes using the active material, smoothing and shadow settings. Replaces the other surface settings. Keeps vertex paint and matching image maps.")
                                .clicked() {
                                ui.close();
                                self.assemble_mesh(MeshOperation::JoinActiveSurface);
                            }
                        }
                        if matches!(self.ed.mode, Mode::Object | Mode::Edit) && action(ui, "Separate…    P") {
                            self.playing = false;
                            self.separate_menu = true;
                        }
                        if self.ed.mode==Mode::Edit {
                            if action(ui,"Delete selected components    X"){self.ed.component_edit(crate::topology::Action::Delete);}
                        }else if action(ui, "Delete    X") {
                            self.ed.remove()
                        }
                    });
                    ui.menu_button("Add", |ui| self.add(ui));
                    ui.menu_button("View", |ui| {
                        if action(ui, "Frame selected    F") {
                            self.frame_selected()
                        }
                        if action(ui, "Front    1") {
                            self.axis_view(1)
                        }
                        if action(ui, "Right    3") {
                            self.axis_view(3)
                        }
                        if action(ui, "Top    7") {
                            self.axis_view(7)
                        }
                        ui.checkbox(&mut self.inspector, "Inspector    N");
                        ui.menu_button("Motion guides", |ui| self.paths.menu(ui));
                    });
                    ui.menu_button("Render", |ui| {
                        let mut transparent = self.ed.state.scene.transparent_background;
                        if ui.checkbox(&mut transparent, "Transparent background")
                            .on_hover_text("Export a cutout with alpha. The world still lights the scene. Hide floor meshes separately.")
                            .changed(){
                            self.ed.change(|s|s.scene.transparent_background=transparent);
                        }
                        let mut samples = self.ed.state.scene.export_samples;
                        let mut shutter = self.ed.state.scene.shutter;
                        let mut loop_exposure=self.ed.state.scene.loop_exposure;
                        ui.horizontal(|ui| {
                            ui.label("Samples");
                            for n in [1, 4, 8, 16] {
                                ui.selectable_value(&mut samples, n, n.to_string());
                            }
                        });
                        ui.add_enabled(
                            samples > 1,
                            Slider::new(&mut shutter, 0..=360).text("Shutter °"),
                        );
                        ui.add_enabled(samples>1 && shutter>0, Checkbox::new(&mut loop_exposure,"Loop motion blur"))
                          .on_hover_text("Wrap shutter samples across the first and last frames of a seamless loop.");
                        if samples != self.ed.state.scene.export_samples
                            || loop_exposure != self.ed.state.scene.loop_exposure
                            || shutter != self.ed.state.scene.shutter
                        {
                            let before = self.ed.state.clone();
                            self.ed.state.scene.export_samples = samples;
                            self.ed.state.scene.shutter = shutter;
                            self.ed.state.scene.loop_exposure = loop_exposure;
                            self.ed
                                .record(before, ui.input(|i| i.pointer.primary_down()));
                        }
                        ui.separator();
                        if action(ui, "Check motion…") {
                            self.check_motion(false);
                        }
                        if action(ui, "Check loop…") {
                            self.check_motion(true);
                        }
                        ui.separator();
                        if action(ui, "Save image…    F12") {
                            self.still()
                        }
                        if action(ui,"Path trace…"){self.open_trace();}
                        if action(ui, "Save linear OpenEXR…") {
                            self.playing=false;
                            if let Some(path)=FileDialog::new().add_filter("Linear OpenEXR half float",&["exr"]).set_file_name("Render.exr").save_file(){
                                self.start_export(path,export::Format::Linear);
                            }
                        }
                        for format in export::Animation::ALL {
                            if ui.button(format.menu_label()).on_hover_text(format.help()).clicked()
                            {
                                ui.close();
                                self.playing = false;
                                if let Some(path) = format.dialog("Animation") {
                                    self.start_export(path, export::Format::Animated(format));
                                }
                            }
                        }
                        if action(ui, "Render PNG sequence…") {
                            self.sequence(export::Format::Sequence)
                        }
                        if action(ui, "Render OpenEXR sequence…") {
                            self.sequence(export::Format::LinearSequence)
                        }
                        ui.separator();
                        for [w, h] in [
                            [640, 400],
                            [1280, 720],
                            [1600, 1000],
                            [1920, 1080],
                            [1080, 1920],
                            [2048, 2048],
                            [3840, 2160],
                        ] {
                            ui.selectable_value(&mut self.resolution, [w, h], format!("{w} × {h}"));
                        }
                    });
                    if ui.button("Help").clicked() {
                        self.help = true;
                    }
                    if ui.button("Gallery").on_hover_text("Browse editable scenes").clicked(){self.browse();}
                    if ui.button("Sequencer").on_hover_text("Assemble shots from native projects").clicked(){
                        self.cuts_open=true;
                        self.playing=false;
                        ui.ctx().request_repaint();
                    }
                    ui.separator();
                    for mode in [Mode::Object, Mode::Edit, Mode::Sculpt, Mode::Paint] {
                        if ui
                            .selectable_value(&mut self.ed.mode, mode, format!("{mode:?}"))
                            .clicked()
                        {
                            self.controls.marquee=None;
                            if mode!=Mode::Object && !self.ed.state.others.is_empty(){
                                self.ed.state.select(self.ed.state.selected);
                            }
                            if mode == Mode::Paint {
                                self.tab = Tab::Paint;
                                self.inspector = true;
                                self.camera_preview = false;
                                self.playing = false;
                            } else {
                                self.tab = Tab::Object;
                            }
                        }
                    }
                });
            });
        egui::Panel::top("tools")
            .frame(
                Frame::new()
                    .inner_margin(Margin::symmetric(10, 5))
                    .fill(PANEL),
            )
            .show(ui, |ui| {
                if self.controls.gesture.is_some() {
                    ui.disable();
                }
                ui.horizontal_wrapped(|ui| {
                    match self.ed.mode {
                        Mode::Paint => {
                            if ui.button("Paint and UV tools").clicked() {
                                self.tab = Tab::Paint;
                                self.inspector = true;
                            }
                            ui.label("Drag on the selected mesh or its canvas");
                        }
                        Mode::Object => {
                            for (tool, name) in [
                                (Tool::Select, "Select"),
                                (Tool::Move, "Move  G"),
                                (Tool::Rotate, "Rotate  R"),
                                (Tool::Scale, "Scale  S"),
                            ] {
                                ui.selectable_value(&mut self.ed.tool, tool, name);
                            }
                            ui.checkbox(&mut self.controls.snap, "Snap");
                            arrange::controls(ui,&mut self.ed);
                            if ui.selectable_label(self.controls.marquee.is_some(),"Box  B")
                                .on_hover_text("Drag over object origins. Shift adds, Ctrl subtracts. Esc cancels.")
                                .clicked(){
                                self.controls.begin_box(&mut self.ed);
                            }
                        }
                        Mode::Edit => self.modeling(ui),
                        Mode::Sculpt => {
                            for brush in [
                                Brush::Draw,
                                Brush::Inflate,
                                Brush::Smooth,
                                Brush::Flatten,
                                Brush::Grab,
                                Brush::Pinch,
                                Brush::Mask,
                            ] {
                                ui.selectable_value(
                                    &mut self.ed.brush,
                                    brush,
                                    format!("{brush:?}"),
                                );
                            }
                            ui.add(
                                DragValue::new(&mut self.ed.radius)
                                    .prefix("Radius ")
                                    .speed(0.005)
                                    .range(0.01..=5.),
                            );
                            let minimum = if self.ed.brush == Brush::Mask {
                                1. / 255.
                            } else {
                                0.001
                            };
                            ui.add(
                                DragValue::new(if self.ed.brush == Brush::Mask {
                                    &mut self.ed.mask_strength
                                } else {
                                    &mut self.ed.strength
                                })
                                .prefix("Strength ")
                                .speed(0.001)
                                .range(minimum..=1.),
                            );
                            ui.label("Symmetry");
                            for (axis, label) in self.ed.symmetry.iter_mut().zip(["X", "Y", "Z"]) {
                                ui.toggle_value(axis, label)
                                    .on_hover_text("Mirror strokes across the local origin");
                            }
                            let count = self.ed.state.mask_count();
                            ui.menu_button(format!("Protected  ·  {count}"), |ui| {
                                if action(ui, "Invert mask") {
                                    self.ed.invert_mask();
                                }
                                if action(ui, "Clear mask") {
                                    self.ed.clear_mask();
                                }
                                ui.label(
                                    "Mask protects vertices during this session. Ctrl erases.",
                                );
                            });
                        }
                    }
                    ui.separator();
                    let mut grid = self.ed.state.scene.grid;
                    if ui.checkbox(&mut grid, "Grid").changed() {
                        self.ed.change(|s| s.scene.grid = grid);
                    }
                    ui.checkbox(&mut self.controls.wire, "Wire");
                    ui.toggle_value(&mut self.camera_preview, "Camera")
                        .on_hover_text("Preview output framing (0)");
                    if self.ed.inspection.is_some() {
                        if ui.button("Set camera to view").clicked() {
                            self.ed.set_camera();
                        }
                        if ui.button("Reset view").clicked() {
                            self.ed.inspection = None;
                        }
                    }
                    ui.toggle_value(&mut self.inspector, "Inspector");
                    if ui
                        .button("Frame")
                        .on_hover_text("Frame selected (F)")
                        .clicked()
                    {
                        self.frame_selected();
                    }
                });
            });
    }
    fn frame_selected(&mut self) {
        if let Some(o) = self.ed.state.active() {
            let mut bounds = o.bounds();
            if self.ed.mode == Mode::Object {
                for &i in self.ed.state.others.iter() {
                    let (lo, hi) = self.ed.state.scene.objects[i].bounds();
                    bounds.0 = bounds.0.min(lo);
                    bounds.1 = bounds.1.max(hi);
                }
            }
            let mut view = self.ed.view();
            view.frame(bounds, self.aspect);
            self.ed.inspection = Some(view);
            self.camera_preview = false;
        }
    }
    fn axis_view(&mut self, axis: u8) {
        let mut cam = self.ed.view();
        cam.yaw = if axis == 3 {
            std::f32::consts::FRAC_PI_2
        } else {
            0.
        };
        cam.pitch = if axis == 7 { 1.5706 } else { 0. };
        self.ed.inspection = Some(cam);
        self.camera_preview = false;
    }
    fn toggle_play(&mut self) {
        self.playing = !self.playing;
        self.clock = Instant::now();
    }
}
fn filename(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}
fn action(ui: &mut Ui, name: &str) -> bool {
    if ui.button(name).clicked() {
        ui.close();
        true
    } else {
        false
    }
}

impl App {
    fn dialogs(&mut self, ctx: &Context) {
        if self.pending.is_none() {
            self.gallery_dialog(ctx);
        }
        if self.pending.is_some() {
            let modal = Modal::new(Id::unique("save changes")).show(ctx, |ui| {
                ui.heading("Save project changes?");
                ui.label("Unsaved edits will be lost if you discard them.");
                ui.horizontal(|ui| {
                    if ui.button("Save").clicked() && self.save(false) {
                        let p = self.pending.take().unwrap();
                        self.execute(p);
                    }
                    if ui.button("Discard").clicked() {
                        let p = self.pending.take().unwrap();
                        self.execute(p);
                    }
                    if ui.button("Cancel").clicked() {
                        self.pending = None;
                    }
                });
            });
            if modal.should_close() {
                self.pending = None;
            }
        }
        if self.separate_menu && self.pending.is_none() {
            self.separation_dialog(ctx);
        }
        if self.add_menu {
            let m = Modal::new(Id::unique("add mesh")).show(ctx, |ui| {
                ui.strong("Add mesh");
                self.add(ui);
            });
            if m.should_close() {
                self.add_menu = false
            }
        }
        if self.help {
            let m = Modal::new(Id::unique("help")).show(ctx, |ui| {
                ui.heading("Workspace controls");
                egui::Grid::new("keys").spacing([24., 7.]).show(ui, |ui| {
                    for (a, b) in [
                        ("Orbit / pan", "Middle or right drag / hold Shift"),
                        ("Zoom / frame selected", "Scroll / F"),
                        ("Front / right / top", "1 / 3 / 7"),
                        ("Add / duplicate / delete", "Shift A / Shift D / X"),
                        (
                            "Move / rotate / scale",
                            "G / R / S, then X, Y or Z to constrain",
                        ),
                        ("Confirm / cancel", "Click or Enter / Esc or right-click"),
                        ("Snap / fine adjustment", "Hold Ctrl / Shift"),
                        ("Edit / vertex, edge, face", "Tab / 1, 2, 3"),
                        ("Exact transform", "G X 1.5, R Y 90 or S 2, then Enter"),
                        (
                            "Toggle / linked / all / none",
                            "Shift-click / L / A / Alt A",
                        ),
                        ("Extrude / delete faces", "E / X"),
                        ("Join meshes / separate", "Ctrl or Cmd J / P"),
                        ("Bevel selected edges", "Ctrl or Cmd B"),
                        ("Wireframe / inspector", "Z / N"),
                        ("Sculpt radius / smooth", "[ and ] / hold Shift"),
                        ("Play / step", "Space / left and right arrows"),
                        ("Insert / remove key", "I / Alt I"),
                        ("Add or remove an object", "Shift-click"),
                        ("Select visible / deselect", "A / Alt A"),
                        ("Box select origins", "B · Shift adds · Ctrl subtracts"),
                        ("Save image", "F12"),
                        ("Undo / redo", "Ctrl or Cmd Z / add Shift"),
                    ] {
                        ui.colored_label(MUTED, a);
                        ui.label(b);
                        ui.end_row();
                    }
                });
                ui.separator();
                ui.label("Y is up. Rotation is in degrees. New meshes appear at the orbit center.");
                if ui.button("Close").clicked() {
                    self.help = false
                }
            });
            if m.should_close() {
                self.help = false
            }
        }
    }
}
impl eframe::App for App {
    fn ui(&mut self, ui: &mut Ui, _: &mut eframe::Frame) {
        let ctx = ui.ctx().clone();
        self.tracing.poll(&ctx);
        let requested = ctx.input(|i| i.viewport().close_requested());
        let busy = self.panorama.is_some()
            || self.baking.is_some()
            || self.loading.is_some()
            || self.cuts.reading();
        if requested && busy {
            ctx.send_viewport_cmd(ViewportCommand::CancelClose);
            self.ed.status = "Wait for the active operation or cancel it before closing".into();
        }
        let closing = requested && !busy;
        if self.poll_bake(ui) || self.poll_panorama(ui) {
            return;
        }
        if let Some(job) = self.loading.take() {
            use std::sync::mpsc::TryRecvError;
            match job.received.try_recv() {
                Ok(Ok(document)) => self.replace_document(document),
                Ok(Err(message)) => self.ed.status = message,
                Err(TryRecvError::Disconnected) => {
                    self.ed.status = "Unable to read the project".into()
                }
                Err(TryRecvError::Empty) => {
                    CentralPanel::default().show(ui, |ui| {
                        ui.centered_and_justified(|ui| ui.heading("NoeticEngine"));
                    });
                    let modal = Modal::new(Id::unique("loading")).show(&ctx, |ui| {
                        ui.spinner();
                        ui.label(format!("Opening {}", job.name));
                        ui.button("Cancel").clicked()
                    });
                    if !modal.inner && !modal.should_close() {
                        self.loading = Some(job);
                    } else {
                        self.ed.status = "Opening cancelled".into();
                        ctx.request_repaint();
                    }
                    self.progress();
                    return;
                }
            }
        }
        if closing && let Some(g) = self.controls.gesture.take() {
            self.ed.state = g.original;
            self.last_draw = None;
        }
        if closing && (self.sequence.is_some() || self.tracing.busy()) {
            ctx.send_viewport_cmd(ViewportCommand::CancelClose);
            self.ed.status = "Wait for the render or cancel it before closing".into();
        } else if closing && !self.allow_close && self.cuts.dirty() {
            ctx.send_viewport_cmd(ViewportCommand::CancelClose);
            self.cuts_open = true;
            self.playing = false;
            self.cuts.request_close();
        } else if closing && !self.allow_close && self.ed.dirty() {
            ctx.send_viewport_cmd(ViewportCommand::CancelClose);
            self.cuts.leave();
            self.cuts_open = false;
            self.request(Pending::Quit);
        }
        if closing {
            self.player = None;
        }
        if self.player.is_some() {
            self.progress();
            if self.player.as_mut().unwrap().ui(ui) {
                self.player = None;
                ctx.request_repaint();
            }
            return;
        }
        if self.cuts_open {
            self.progress();
            self.cuts_ui(ui);
            if !self.cuts_open {
                ctx.request_repaint();
            }
            return;
        }
        if ctx.input(|i| {
            i.pointer.primary_pressed() || (!i.pointer.any_down() && !i.pointer.primary_released())
        }) {
            self.ed.finish();
        }
        if self.pending.is_none()
            && !self.library.open
            && !self.separate_menu
            && self.profile.is_none()
            && self.motion_array.is_none()
            && self.boolean.is_none()
            && self.typesetter.is_none()
            && self.controls.gesture.is_none()
            && let Some(path) =
                ctx.input(|i| i.raw.dropped_files.first().map(|f| f.path().to_path_buf()))
        {
            match files::extension(&path).as_str() {
                "mov" => self.view_movie(path),
                "obj" => self.import(&path),
                "noetic" | "json" | "glb" => self.request(Pending::Open(path)),
                _ => self.ed.status = "Drop a project, MOV, GLB or OBJ file".into(),
            }
        }
        if self.playing {
            let scene = &mut self.ed.state.scene;
            let frame_time = Duration::from_secs_f64(1. / scene.fps as f64);
            let count = (self.clock.elapsed().as_secs_f64() * scene.fps as f64) as u32;
            if count > 0 {
                if let Err(e) = scene.seek(((scene.frame - 1 + count) % scene.end) + 1) {
                    self.ed.status = e;
                    self.playing = false;
                }
                self.clock += frame_time * count;
            }
            ctx.request_repaint_after(frame_time.saturating_sub(self.clock.elapsed()));
        }
        let title = format!(
            "{}{} — NoeticEngine",
            if self.ed.dirty() { "* " } else { "" },
            self.path
                .as_deref()
                .map(filename)
                .unwrap_or_else(|| "Untitled".into())
        );
        if self.last_title != title {
            ctx.send_viewport_cmd(ViewportCommand::Title(title.clone()));
            self.last_title = title;
        }
        self.header(ui);
        self.timeline(ui);
        if self.inspector {
            self.properties(ui);
        }
        if self.panorama.is_some() {
            self.playing = false;
            ctx.request_repaint();
            return;
        }
        CentralPanel::default()
            .frame(Frame::NONE)
            .show(ui, |ui| self.viewport(ui));
        // Include the final pointer position in the same undo step as the drag.
        if ctx.input(|i| i.pointer.primary_released()) {
            self.paint_target = None;
            self.ed.finish();
            self.paint.end_stroke();
        }
        self.dialogs(&ctx);
        if self.boolean.is_some() && self.pending.is_none() {
            self.boolean_ui(&ctx);
            self.progress();
            return;
        }
        if self.motion_array.is_some() && self.pending.is_none() {
            self.array_dialog(&ctx);
            self.progress();
            return;
        }
        if self.typesetter.is_some() && self.pending.is_none() {
            self.text_dialog(&ctx);
            self.progress();
            return;
        }
        if self.profile.is_some() && self.pending.is_none() {
            self.profile_dialog(&ctx);
            self.progress();
            return;
        }
        self.motion_report(&ctx);
        self.trace_ui(&ctx);
        self.progress();
        if self.allow_close {
            ctx.send_viewport_cmd(ViewportCommand::Close);
        }
    }
}

#[cfg(test)]
mod document_tests {
    use super::*;
    #[test]
    fn opening_an_import_never_targets_the_input_for_save() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Scene.glb");
        files::export(&Scene::default(), &path, false).unwrap();
        let job = OpenJob::start(path, Context::default(), 24, 1).unwrap();
        let (mut editor, destination) = job
            .received
            .recv_timeout(Duration::from_secs(10))
            .unwrap()
            .unwrap();
        assert!(destination.is_none());
        assert!(editor.dirty());
        editor.mark_saved();
        assert!(!editor.dirty());
        let missing =
            OpenJob::start(dir.path().join("missing.noetic"), Context::default(), 24, 1).unwrap();
        assert!(
            missing
                .received
                .recv_timeout(Duration::from_secs(10))
                .unwrap()
                .is_err()
        );
    }
}
