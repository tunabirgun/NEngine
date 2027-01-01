//! Idle camera sampling. The draft remains on screen until the last tap.
//! A new run starts at index zero, clearing the GPU accumulation surface.
use super::*;

const IDLE: Duration = Duration::from_millis(180);

#[derive(Debug)]
enum Phase {
    Draft,
    Waiting(Instant),
    Sampling(u32),
    Complete(u32),
    Failed(String),
}

pub(in crate::app) struct Refinement {
    enabled: bool,
    phase: Phase,
    last_submit: Option<u64>,
}

impl Default for Refinement {
    fn default() -> Self {
        Self {
            enabled: true,
            phase: Phase::Draft,
            last_submit: None,
        }
    }
}

#[derive(Debug, Default, PartialEq)]
pub(super) struct Plan {
    pub draft: bool,
    pub sample: Option<u32>,
    pub wake: Option<Duration>,
}

impl Refinement {
    pub(in crate::app) fn reset(&mut self) {
        self.phase = Phase::Draft;
    }
    pub(super) fn target(&self, camera: bool, count: u32) -> u32 {
        if camera && self.enabled { count } else { 1 }
    }
    pub(in crate::app) fn toolbar(&mut self, ui: &mut Ui, count: u32) {
        ui.toggle_value(&mut self.enabled, "Refine")
            .on_hover_text("Use the Render menu’s sample count when the camera is idle. Playback uses one sample. Preview shows an opaque background at viewport resolution.");
        // A stable width prevents the toolbar wrapping and invalidating the
        // viewport each time the sample counter changes.
        let label = match &self.phase {
            _ if !self.enabled => "Draft".into(),
            _ if count == 1 => "1 sample".into(),
            Phase::Sampling(done) => format!("{done} / {count}"),
            Phase::Complete(n) if *n == count => format!("{n} samples"),
            Phase::Failed(_) => "Draft only".into(),
            _ => "Draft".into(),
        };
        let response = ui.add_sized(
            [82., 24.],
            Label::new(RichText::new(label).color(MUTED)).truncate(),
        );
        if let Phase::Failed(error) = &self.phase {
            response.on_hover_text(format!("Camera preview · {error}. Toggle Refine to retry."));
        }
    }

    pub(super) fn plan(
        &mut self,
        now: Instant,
        frame: u64,
        target: u32,
        cached: bool,
        blocked: bool,
        activity: bool,
    ) -> Plan {
        let mut plan = Plan {
            draft: !cached,
            ..Default::default()
        };
        if !cached || target < 2 {
            self.reset();
        }
        // A shortcut or a menu can interrupt a partial run. A resolved image
        // is still valid until its draw key changes.
        if target < 2 || matches!(self.phase, Phase::Complete(_) | Phase::Failed(_)) {
            return plan;
        }
        if blocked || activity {
            self.reset();
        }
        if blocked {
            return plan;
        }
        if matches!(self.phase, Phase::Draft) {
            self.phase = Phase::Waiting(now + IDLE);
        }
        let index = match self.phase {
            Phase::Waiting(deadline) if now < deadline => {
                plan.wake = Some(deadline - now);
                return plan;
            }
            Phase::Waiting(_) => 0,
            Phase::Sampling(done) => done,
            _ => return plan,
        };
        // An egui frame may repeat layout after measuring a new panel.
        if self.last_submit == Some(frame) {
            plan.wake = Some(Duration::ZERO);
        } else {
            self.last_submit = Some(frame);
            plan.sample = Some(index);
        }
        plan
    }

