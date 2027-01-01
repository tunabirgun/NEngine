use super::*;

fn shot(n: u32) -> Clip {
    let mut scene = Scene::empty();
    scene.fps = 30;
    scene.end = n;
    Clip::new(format!("Shot {n}"), scene)
}

#[test]
fn layer_starts_at_the_playhead_and_undo_restores_saved_state() {
    let mut cuts = Cuts::default();
    assert!(cuts.append_layer(shot(10)).is_err());
    cuts.append_admitted(shot(60)).unwrap();
    cuts.saved = cuts.current.id;
    cuts.seek(27);
    cuts.append_layer(shot(90)).unwrap();
    assert!(cuts.overlays && cuts.dirty());
    assert_eq!(cuts.current.cut.layers[0].settings.start, 27);
    assert_eq!(cuts.current.len(), 60);
    cuts.history(false);
    assert!(cuts.current.cut.layers.is_empty() && !cuts.dirty());
    cuts.history(true);
    assert_eq!(cuts.current.cut.layers.len(), 1);
    assert_eq!(cuts.current.frame, 27);
}

#[test]
fn damaged_startup_edit_keeps_the_workspace_open() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Interrupted.noeticcut");
    std::fs::write(&path, b"{").unwrap();
    let ctx = Context::default();
    let mut cuts = Cuts::opening(ctx.clone(), path).unwrap();
    let result = cuts
        .loading
        .take()
        .unwrap()
        .recv_timeout(Duration::from_secs(5))
        .unwrap();
    assert!(result.is_err());
    let (tx, rx) = mpsc::channel();
    tx.send(result).unwrap();
    cuts.loading = Some(rx);
    let mut status = String::new();
    assert!(!cuts.poll(&ctx, &mut status));
    assert!(!status.is_empty());
    assert!(!cuts.reading());
    assert!(!cuts.dirty());
    cuts.append_admitted(shot(30)).unwrap();
    assert_eq!(cuts.current.len(), 30);
}

#[test]
fn leave_preserves_saved_branch_and_trim_drags_are_one_edit() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Study.noeticcut");
    let mut cut = Cut::default();
    cut.clips.push(shot(60));
    let mut cuts = Cuts::from_cut(cut, path.clone());
    assert!(!cuts.dirty());
    for n in [2, 8, 15] {
        let mut next = cuts.current.clone();
        next.cut.clips[0].first = n;
        cuts.commit(next, true).unwrap();
    }
    assert!(cuts.dirty());
    cuts.toggle();
    cuts.leave();
    assert!(cuts.playing.is_none());
    assert_eq!(cuts.current.len(), 46);
    assert_eq!(cuts.undo.len(), 1);
    assert!(cuts.dirty());
    cuts.history(false);
    assert_eq!(cuts.current.len(), 60);
    assert!(!cuts.dirty());
    cuts.history(true);
    assert!(cuts.save(false, &mut String::new()));
    assert_eq!(Cut::load(&path).unwrap().clips[0].first, 15);
    assert!(!cuts.dirty());
    cuts.history(false);
    assert!(cuts.dirty());
    cuts.append_admitted(shot(4)).unwrap();
    assert!(cuts.redo.is_empty());
    assert!(cuts.dirty());
}

#[test]
fn playback_seek_and_dissolves_follow_incoming_shot() {
    let mut cuts = Cuts::default();
    cuts.append_admitted(shot(30)).unwrap();
    let mut next = shot(60);
    next.speed = 200;
    next.dissolve = 10;
    next.reverse = true;
    cuts.append_admitted(next).unwrap();
    assert_eq!(cuts.current.len(), 50);
    assert_eq!(cuts.current.frame, 21);
    cuts.seek(20);
    assert_eq!(cuts.current.selected, 0);
    cuts.seek(21);
    assert_eq!(cuts.current.selected, 1);
    cuts.seek(999);
    assert_eq!(cuts.current.frame, 50);
    cuts.toggle();
    assert_eq!(cuts.current.frame, 1);
    cuts.playing = Some((Instant::now() - Duration::from_secs(3), 1));
    cuts.tick(&Context::default());
    assert!(cuts.playing.is_none());
    assert_eq!(cuts.current.frame, 50);
    assert_eq!(cuts.current.selected, 1);
}

