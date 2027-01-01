use super::*;
use egui::PointerButton::{Primary, Secondary};
mod marquee;
use marquee::Marquee;

fn pressed(e: &Event) -> Option<(Key, Modifiers)> {
    match e {
        Event::Key {
            key,
            pressed: true,
            modifiers,
            repeat,
            ..
        } if !repeat
            || matches!(
                key,
                Key::ArrowLeft | Key::ArrowRight | Key::OpenBracket | Key::CloseBracket
            ) =>
        {
            Some((*key, *modifiers))
        }
        _ => None,
    }
}

fn edit(ed: &mut Editor, wire: &mut bool, key: Key, m: Modifiers, distance: f32) -> bool {
    match (m.command, key) {
        (true, Key::Z) if m.shift => ed.redo(),
        (true, Key::Z) => ed.undo(),
        (false, Key::Z) => *wire = !*wire,
        (false, Key::E) if ed.mode == Mode::Edit => {
            ed.component_edit(crate::topology::Action::Extrude(distance))
        }
        (false, Key::X | Key::Delete) if ed.mode == Mode::Edit => {
            ed.component_edit(crate::topology::Action::Delete)
        }
        (false, Key::Num1 | Key::Num2 | Key::Num3) if ed.mode == Mode::Edit => {
            use crate::topology::Mode::*;
            ed.state.components.set_mode(match key {
                Key::Num1 => Vertex,
                Key::Num2 => Edge,
                _ => Face,
            });
        }
        (false, Key::A) if ed.mode == Mode::Edit && !m.shift => {
            if m.alt {
                ed.state.components.clear();
            } else if let Some(i) = ed.state.selected {
                ed.state.components.all(&ed.state.scene.objects[i].mesh);
            }
        }
        (false, Key::L) if ed.mode == Mode::Edit => {
            if let Some(i) = ed.state.selected {
                ed.state.components.linked(&ed.state.scene.objects[i].mesh);
            }
        }
        (false, Key::X | Key::Delete) => ed.remove(),
        (false, Key::D) if m.shift => ed.duplicate(),
        _ => return false,
    }
    true
}