    pub(super) fn finish<T>(
        &mut self,
        index: u32,
        target: u32,
        result: Result<Option<T>, String>,
    ) -> Option<T> {
        match result {
            Ok(Some(tex)) if index + 1 == target => {
                self.phase = Phase::Complete(target);
                Some(tex)
            }
            Ok(None) if index + 1 < target => {
                self.phase = Phase::Sampling(index + 1);
                None
            }
            outcome => {
                self.phase = Phase::Failed(
                    outcome
                        .err()
                        .unwrap_or_else(|| "Unexpected sample count".into()),
                );
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toolbar_toggle_is_local_and_progress_does_not_reflow_following_tools() {
        let ctx = Context::default();
        let mut state = Refinement::default();
        let run = |state: &mut Refinement, events| {
            let mut next = Rect::NOTHING;
            let mut output = ctx.run_ui(
                RawInput {
                    screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(350., 90.))),
                    events,
                    ..Default::default()
                },
                |ui| {
                    ui.horizontal_wrapped(|ui| {
                        state.toolbar(ui, 16);
                        next = ui.button("Inspector").rect;
                    });
                },
            );
            output.textures_delta.clear();
            let button = output
                .shapes
                .iter()
                .find_map(|s| match &s.shape {
                    Shape::Text(t) if t.galley.text() == "Refine" => {
                        Some(t.visual_bounding_rect().center())
                    }
                    _ => None,
                })
                .unwrap();
            (button, next)
        };
        let (pos, next) = run(&mut state, vec![]);
        for phase in [
            Phase::Sampling(12),
            Phase::Complete(16),
            Phase::Failed("Test".into()),
        ] {
            state.phase = phase;
            assert_eq!(run(&mut state, vec![]).1, next);
        }
        for pressed in [true, false] {
            run(
                &mut state,
                vec![
                    Event::PointerMoved(pos),
                    Event::PointerButton {
                        pos,
                        pressed,
                        button: Primary,
                        modifiers: Modifiers::NONE,
                    },
                ],
            );
        }
        assert_eq!(state.target(true, 16), 1);
    }

    #[test]
    fn one_sample_per_frame_then_no_more_work() {
        let mut state = Refinement::default();
        let start = Instant::now();
        assert_eq!(state.target(false, 16), 1);
        for n in [1, 4, 8, 16] {
            assert_eq!(state.target(true, n), n);
            let plan = state.plan(start, 0, n, false, false, false);
            assert!(plan.draft && plan.sample.is_none());
            assert_eq!(plan.wake, (n > 1).then_some(IDLE));
            if n > 1 {
                let before = state.plan(
                    start + IDLE - Duration::from_millis(1),
                    1,
                    n,
                    true,
                    false,
                    false,
                );
                assert_eq!(before.wake, Some(Duration::from_millis(1)));
                for i in 0..n {
                    let plan = state.plan(start + IDLE, u64::from(i) + 2, n, true, false, false);
                    assert_eq!(plan.sample, Some(i));
                    assert!(!plan.draft);
                    let resolved = (i + 1 == n).then_some(42);
                    assert_eq!(state.finish(i, n, Ok(resolved)), resolved);
                    let again = state.plan(start + IDLE, u64::from(i) + 2, n, true, false, false);
                    assert!(again.sample.is_none() && !again.draft);
                }
            }
            assert_eq!(
                state.plan(start + IDLE, 40, n, true, false, false),
                Plan::default()
            );
        }
    }

    #[test]
    fn invalidation_or_interaction_discards_partial_exposure() {
        let now = Instant::now();
        for (cached, block, activity) in [
            (false, false, false),
            (true, true, false),
            (true, false, true),
        ] {
            let mut s = Refinement::default();
            s.plan(now, 0, 4, false, false, false);
            assert_eq!(s.plan(now + IDLE, 1, 4, true, false, false).sample, Some(0));
            s.finish::<()>(0, 4, Ok(None));
            let interrupted = s.plan(now + IDLE, 2, 4, cached, block, activity);
            assert_eq!(interrupted.draft, !cached);
            assert!(interrupted.sample.is_none());
            assert_eq!(interrupted.wake, (!block).then_some(IDLE));
            if block {
                assert_eq!(
                    s.plan(now + IDLE, 3, 4, true, false, false).wake,
                    Some(IDLE)
                );
            }
            assert_eq!(
                s.plan(now + 2 * IDLE, 4, 4, true, false, false).sample,
                Some(0)
            );
        }
    }

    #[test]
    fn unrelated_input_keeps_a_resolved_frame_and_errors_do_not_spin() {
        let mut s = Refinement::default();
        let now = Instant::now();
        s.finish(3, 4, Ok(Some(())));
        for (blocked, activity) in [(true, false), (false, true), (false, false)] {
            assert_eq!(s.plan(now, 0, 4, true, blocked, activity), Plan::default());
            assert!(matches!(s.phase, Phase::Complete(4)));
        }
        // Advancing playback changes the frame in the draw key.
        assert!(s.plan(now, 1, 4, false, true, false).draft);
        s.finish::<()>(0, 4, Err("Bad pose".into()));
        assert_eq!(s.plan(now, 2, 4, true, false, false), Plan::default());
        assert_eq!(s.plan(now + IDLE, 3, 4, true, false, true), Plan::default());
        assert_eq!(
            s.plan(now + IDLE, 4, 4, false, false, false).wake,
            Some(IDLE)
        );
        s.finish::<()>(3, 4, Ok(None));
        assert!(matches!(s.phase, Phase::Failed(_)));
        s.enabled = false;
        assert_eq!(s.target(true, 8), 1);
        s.reset();
        assert_eq!(s.target(true, 8), 1);
    }
}