#[test]
fn invalid_edits_and_cancelled_close_keep_unsaved_sequence() {
    let ctx = Context::default();
    let mut cuts = Cuts::default();
    cuts.append_admitted(shot(60)).unwrap();
    let id = cuts.current.id;
    assert!(cuts.append_admitted(shot(100_000)).is_err());
    assert_eq!(cuts.current.id, id);
    cuts.request_close();
    let mut status = String::new();
    for events in [
        vec![],
        vec![Event::Key {
            key: Key::Escape,
            physical_key: None,
            pressed: true,
            repeat: false,
            modifiers: Modifiers::NONE,
        }],
    ] {
        let mut output = ctx.run_ui(
            RawInput {
                events,
                ..Default::default()
            },
            |ui| {
                assert!(cuts.confirm(ui.ctx(), &mut status).is_none());
            },
        );
        output.textures_delta.clear();
    }
    assert!(cuts.pending.is_none());
    assert!(cuts.dirty());
    assert_eq!(cuts.current.len(), 60);
    assert_eq!(cuts.undo.len(), 1);
}

#[test]
fn history_bounds_versions_and_released_sources() {
    let mut cuts = Cuts::default();
    for _ in 0..6 {
        cuts.append_admitted(shot(20)).unwrap();
    }
    for _ in 0..50 {
        let mut next = cuts.current.clone();
        next.cut.clips[0].reverse ^= true;
        cuts.commit(next, false).unwrap();
    }
    assert_eq!(cuts.undo.len(), 32);
    let removed = Arc::downgrade(&cuts.current.cut.clips[5].scene);
    for _ in 0..4 {
        let mut next = cuts.current.clone();
        next.cut.clips.pop();
        next.select(0);
        cuts.commit(next, false).unwrap();
    }
    assert!(removed.upgrade().is_none());
    assert_eq!(cuts.undo.len(), 2);
}

#[test]
fn real_timeline_click_scrubs_and_inspector_does_not_change_shots() {
    let ctx = Context::default();
    let mut cuts = Cuts::default();
    cuts.append_admitted(shot(20)).unwrap();
    cuts.append_admitted(shot(20)).unwrap();
    let id = cuts.current.id;
    let mut pos = Pos2::ZERO;
    let mut status = String::new();
    for pressed in [None, Some(true), Some(false)] {
        let events = pressed.map_or_else(Vec::new, |pressed| {
            vec![
                Event::PointerMoved(pos),
                Event::PointerButton {
                    pos,
                    button: PointerButton::Primary,
                    pressed,
                    modifiers: Modifiers::NONE,
                },
            ]
        });
        let input = RawInput {
            screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(840., 590.))),
            events,
            ..Default::default()
        };
        let mut output = ctx.run_ui(input, |ui| {
            // Keep the first layout and the pointer-down layout at the same origin.
            egui::Panel::bottom("timeline-test")
                .exact_size(110.)
                .show(ui, |ui| {
                    pos = ui.available_rect_before_wrap().left_top() + vec2(100., 50.);
                    cuts.timeline(ui);
                });
            egui::Panel::right("inspector-test")
                .exact_size(301.)
                .show(ui, |ui| {
                    let mut action = None;
                    cuts.inspector(ui, &mut status, &mut action);
                    assert!(action.is_none());
                });
        });
        output.textures_delta.clear();
    }
    assert_eq!(cuts.current.selected, 0);
    assert!((2..=8).contains(&cuts.current.frame));
    assert_eq!(cuts.current.id, id);
}

#[test]
fn external_sequence_request_cannot_discard_an_unsaved_cut() {
    let ctx = Context::default();
    let mut cuts = Cuts::default();
    cuts.append_admitted(shot(45)).unwrap();
    let id = cuts.current.id;
    cuts.request_open(PathBuf::from("New.noeticcut"));
    assert!(cuts.blocked() && !cuts.reading());
    let mut status = String::new();
    for events in [
        vec![],
        vec![Event::Key {
            key: Key::Escape,
            physical_key: None,
            pressed: true,
            repeat: false,
            modifiers: Modifiers::NONE,
        }],
    ] {
        let mut output = ctx.run_ui(
            RawInput {
                events,
                ..Default::default()
            },
            |ui| {
                assert!(cuts.confirm(ui.ctx(), &mut status).is_none());
            },
        );
        output.textures_delta.clear();
    }
    assert!(cuts.dirty());
    assert_eq!(cuts.current.id, id);
    assert_eq!(cuts.current.len(), 45);
    assert!(!cuts.blocked());
}