pub(super) struct Controls {
    pub(super) marquee: Option<Marquee>,
    pub(super) sculpt_cursor: super::viewport::SculptCursor,
    pub(super) sculpt_drag: Option<super::stroke::Drag>,
    pub(super) picker: crate::picking::Picker,
    pub(super) gesture: Option<Gesture>,
    pub(super) wire: bool,
    pub(super) snap: bool,
    pub(super) distance: f32,
    cursor: Option<Pos2>,
    rejected_transform: bool,
}
impl Default for Controls {
    fn default() -> Self {
        Self {
            marquee: None,
            sculpt_drag: None,
            sculpt_cursor: Default::default(),
            picker: Default::default(),
            gesture: None,
            wire: false,
            snap: false,
            distance: 0.2,
            cursor: None,
            rejected_transform: false,
        }
    }
}
impl Controls {
    // Process clicks and commands in event order, even when an entire operation
    // arrives in a single repaint. Defer expensive previews to the end of the batch.
    fn event(
        &mut self,
        ed: &mut Editor,
        r: Rect,
        event: &Event,
        inside: bool,
    ) -> Option<(Key, Modifiers)> {
        if matches!(event, Event::PointerButton { pressed: true, .. }) {
            self.rejected_transform = false;
        }
        match event {
            Event::PointerMoved(p) | Event::PointerButton { pos: p, .. } => self.cursor = Some(*p),
            Event::PointerGone if self.gesture.is_none() => self.cursor = None,
            _ => {}
        }
        let pos = self.cursor.unwrap_or(Pos2::ZERO);
        let key = pressed(event);
        if self.marquee.is_some() && self.box_event(ed, r, event, inside) {
            return None;
        }
        if let Some(g) = &mut self.gesture {
            match event {
                Event::Text(s) if g.keyboard => {
                    for ch in s.chars() {
                        match ch {
                            '0'..='9' if g.amount.len() < 14 => g.amount.push(ch),
                            '.' | ',' if !g.amount.contains('.') => g.amount.push('.'),
                            '-' if g.amount.starts_with('-') => {
                                g.amount.remove(0);
                            }
                            '-' => g.amount.insert(0, '-'),
                            _ => {}
                        }
                    }
                }
                Event::Key {
                    key: Key::Backspace,
                    pressed: true,
                    ..
                } => {
                    g.amount.pop();
                }
                Event::WindowFocused(false) => {
                    self.transform(ed, r, pos, Modifiers::NONE, true, false)
                }
                Event::PointerButton {
                    button,
                    pressed,
                    modifiers,
                    ..
                } => {
                    let confirm = *button == Primary && *pressed == g.keyboard;
                    let cancel =
                        (*button == Secondary && *pressed) || (confirm && g.keyboard && !inside);
                    if cancel || confirm {
                        self.transform(ed, r, pos, *modifiers, cancel, confirm);
                    }
                }
                _ => {
                    if let Some((k, m)) = key {
                        if m.command {
                            self.transform(ed, r, pos, m, true, false);
                            if !edit(ed, &mut self.wire, k, m, self.distance) {
                                return key;
                            }
                        } else if matches!(k, Key::Escape | Key::Enter) {
                            self.transform(ed, r, pos, m, k == Key::Escape, k == Key::Enter);
                        } else if let Some(axis) =
                            [Key::X, Key::Y, Key::Z].iter().position(|a| *a == k)
                        {
                            g.axis = (g.axis != Some(axis)).then_some(axis);
                        }
                    }
                }
            }
            return None;
        }
        let editable = inside && matches!(ed.mode, Mode::Object | Mode::Edit);
        if let Some((k, m)) = key {
            if inside && ed.mode == Mode::Object && !m.command && !m.shift && !m.ctrl {
                match k {
                    Key::A => {
                        if m.alt {
                            ed.state.select(None);
                        } else {
                            local_view::select_visible(ed);
                        }
                        return None;
                    }
                    Key::B if !m.alt => {
                        self.begin_box(ed);
                        return None;
                    }
                    _ => {}
                }
            }
            // A rejected G/X sequence must never fall through to Delete, even
            // with a pointer move or a second repaint between the two keys.
            if !m.command && matches!(k, Key::X | Key::Y | Key::Z) && self.rejected_transform {
                self.rejected_transform = false;
                return None;
            }
            self.rejected_transform = false;
            if !m.command && matches!(k, Key::X | Key::Delete) && !editable {
                return None;
            }
            if !m.command && matches!(k, Key::G | Key::R | Key::S) {
                self.rejected_transform = true;
                if editable && ed.state.selected.is_some() {
                    if ed.mode == Mode::Edit && ed.state.components.is_empty() {
                        ed.status = "Select mesh components first".into();
                        return None;
                    }
                    self.rejected_transform = false;
                    let tool = match k {
                        Key::G => Tool::Move,
                        Key::R => Tool::Rotate,
                        _ => Tool::Scale,
                    };
                    self.gesture = Some(Gesture {
                        original: ed.state.clone(),
                        start: pos,
                        tool,
                        axis: None,
                        keyboard: true,
                        amount: String::new(),
                    });
                    ed.status.clear();
                } else {
                    ed.status = if !editable {
                        "Start transforms over the viewport in Object or Edit mode".into()
                    } else {
                        "Select a mesh first".into()
                    };
                }
                return None;
            }
            if !edit(ed, &mut self.wire, k, m, self.distance) {
                return key;
            }
        }
        if let Event::PointerButton {
            button: Primary,
            pressed: true,
            modifiers,
            ..
        } = event
            && editable
            && !modifiers.alt
        {
            let direct = ed.mode == Mode::Object && ed.tool != Tool::Select && !modifiers.shift;
            let axis = if direct {
                ed.state
                    .active()
                    .filter(|_| ed.state.selected.is_some_and(|i| ed.local_visible(i)))
                    .and_then(|_| gizmo::Gizmo::new(ed.view(), r, group::pivot(&ed.state), ed.tool))
                    .and_then(|g| g.pick(pos))
            } else {
                None
            };
            if axis.is_none() {
                let hit = self.picker.pick(
                    &ed.state.scene,
                    viewport::mouse_ray(r, pos),
                    r.aspect_ratio(),
                    ed.view(),
                    ed.local(),
                );
                if ed.mode == Mode::Edit {
                    if let Some(h) = hit {
                        if ed.state.selected != Some(h.index) {
                            ed.state.select(Some(h.index));
                        }
                        ed.state.select_component(h.face, h.point, modifiers.shift);
                    } else if !modifiers.shift {
                        ed.state.components.clear();
                    }
                } else if modifiers.shift {
                    if let Some(h) = hit {
                        ed.state.toggle(h.index);
                    }
                } else if !(direct && hit.is_some_and(|h| ed.state.chosen(h.index))) {
                    ed.state.select(hit.map(|h| h.index));
                }
            }
            if direct && ed.state.selected.is_some() {
                self.gesture = Some(Gesture {
                    original: ed.state.clone(),
                    start: pos,
                    tool: ed.tool,
                    axis,
                    keyboard: false,
                    amount: String::new(),
                });
            }
        }
        None
    }
}
impl App {
    pub(super) fn ordered_input(&mut self, ui: &Ui, r: Rect) -> bool {
        let ctx = ui.ctx();
        let (events, mouse, modifiers) =
            ui.input(|i| (i.events.clone(), i.pointer.interact_pos(), i.modifiers));
        if ctx.text_edit_focused() || Popup::is_any_open(ctx) {
            self.controls.end_sculpt(&mut self.ed);
            self.controls.rejected_transform = false;
            self.controls.cursor = mouse;
            return false;
        }
        let mut active = self.controls.gesture.is_some() || self.controls.marquee.is_some();
        for event in &events {
            let pos = match event {
                Event::PointerButton { pos, .. } | Event::PointerMoved(pos) => Some(*pos),
                _ => self.controls.cursor.or(mouse),
            };
            if self.controls.cursor.is_none() {
                self.controls.cursor = pos;
            }
            let inside = !self.camera_preview
                && pos.is_some_and(|p| r.contains(p) && ctx.layer_id_at(p) == Some(ui.layer_id()));
            if inside
                && !active
                && let Event::PointerButton {
                    button: Primary,
                    pressed: true,
                    pos,
                    modifiers,
                    ..
                } = event
                && modifiers.is_none()
                && self.pick_bone(ctx, r, *pos)
            {
                self.playing = false;
                self.controls.cursor = Some(*pos);
                continue;
            }
            if self.ed.mode == Mode::Sculpt && !active && ctx.input(|i| i.focused) {
                let view = stroke::View {
                    cam: self.ed.view(),
                    rect: r,
                    aspect: self.aspect,
                };
                if self
                    .controls
                    .sculpt_event(&mut self.ed, view, event, inside, modifiers)
                {
                    self.playing = false;
                    ctx.request_repaint();
                }
            }
            let shortcut = self.controls.event(&mut self.ed, r, event, inside);
            if self.controls.gesture.is_some() || self.controls.marquee.is_some() {
                self.playing = false;
                active = true;
            }
            if pressed(event).is_some() || active {
                ctx.request_repaint();
            }
            let Some((key, m)) = shortcut else { continue };
            if inside && !m.alt && !m.shift {
                if key == Key::J && (m.ctrl || m.command) && self.ed.mode == Mode::Object {
                    self.assemble_mesh(MeshOperation::Join);
                    break;
                }
                if key == Key::P
                    && !m.ctrl
                    && !m.command
                    && matches!(self.ed.mode, Mode::Object | Mode::Edit)
                {
                    self.playing = false;
                    self.separate_menu = true;
                    break;
                }
            }
            if (m.ctrl || m.command) && key == Key::B && self.ed.mode == Mode::Edit && inside {
                self.playing = false;
                self.apply_bevel();
                break;
            }
            if m.command {
                match key {
                    Key::S => {
                        self.save(m.shift);
                        break;
                    }
                    Key::O => {
                        self.open();
                        break;
                    }
                    Key::N => {
                        self.request(Pending::New);
                        break;
                    }
                    _ => continue,
                }
            }
            match key {
                Key::Slash if !m.alt && !m.ctrl && !ui.input(|i| i.pointer.any_down()) => {
                    self.toggle_local_view();
                    break;
                }
                Key::A if m.shift => {
                    self.add_menu = true;
                    break;
                }
                Key::Tab => {
                    if !self.ed.state.others.is_empty() {
                        self.ed.state.select(self.ed.state.selected);
                    }
                    if self.tab == Tab::Paint {
                        self.tab = Tab::Object;
                    }
                    self.ed.mode = if self.ed.mode == Mode::Object {
                        Mode::Edit
                    } else {
                        Mode::Object
                    }
                }
                Key::I => self.key(!m.alt),
                Key::F => self.frame_selected(),
                Key::N => self.inspector ^= true,
                Key::Num0 => self.camera_preview ^= true,
                Key::Num1 => self.axis_view(1),
                Key::Num3 => self.axis_view(3),
                Key::Num7 => self.axis_view(7),
                Key::OpenBracket => self.ed.radius = (self.ed.radius / 1.2).max(0.01),
                Key::CloseBracket => self.ed.radius = (self.ed.radius * 1.2).min(5.),
                Key::Space => self.toggle_play(),
                Key::ArrowLeft => self.scrub(self.ed.state.scene.frame - 1),
                Key::ArrowRight => self.scrub(self.ed.state.scene.frame + 1),
                Key::F12 => {
                    self.still();
                    break;
                }
                Key::F1 => {
                    self.help = true;
                    break;
                }
                _ => {}
            }
        }
        if self.controls.gesture.is_some()
            && let Some(pos) = self.controls.cursor
            && !events.is_empty()
        {
            self.controls
                .transform(&mut self.ed, r, pos, modifiers, false, false);
        }
        active
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn key_event(key: Key, modifiers: Modifiers) -> Event {
        Event::Key {
            key,
            physical_key: Some(key),
            modifiers,
            pressed: true,
            repeat: false,
        }
    }
    #[test]
    fn local_view_scopes_select_all_and_cannot_interrupt_a_transform() {
        let mut ed = Editor::new(Scene::empty());
        for part in ["A", "B", "C"] {
            ed.add(part, Mesh::cube(), false);
        }
        ed.state.select_visible([0, 2]);
        ed.enter_local().unwrap();
        let mut controls = Controls::default();
        let r = Rect::from_min_size(Pos2::ZERO, vec2(800., 500.));
        let key = |key| key_event(key, Modifiers::NONE);
        controls.event(&mut ed, r, &key_event(Key::A, Modifiers::ALT), true);
        assert!(ed.state.selection().is_empty());
        controls.event(&mut ed, r, &key(Key::A), true);
        assert_eq!(ed.state.selection(), [0, 2]);
        controls.event(&mut ed, r, &key(Key::G), true);
        assert!(controls.event(&mut ed, r, &key(Key::Slash), true).is_none());
        assert!(controls.gesture.is_some());
        controls.event(&mut ed, r, &key(Key::Escape), true);
        assert_eq!(
            controls.event(&mut ed, r, &key(Key::Slash), true),
            Some((Key::Slash, Modifiers::NONE))
        );
    }
    #[test]
    fn extrusion_and_undo_in_one_frame() {
        let mut ed = Editor::new(Scene::empty());
        ed.add("Sphere", Mesh::sphere(), true);
        ed.mode = Mode::Edit;
        ed.state.select_component(2, Vec3::ZERO, false);
        let mut wire = false;
        let baseline = ed.state.active().unwrap().mesh.clone();
        let batch = [
            key_event(Key::E, Modifiers::NONE),
            key_event(Key::Z, Modifiers::COMMAND),
        ];
        let mut counts = vec![];
        for (k, m) in batch.iter().filter_map(pressed) {
            assert!(edit(&mut ed, &mut wire, k, m, 0.2));
            counts.push(ed.state.active().unwrap().mesh.triangles.len());
        }
        assert_eq!(
            counts,
            vec![baseline.triangles.len() + 6, baseline.triangles.len()]
        );
        assert_eq!(ed.state.active().unwrap().mesh, baseline);
        assert!(!wire);
    }

    fn replay(events: &[Event], chunk: usize) -> Editor {
        let mut ed = Editor::new(Scene::empty());
        ed.add("Mesh", Mesh::cube(), false);
        let mut controls = Controls::default();
        let r = Rect::from_min_size(Pos2::ZERO, vec2(800., 500.));
        for batch in events.chunks(chunk) {
            for event in batch {
                controls.event(&mut ed, r, event, true);
            }
            if controls.gesture.is_some() {
                controls.transform(
                    &mut ed,
                    r,
                    controls.cursor.unwrap(),
                    Modifiers::NONE,
                    false,
                    false,
                );
            }
        }
        assert!(controls.gesture.is_none());
        ed
    }
    #[test]
    fn grouped_gesture_keying_and_cancel_work_in_event_order() {
        let mut ed = Editor::new(Scene::default());
        let mut controls = Controls::default();
        let r = Rect::from_min_size(Pos2::ZERO, vec2(800., 500.));
        let positions = |ed: &Editor| {
            ed.state
                .scene
                .objects
                .iter()
                .map(|o| o.transform.position)
                .collect::<Vec<_>>()
        };
        let initial = positions(&ed);
        for e in [
            Event::PointerMoved(r.center()),
            key_event(Key::A, Modifiers::NONE),
        ] {
            controls.event(&mut ed, r, &e, true);
        }
        assert_eq!(ed.state.selection().len(), initial.len());
        ed.key(true);
        ed.state.scene.seek(13).unwrap();
        for end in [Key::Escape, Key::Enter] {
            for event in [
                key_event(Key::G, Modifiers::NONE),
                key_event(Key::Y, Modifiers::NONE),
                Event::Text("2.5".into()),
                key_event(end, Modifiers::NONE),
            ] {
                controls.event(&mut ed, r, &event, true);
                if controls.gesture.is_some() {
                    controls.transform(&mut ed, r, r.center(), Modifiers::NONE, false, false);
                }
            }
            for (o, base) in ed.state.scene.objects.iter().zip(&initial) {
                let expected = if end == Key::Escape {
                    *base
                } else {
                    *base + Vec3::Y * 2.5
                };
                assert!(o.transform.position.abs_diff_eq(expected, 1e-5));
                assert_eq!(o.keys.contains_key(&13), end == Key::Enter);
            }
        }
        ed.undo();
        assert_eq!(positions(&ed), initial);
        controls.event(&mut ed, r, &key_event(Key::A, Modifiers::ALT), true);
        assert_eq!(ed.state.selected, None);
        assert!(ed.state.others.is_empty());
    }
    #[test]
    fn box_shortcut_drag_and_escape_preserve_the_document() {
        let mut ed = Editor::new(Scene::default());
        let mut controls = Controls::default();
        let r = Rect::from_min_size(Pos2::ZERO, vec2(800., 500.));
        let button = |pos, pressed| Event::PointerButton {
            button: Primary,
            pos,
            pressed,
            modifiers: Modifiers::NONE,
        };
        for event in [
            key_event(Key::B, Modifiers::NONE),
            button(r.min, true),
            Event::PointerMoved(r.max),
            key_event(Key::Escape, Modifiers::NONE),
            button(r.max, false),
        ] {
            controls.event(&mut ed, r, &event, true);
        }
        assert!(controls.marquee.is_none());
        assert_eq!(ed.state.selection(), [0]);
        for event in [
            key_event(Key::B, Modifiers::NONE),
            button(r.max, true),
            button(r.min, false),
        ] {
            controls.event(&mut ed, r, &event, true);
        }
        assert_eq!(ed.state.selection().len(), ed.state.scene.objects.len());
        assert!(controls.marquee.is_none() && !ed.dirty());
    }
    #[test]
    fn command_after_transform_prefix_still_undoes() {
        let events = [
            Event::PointerMoved(pos2(400., 250.)),
            key_event(Key::G, Modifiers::NONE),
            key_event(Key::X, Modifiers::NONE),
            key_event(Key::Z, Modifiers::COMMAND),
        ];
        for n in 1..=events.len() {
            assert!(replay(&events, n).state.scene.objects.is_empty());
        }
    }
    #[test]
    fn confirm_and_cancel_are_independent_of_batching() {
        let mut events = [
            Event::PointerMoved(pos2(400., 250.)),
            key_event(Key::G, Modifiers::NONE),
            key_event(Key::X, Modifiers::NONE),
            Event::PointerMoved(pos2(470., 260.)),
            key_event(Key::Enter, Modifiers::NONE),
            key_event(Key::D, Modifiers::SHIFT),
        ];
        for end in [Key::Enter, Key::Escape] {
            events[4] = key_event(end, Modifiers::NONE);
            let expected = replay(&events, 1).state.scene.objects[0].transform;
            assert_eq!(expected.position.x > 0., end == Key::Enter);
            for n in 1..=events.len() {
                let ed = replay(&events, n);
                assert_eq!(ed.state.scene.objects.len(), 2);
                assert_eq!(ed.state.scene.objects[0].transform, expected);
            }
        }
    }
    #[test]
    fn panel_click_ends_a_rejected_gesture() {
        let mut ed = Editor::new(Scene::default());
        ed.state.select(None);
        let mut controls = Controls::default();
        let r = Rect::from_min_size(Pos2::ZERO, vec2(800., 500.));
        controls.event(&mut ed, r, &key_event(Key::G, Modifiers::NONE), true);
        assert!(!ed.status.is_empty());
        controls.event(
            &mut ed,
            r,
            &Event::PointerButton {
                pos: pos2(880., 30.),
                button: Primary,
                pressed: true,
                modifiers: Modifiers::NONE,
            },
            false,
        );
        ed.state.select(Some(1));
        controls.event(&mut ed, r, &Event::PointerMoved(r.center()), true);
        controls.event(&mut ed, r, &key_event(Key::Z, Modifiers::NONE), true);
        assert!(controls.wire);
    }
    #[test]
    fn rejected_axis_only_swallows_one_key_and_panels_do_not_delete() {
        let mut ed = Editor::new(Scene::default());
        let count = ed.state.scene.objects.len();
        let mut controls = Controls::default();
        let r = Rect::from_min_size(Pos2::ZERO, vec2(800., 500.));
        for k in [Key::G, Key::X, Key::Z, Key::Delete] {
            controls.event(&mut ed, r, &key_event(k, Modifiers::NONE), false);
        }
        assert_eq!(ed.state.scene.objects.len(), count);
        assert!(controls.wire);
    }
    #[test]
    fn failed_axis_gesture_cannot_delete_the_selection() {
        let mut ed = Editor::new(Scene::default());
        let count = ed.state.scene.objects.len();
        let mut controls = Controls::default();
        let r = Rect::from_min_size(Pos2::ZERO, vec2(800., 500.));
        controls.event(&mut ed, r, &key_event(Key::G, Modifiers::NONE), false);
        controls.event(&mut ed, r, &Event::PointerMoved(r.center()), true);
        controls.event(&mut ed, r, &key_event(Key::X, Modifiers::NONE), true);
        assert_eq!(ed.state.scene.objects.len(), count);
        assert!(controls.gesture.is_none());
    }
    #[test]
    fn typed_enter_is_independent_of_pointer_location() {
        let events = [
            Event::PointerMoved(pos2(400., 250.)),
            key_event(Key::G, Modifiers::NONE),
            Event::Text("2".into()),
            Event::PointerMoved(pos2(880., 275.)),
            Event::PointerGone,
            key_event(Key::Enter, Modifiers::NONE),
        ];
        for n in 1..=events.len() {
            let ed = replay(&events, n);
            assert_eq!(ed.state.active().unwrap().transform.position.x, 2.);
        }
    }
    #[test]
    fn typed_transform_is_exact_and_rejects_zero_scale() {
        let mut events = [
            Event::PointerMoved(pos2(400., 250.)),
            key_event(Key::G, Modifiers::NONE),
            key_event(Key::Z, Modifiers::NONE),
            Event::Text("-1,25".into()),
            Event::PointerMoved(pos2(411., 252.)),
            key_event(Key::Enter, Modifiers::NONE),
        ];
        for n in 1..=events.len() {
            let ed = replay(&events, n);
            assert_eq!(
                ed.state.active().unwrap().transform.position,
                ed.state.scene.camera.target - 1.25 * Vec3::Z
            );
        }
        events[1] = key_event(Key::S, Modifiers::NONE);
        events[3] = Event::Text("0".into());
        assert_eq!(
            replay(&events, 2).state.active().unwrap().transform.scale,
            Vec3::ONE
        );
    }
    #[test]
    fn click_then_delete_targets_new_mesh_even_in_one_batch() {
        let mut ed = Editor::new(Scene::empty());
        ed.add("A", Mesh::cube(), false);
        ed.state.active_mut().unwrap().transform.position.x = 5.;
        ed.add("B", Mesh::cube(), false);
        ed.mode = Mode::Edit;
        ed.state.select(Some(0));
        ed.state.select_component(0, Vec3::ZERO, false);
        let mut controls = Controls::default();
        let r = Rect::from_min_size(Pos2::ZERO, vec2(800., 500.));
        for pressed in [true, false] {
            controls.event(
                &mut ed,
                r,
                &Event::PointerButton {
                    pos: r.center(),
                    button: Primary,
                    pressed,
                    modifiers: Modifiers::NONE,
                },
                true,
            );
        }
        controls.event(&mut ed, r, &key_event(Key::X, Modifiers::NONE), true);
        assert_eq!(ed.state.scene.objects[0].mesh.triangles.len(), 12);
        assert_eq!(ed.state.scene.objects[1].mesh.triangles.len(), 11);
        ed.undo();
        assert_eq!(ed.state.selected, Some(1));
        assert_eq!(ed.state.components.len(), 1);
        assert_eq!(ed.state.scene.objects[1].mesh.triangles.len(), 12);
    }
}
