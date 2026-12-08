//! The engine and the clock controls against a fake platform, a fake clock and a mock ELEVATE.
//! The whole day is simulated: working, breaks, sleep, a locked screen, idle, going offline, an update, signing in again.
mod common;

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use elevate_tracker_lib::api::{ApiClient, ClockAction, WorkState};
use elevate_tracker_lib::controller::{blocked_message, Controller};
use elevate_tracker_lib::core::segments::State;
use elevate_tracker_lib::engine::Engine;
use elevate_tracker_lib::log::Logger;
use elevate_tracker_lib::platform::{CaptureError, MonitorShot, Platform};
use elevate_tracker_lib::queue::Queue;
use elevate_tracker_lib::state::{captured_today, new_shared, Deps, MemoryStore, Shared, TokenStore};
use serde_json::{json, Value};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const T0: i64 = 1_700_000_000_000;

struct FakePlatform {
    app: Mutex<Option<String>>,
    idle: AtomicU32,
    foreground_calls: AtomicUsize,
    /// Whether the system lets the app see the screen (macOS asks the person; Windows never does).
    allowed: AtomicBool,
}

impl Platform for FakePlatform {
    fn foreground_app(&self) -> Option<String> {
        self.foreground_calls.fetch_add(1, Ordering::SeqCst);
        self.app.lock().unwrap().clone()
    }
    fn idle_seconds(&self) -> u32 {
        self.idle.load(Ordering::SeqCst)
    }
    fn permissions_ok(&self) -> bool {
        self.allowed.load(Ordering::SeqCst)
    }
    fn capture_all_monitors(&self) -> Result<Vec<MonitorShot>, CaptureError> {
        Ok(vec![MonitorShot { x: 0, y: 0, width: 64, height: 48, rgba: [90, 90, 90, 255].repeat(64 * 48) }])
    }
}

struct Rig {
    server: MockServer,
    engine: Engine,
    controller: Controller,
    fake: Arc<FakePlatform>,
    store: Arc<MemoryStore>,
    shared: Shared,
    queue: Arc<Queue>,
    poll_now: Arc<AtomicBool>,
    changes: Arc<AtomicUsize>,
    _dir: tempfile::TempDir,
}

fn state_body(state: &str, policy: bool) -> Value {
    json!({
        "state": state, "since": null, "workingSince": null, "onBreak": null, "current": null, "clients": [],
        "clockBlockedReason": null, "policy": policy, "settings": { "idleTimeoutSeconds": 180, "shotIntervalMinutes": 10 }
    })
}

/// Replaces everything the mock knows with a normal day: this state, and accepting segments, pictures and clock actions.
async fn says(server: &MockServer, state: &str, policy: bool) {
    server.reset().await;
    mount_rest(server).await;
    Mock::given(method("GET")).and(path("/api/tracker/clock-state")).respond_with(ResponseTemplate::new(200).set_body_json(state_body(state, policy))).mount(server).await;
}

/// Like `says`, but clock-state answers with this status and body.
async fn says_status(server: &MockServer, status: u16, body: Value) {
    server.reset().await;
    mount_rest(server).await;
    Mock::given(method("GET")).and(path("/api/tracker/clock-state")).respond_with(ResponseTemplate::new(status).set_body_json(body)).mount(server).await;
}

async fn mount_rest(server: &MockServer) {
    let ok = |route: &'static str, body: Value| {
        let server_route = route;
        (server_route, body)
    };
    let (_, ingest) = ok("segments", json!({ "ok": true, "accepted": 1, "clipped": 0, "duplicate": 0, "rejected": {} }));
    Mock::given(method("POST")).and(path("/api/tracker/segments")).respond_with(ResponseTemplate::new(200).set_body_json(ingest)).mount(server).await;
    Mock::given(method("POST")).and(path("/api/tracker/shots/request")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "shotId": "s1", "uploadUrl": format!("{}/storage/upload?token=t", server.uri()) }))).mount(server).await;
    Mock::given(method("PUT")).and(path("/storage/upload")).respond_with(ResponseTemplate::new(200)).mount(server).await;
    Mock::given(method("POST")).and(path("/api/tracker/shots/finalize")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "ok": true }))).mount(server).await;
    Mock::given(method("POST")).and(path("/api/tracker/clock")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "state": "working", "at": "2026-11-20T16:00:00.000Z", "outsideAllowedRange": false }))).mount(server).await;
}

async fn rig(signed_in: bool) -> Rig {
    let server = MockServer::start().await;
    says(&server, "working", true).await;
    let dir = tempfile::tempdir().unwrap();
    let queue = Arc::new(Queue::open(dir.path()).unwrap());
    let fake = Arc::new(FakePlatform { app: Mutex::new(Some("chrome".into())), idle: AtomicU32::new(0), foreground_calls: AtomicUsize::new(0), allowed: AtomicBool::new(true) });
    let store = Arc::new(if signed_in { MemoryStore::with("tok") } else { MemoryStore::default() });
    let shared = new_shared(signed_in);
    let poll_now = Arc::new(AtomicBool::new(false));
    let changes = Arc::new(AtomicUsize::new(0));
    let counter = changes.clone();
    let deps = Deps {
        platform: fake.clone(),
        api: Arc::new(ApiClient::new(&server.uri(), "1.0.0").unwrap()),
        queue: queue.clone(),
        store: store.clone(),
        shared: shared.clone(),
        logger: Arc::new(Logger::none()),
        poll_now: poll_now.clone(),
        on_change: Arc::new(move || {
            counter.fetch_add(1, Ordering::SeqCst);
        }),
    };
    Rig { server, engine: Engine::new(deps.clone()), controller: Controller::new(deps), fake, store, shared, queue, poll_now, changes, _dir: dir }
}

impl Rig {
    /// Runs the engine from second `from` to second `to` (inclusive) in `step`-second ticks.
    async fn run(&mut self, from: i64, to: i64, step: i64) {
        let mut t = from;
        while t <= to {
            self.engine.tick(T0 + t * 1000).await;
            t += step;
        }
    }
    fn app(&self, name: Option<&str>) {
        *self.fake.app.lock().unwrap() = name.map(|s| s.to_string());
    }
    async fn calls(&self, route: &str) -> usize {
        self.server.received_requests().await.unwrap().iter().filter(|r| r.url.path() == route).count()
    }
    fn foreground_calls(&self) -> usize {
        self.fake.foreground_calls.load(Ordering::SeqCst)
    }
    /// Everything recorded so far, waiting or already sent.
    fn history(&self) -> Vec<elevate_tracker_lib::core::segments::Segment> {
        self.queue.history_since(0).unwrap()
    }
}

async fn sent_apps(server: &MockServer) -> Vec<String> {
    let mut apps = Vec::new();
    for r in server.received_requests().await.unwrap().iter().filter(|r| r.url.path() == "/api/tracker/segments") {
        let body: Value = serde_json::from_slice(&r.body).unwrap();
        for s in body["segments"].as_array().unwrap() {
            apps.push(s["app"].as_str().unwrap().to_string());
        }
    }
    apps
}

#[tokio::test]
async fn working_time_becomes_segments_that_are_sent_and_after_clock_out_nothing_more_is_sampled() {
    let mut r = rig(true).await;
    r.run(0, 55, 5).await; // chrome for a minute
    r.app(Some("excel"));
    r.run(60, 120, 5).await;
    assert_eq!(r.shared.lock().unwrap().work_state, Some(WorkState::Working));
    let mut apps = sent_apps(&r.server).await; // what was already sent (changing the mock's answers forgets its record)

    says(&r.server, "out", true).await; // the person clocked out on the web
    r.run(125, 155, 5).await; // the next check (at 150 s) sees it
    assert_eq!(r.shared.lock().unwrap().work_state, Some(WorkState::Out));
    let after = r.foreground_calls();
    r.run(160, 600, 5).await;
    assert_eq!(r.foreground_calls(), after, "no sample is taken once ELEVATE says the person is not working");

    apps.extend(sent_apps(&r.server).await);
    assert!(apps.contains(&"chrome".to_string()) && apps.contains(&"excel".to_string()), "{apps:?}");
    assert_eq!(r.queue.len().unwrap().0, 0, "everything finished was sent");
}

#[tokio::test]
async fn a_break_stops_sampling_the_same_way() {
    let mut r = rig(true).await;
    r.run(0, 120, 5).await;
    says(&r.server, "break", true).await;
    r.run(125, 155, 5).await;
    assert_eq!(r.shared.lock().unwrap().work_state, Some(WorkState::Break));
    let after = r.foreground_calls();
    r.run(160, 400, 5).await;
    assert_eq!(r.foreground_calls(), after);
}

#[tokio::test]
async fn nothing_is_recorded_when_the_monitoring_policy_is_off() {
    let mut r = rig(true).await;
    says(&r.server, "working", false).await;
    r.run(0, 300, 5).await;
    assert_eq!(r.foreground_calls(), 0);
    assert!(r.history().is_empty());
    assert_eq!(r.calls("/api/tracker/segments").await, 0);
}

#[tokio::test]
async fn an_update_required_answer_stops_sampling_and_sending() {
    let mut r = rig(true).await;
    says_status(&r.server, 426, json!({ "error": "update_required", "minVersion": "2.0.0" })).await;
    r.run(0, 300, 5).await;
    assert_eq!(r.shared.lock().unwrap().update_required.as_deref(), Some("2.0.0"));
    assert_eq!(r.foreground_calls(), 0);
    assert_eq!(r.calls("/api/tracker/segments").await, 0);
}

#[tokio::test]
async fn an_old_app_stops_recording_but_can_still_clock_out() {
    let mut r = rig(true).await;
    let mut body = state_body("working", true);
    body["updateRequired"] = json!("2.0.0");
    says_status(&r.server, 200, body).await;
    r.run(0, 300, 5).await;
    assert_eq!(r.shared.lock().unwrap().update_required.as_deref(), Some("2.0.0"));
    assert_eq!(r.shared.lock().unwrap().work_state, Some(WorkState::Working), "it still knows what the clock says");
    assert_eq!(r.foreground_calls(), 0, "nothing is recorded until it is updated");
    r.controller.clock(ClockAction::ClockOut).await.expect("clock out works on an old version");
    assert_eq!(r.calls("/api/tracker/clock").await, 1, "one request, however old the app is");
}

#[tokio::test]
async fn a_signed_out_answer_clears_the_token_and_stops_asking() {
    let mut r = rig(true).await;
    says_status(&r.server, 401, json!({ "error": "unauthorized" })).await;
    r.run(0, 5, 5).await;
    assert!(r.store.load().is_none(), "the token is removed");
    assert!(!r.shared.lock().unwrap().signed_in);
    let asked = r.calls("/api/tracker/clock-state").await;
    r.run(10, 300, 5).await;
    assert_eq!(r.calls("/api/tracker/clock-state").await, asked, "a signed-out app stops asking");
    assert_eq!(r.foreground_calls(), 0);
}

#[tokio::test]
async fn sleeping_never_invents_time_across_the_gap() {
    let mut r = rig(true).await;
    r.run(0, 30, 5).await;
    r.run(630, 660, 5).await; // the lid was closed for ten minutes
    says(&r.server, "out", true).await;
    r.run(665, 700, 5).await;
    let segs = r.history();
    assert!(!segs.is_empty());
    let (gap_start, gap_end) = (T0 + 30_000, T0 + 630_000);
    assert!(segs.iter().all(|s| !(s.start_ms < gap_end && s.end_ms > gap_start + 1000 && s.start_ms <= gap_start && s.end_ms >= gap_end)), "no segment spans the sleep: {segs:?}");
    assert!(segs.iter().all(|s| s.end_ms - s.start_ms <= 60_000), "{segs:?}");
}

#[tokio::test]
async fn the_lock_screen_counts_as_idle_not_as_an_app() {
    let mut r = rig(true).await;
    r.app(None); // nothing readable in front: the lock screen
    r.run(0, 120, 5).await;
    says(&r.server, "out", true).await;
    r.run(125, 160, 5).await;
    let segs = r.history();
    assert!(!segs.is_empty());
    assert!(segs.iter().all(|s| s.state == State::Idle), "{segs:?}");
    let apps = sent_apps(&r.server).await;
    assert!(apps.iter().all(|a| a == "Locked"), "{apps:?}");
}

#[tokio::test]
async fn going_idle_after_the_servers_timeout_is_recorded_as_idle() {
    let mut r = rig(true).await;
    r.run(0, 30, 5).await;
    r.fake.idle.store(200, Ordering::SeqCst); // past the 180 s the server asked for
    r.run(35, 120, 5).await;
    says(&r.server, "out", true).await;
    r.run(125, 160, 5).await;
    let segs = r.history();
    assert!(segs.iter().any(|s| s.state == State::Active) && segs.iter().any(|s| s.state == State::Idle), "{segs:?}");
}

#[tokio::test]
async fn one_blurred_picture_per_window_while_working_and_none_on_a_break() {
    let mut r = rig(true).await;
    r.run(0, 1200, 5).await; // twenty minutes
    let sent = r.calls("/api/tracker/shots/finalize").await;
    assert!((1..=3).contains(&sent), "{sent} pictures in twenty minutes");
    assert!(r.shared.lock().unwrap().last_shot.is_some(), "the last blurred picture is kept for the window");
    says(&r.server, "break", true).await;
    r.run(1205, 1260, 5).await;
    let before = r.calls("/api/tracker/shots/request").await;
    r.run(1265, 2400, 5).await;
    assert_eq!(r.calls("/api/tracker/shots/request").await, before, "no picture on a break");
}

#[tokio::test]
async fn signing_in_stores_the_token_and_the_next_check_uses_it() {
    let mut r = rig(false).await;
    Mock::given(method("POST")).and(path("/api/tracker/enroll")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "token": "new_tok", "deviceId": "d1" }))).mount(&r.server).await;
    r.engine.tick(T0).await;
    assert_eq!(r.calls("/api/tracker/clock-state").await, 0, "a computer that is not signed in asks nothing");

    r.controller.enroll("ABCD2345", "LORIE-PC").await.expect("the code worked");
    assert_eq!(r.store.load().as_deref(), Some("new_tok"));
    assert!(r.shared.lock().unwrap().signed_in);
    assert!(r.poll_now.load(Ordering::SeqCst), "the engine is told to look at once");
    r.engine.tick(T0 + 1000).await;
    let check = r.server.received_requests().await.unwrap().into_iter().find(|q| q.url.path() == "/api/tracker/clock-state").expect("a check was made");
    assert_eq!(check.headers.get("authorization").unwrap(), "Bearer new_tok");
}

#[tokio::test]
async fn a_bad_code_says_so_in_plain_words_and_stores_nothing() {
    let r = rig(false).await;
    Mock::given(method("POST")).and(path("/api/tracker/enroll")).respond_with(ResponseTemplate::new(400).set_body_json(json!({ "error": "expired" }))).mount(&r.server).await;
    let err = r.controller.enroll("ABCD2345", "PC").await.unwrap_err();
    assert!(err.to_lowercase().contains("expired"), "{err}");
    assert!(r.store.load().is_none());
    assert!(!r.shared.lock().unwrap().signed_in);
}

#[tokio::test]
async fn what_was_captured_today_is_app_names_and_minutes_only() {
    let mut r = rig(true).await;
    r.run(0, 180, 5).await;
    r.app(Some("excel"));
    r.run(185, 300, 5).await;
    says(&r.server, "out", true).await;
    r.run(305, 340, 5).await;
    let today = captured_today(&r.queue, T0 + 340_000);
    assert_eq!(today.iter().map(|c| c.app.as_str()).collect::<Vec<_>>(), vec!["chrome", "excel"]);
    assert_eq!(today[0].minutes, 3);
    let json = serde_json::to_value(&today[0]).unwrap();
    let mut keys: Vec<&str> = json.as_object().unwrap().keys().map(|k| k.as_str()).collect();
    keys.sort();
    assert_eq!(keys, vec!["app", "minutes", "startMs"]);
}

// --- The clock controls ---------------------------------------------------------------------------------------------------------

fn clock_in() -> ClockAction {
    ClockAction::ClockIn { client_id: None, project_id: None }
}

async fn last_clock_body(r: &Rig) -> Value {
    let req = r.server.received_requests().await.unwrap().into_iter().rev().find(|q| q.url.path() == "/api/tracker/clock").expect("a clock request");
    serde_json::from_slice(&req.body).unwrap()
}

#[tokio::test]
async fn clicking_clock_in_sends_exactly_one_request_with_only_the_action_and_the_chosen_client() {
    let r = rig(true).await;
    r.controller.clock(clock_in()).await.expect("clocked in");
    assert_eq!(r.calls("/api/tracker/clock").await, 1);
    assert_eq!(last_clock_body(&r).await, json!({ "action": "clock_in" }));
    assert!(r.poll_now.load(Ordering::SeqCst), "the state is refreshed at once");

    r.controller.clock(ClockAction::ClockIn { client_id: Some("c1".into()), project_id: Some("p1".into()) }).await.unwrap();
    assert_eq!(last_clock_body(&r).await, json!({ "action": "clock_in", "clientId": "c1", "projectId": "p1" }));
}

#[tokio::test]
async fn a_double_click_still_sends_one_request() {
    let r = rig(true).await;
    r.server.reset().await;
    Mock::given(method("POST")).and(path("/api/tracker/clock")).respond_with(ResponseTemplate::new(200).set_delay(std::time::Duration::from_millis(300)).set_body_json(json!({ "state": "working", "at": "x", "outsideAllowedRange": false }))).mount(&r.server).await;
    let (a, b) = tokio::join!(r.controller.clock(clock_in()), r.controller.clock(clock_in()));
    assert_eq!([a.is_ok(), b.is_ok()].iter().filter(|x| **x).count(), 1, "one went through, one was refused");
    let refused = a.err().or(b.err()).unwrap();
    assert!(refused.contains("still being sent"), "{refused}");
    assert_eq!(r.calls("/api/tracker/clock").await, 1);
    // And once the first is done, a new click works again.
    r.controller.clock(clock_in()).await.unwrap();
    assert_eq!(r.calls("/api/tracker/clock").await, 2);
}

#[tokio::test]
async fn a_refusal_shows_elevates_own_sentence_and_changes_nothing() {
    let r = rig(true).await;
    r.shared.lock().unwrap().work_state = Some(WorkState::Out);
    r.server.reset().await;
    Mock::given(method("POST")).and(path("/api/tracker/clock")).respond_with(ResponseTemplate::new(409).set_body_json(json!({ "error": "refused", "message": "You are already clocked in." }))).mount(&r.server).await;
    let err = r.controller.clock(clock_in()).await.unwrap_err();
    assert_eq!(err, "You are already clocked in.");
    assert_eq!(r.shared.lock().unwrap().work_state, Some(WorkState::Out));
}

#[tokio::test]
async fn an_offline_click_sends_nothing_and_says_so() {
    let r = rig(true).await;
    r.shared.lock().unwrap().online = false;
    let err = r.controller.clock(clock_in()).await.unwrap_err();
    assert_eq!(err, "You are offline. Try again when you are connected.");
    assert_eq!(r.calls("/api/tracker/clock").await, 0);
}

#[tokio::test]
async fn the_clock_buttons_are_off_with_the_reason_when_elevate_says_so() {
    for reason in ["jibble", "selfie"] {
        let r = rig(true).await;
        r.shared.lock().unwrap().clock_blocked_reason = Some(reason.to_string());
        let err = r.controller.clock(clock_in()).await.unwrap_err();
        assert_eq!(err, blocked_message(reason));
        assert_eq!(r.calls("/api/tracker/clock").await, 0, "{reason}");
    }
}

#[tokio::test]
async fn disconnecting_removes_the_sign_in_and_everything_waiting() {
    let mut r = rig(true).await;
    r.run(0, 60, 5).await;
    r.controller.disconnect().unwrap();
    assert!(r.store.load().is_none());
    assert!(!r.shared.lock().unwrap().signed_in);
    assert_eq!(r.queue.len().unwrap(), (0, 0));
    assert!(r.queue.history_since(0).unwrap().is_empty());
}

#[tokio::test]
async fn over_a_whole_simulated_day_no_clock_request_is_ever_sent_unless_a_person_clicked() {
    let mut r = rig(true).await;
    let hour = 3600;
    // Start, work, a break, back to work, the lock screen, idle, sleep, a failing network, an update notice, signing out and in again.
    r.run(0, hour, 5).await;
    says(&r.server, "break", true).await;
    r.run(hour + 5, hour + 1800, 5).await;
    says(&r.server, "working", true).await;
    r.app(None);
    r.run(2 * hour, 2 * hour + 900, 5).await;
    r.app(Some("chrome"));
    r.fake.idle.store(900, Ordering::SeqCst);
    r.run(3 * hour, 3 * hour + 900, 5).await;
    r.run(6 * hour, 6 * hour + 300, 5).await; // slept for hours
    says_status(&r.server, 503, json!({})).await;
    r.run(7 * hour, 7 * hour + 900, 5).await; // offline
    says_status(&r.server, 426, json!({ "error": "update_required", "minVersion": "9.9.9" })).await;
    r.run(8 * hour, 8 * hour + 300, 5).await;
    says_status(&r.server, 401, json!({})).await;
    r.run(9 * hour, 9 * hour + 60, 5).await;
    Mock::given(method("POST")).and(path("/api/tracker/enroll")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "token": "again", "deviceId": "d" }))).mount(&r.server).await;
    r.controller.enroll("ABCD2345", "PC").await.unwrap();
    says(&r.server, "working", true).await;
    r.run(10 * hour, 10 * hour + 300, 5).await;
    assert!(r.changes.load(Ordering::SeqCst) > 0, "the window was told about changes");
    assert_eq!(r.calls("/api/tracker/clock").await, 0, "nothing the app does by itself ever clocks anyone");
}

#[tokio::test]
async fn a_new_sign_in_never_sends_what_the_previous_person_left_behind() {
    let mut r = rig(true).await;
    r.run(0, 60, 5).await;
    r.app(Some("excel"));
    r.run(65, 120, 5).await;
    down(&r.server).await;
    r.app(Some("chrome"));
    r.run(125, 200, 5).await;
    assert!(r.queue.len().unwrap().0 > 0, "the first person's recording is waiting");
    says_status(&r.server, 401, json!({ "error": "unauthorized" })).await; // the device was revoked
    r.run(205, 500, 5).await; // the retry pauses are over by now
    assert!(!r.shared.lock().unwrap().signed_in);
    Mock::given(method("POST")).and(path("/api/tracker/enroll")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "token": "second", "deviceId": "d2" }))).mount(&r.server).await;
    r.controller.enroll("ABCD2345", "PC").await.unwrap();
    assert_eq!(r.queue.len().unwrap(), (0, 0), "nothing of the first person is kept for the second");
    assert!(r.history().is_empty(), "and it does not show in the second person's captured list");
}

#[tokio::test]
async fn setting_the_computer_clock_back_does_not_stall_polling_or_sampling() {
    let mut r = rig(true).await;
    r.run(0, 120, 5).await;
    let polls = r.calls("/api/tracker/clock-state").await;
    let samples = r.foreground_calls();
    r.run(-7200, -7200 + 90, 5).await; // someone sets the clock back two hours
    assert!(r.calls("/api/tracker/clock-state").await > polls, "it asks ELEVATE again within one interval, not two hours later");
    assert!(r.foreground_calls() > samples + 5, "and keeps sampling");
}

#[tokio::test]
async fn a_big_forward_clock_jump_does_not_wipe_what_is_waiting_to_be_sent() {
    let mut r = rig(true).await;
    r.run(0, 60, 5).await;
    r.app(Some("excel"));
    r.run(65, 120, 5).await;
    down(&r.server).await;
    r.app(Some("chrome"));
    r.run(125, 200, 5).await;
    let waiting = r.queue.len().unwrap().0;
    assert!(waiting > 0, "something is waiting while ELEVATE is down");
    r.run(25 * 3600, 25 * 3600 + 5, 5).await; // the clock jumps a day forward (it may be set back again a minute later)
    assert!(r.queue.len().unwrap().0 >= waiting, "nothing waiting was deleted by the jump");
}

/// Every route answers 503: ELEVATE is down.
async fn down(server: &MockServer) {
    server.reset().await;
    for (verb, route) in [("GET", "/api/tracker/clock-state"), ("POST", "/api/tracker/segments"), ("POST", "/api/tracker/shots/request"), ("POST", "/api/tracker/shots/finalize"), ("POST", "/api/tracker/clock")] {
        Mock::given(method(verb)).and(path(route)).respond_with(ResponseTemplate::new(503).set_body_json(json!({}))).mount(server).await;
    }
}

#[tokio::test]
async fn when_elevate_comes_back_what_is_waiting_is_sent_at_once_not_after_the_long_retry_pause() {
    let mut r = rig(true).await;
    r.run(0, 60, 5).await;
    r.app(Some("excel"));
    r.run(65, 120, 5).await;
    down(&r.server).await;
    // A long outage: the retry pauses have grown by now. Work keeps being recorded and queued.
    for minute in 0..13 {
        r.app(Some(if minute % 2 == 0 { "chrome" } else { "excel" }));
        r.run(125 + minute * 60, 125 + minute * 60 + 55, 5).await;
    }
    r.run(905, 905, 5).await;
    assert!(!r.shared.lock().unwrap().online);
    let queued = r.queue.len().unwrap().0;
    assert!(queued > 0, "the work was kept while offline");

    says(&r.server, "working", true).await; // ELEVATE is back
    r.run(905, 1000, 5).await; // within about a minute and a half
    assert!(r.shared.lock().unwrap().online, "the app noticed within a minute");
    assert_eq!(r.queue.len().unwrap().0, 0, "everything waiting went out as soon as ELEVATE was seen again");
    assert!(r.calls("/api/tracker/segments").await > 0);
}

#[tokio::test]
async fn todays_time_from_elevate_reaches_the_window_with_the_moment_it_arrived() {
    let mut r = rig(true).await;
    let mut body = state_body("working", true);
    body["today"] = json!({ "asOf": "2026-11-23T18:00:00.000Z", "totalMs": 7_200_000, "byWork": [{ "clientId": "c1", "projectId": null, "ms": 7_200_000 }] });
    says_status(&r.server, 200, body).await;
    r.run(0, 5, 5).await;
    let view = r.shared.lock().unwrap().view("1.0.2");
    assert_eq!(view.today.as_ref().map(|t| t.total_ms), Some(7_200_000));
    assert_eq!(view.today_received_ms, Some(T0), "counted from the moment it arrived on this computer, so a wrong computer clock cannot skew it");
}

#[tokio::test]
async fn a_missing_screen_permission_is_shown_in_the_window_and_reported_to_elevate() {
    let mut r = rig(true).await;
    r.fake.allowed.store(false, Ordering::SeqCst);
    r.run(0, 60, 5).await;
    r.app(Some("excel")); // a finished stretch to send
    r.run(65, 130, 5).await;
    assert!(!r.shared.lock().unwrap().view("1.0.3").permissions_ok, "the window can tell the person to allow it");
    let bodies: Vec<Value> = r.server.received_requests().await.unwrap().iter().filter(|q| q.url.path() == "/api/tracker/segments").map(|q| serde_json::from_slice(&q.body).unwrap()).collect();
    assert!(!bodies.is_empty() && bodies.iter().all(|b| b["permissionsOk"] == json!(false)), "ELEVATE's Devices page can list the computer as lacking permission");
    r.fake.allowed.store(true, Ordering::SeqCst);
    r.run(135, 200, 5).await;
    assert!(r.shared.lock().unwrap().view("1.0.3").permissions_ok, "allowing it clears the notice");
}

/// A working state with the header block ELEVATE sends: a shift that finishes 60 minutes after the server's "now".
fn state_with_header(state: &str, extra_windows: Value) -> Value {
    let mut body = state_body(state, true);
    body["header"] = json!({
        "serverNowMs": T0, "zone": "America/Phoenix", "sessionStartMs": T0 - 600_000, "breakDoneMs": 0, "breakStartMs": null,
        "breakPlannedMinutes": null, "breakGrace": true,
        "shift": { "startMs": T0 - 3_600_000, "finishMs": T0 + 3_600_000, "scheduledMinutes": 120, "countFromMs": T0 - 600_000 },
        "extraWindows": extra_windows
    });
    body
}

#[tokio::test]
async fn the_header_from_elevate_reaches_the_window() {
    let mut r = rig(true).await;
    says_status(&r.server, 200, state_with_header("working", json!([]))).await;
    r.run(0, 5, 5).await;
    let view = serde_json::to_value(r.shared.lock().unwrap().view("1.1.0")).unwrap();
    assert_eq!(view["header"]["zone"], "America/Phoenix");
    assert_eq!(view["header"]["shift"]["finishMs"], T0 + 3_600_000);
    assert_eq!(view["askClockOut"], false);
}

#[tokio::test]
async fn a_tray_clock_out_before_the_finish_asks_first_and_after_it_does_not() {
    let mut r = rig(true).await;
    says_status(&r.server, 200, state_with_header("working", json!([]))).await;
    r.run(0, 0, 1).await;
    assert!(r.controller.ask_before_clock_out(T0), "an hour early");
    assert!(r.shared.lock().unwrap().view("1.1.0").ask_clock_out);
    r.controller.keep_working();
    assert!(!r.shared.lock().unwrap().view("1.1.0").ask_clock_out);
    // The minutes pass on this computer: at the finish there is nothing left to ask.
    assert!(!r.controller.ask_before_clock_out(T0 + 3_600_000));
}

#[tokio::test]
async fn approved_extra_hours_or_no_shift_never_ask() {
    let mut r = rig(true).await;
    says_status(&r.server, 200, state_with_header("working", json!([{ "startMs": T0 - 60_000, "endMs": T0 + 600_000 }]))).await;
    r.run(0, 0, 1).await;
    assert!(!r.controller.ask_before_clock_out(T0));
    says_status(&r.server, 200, state_body("working", true)).await;
    r.poll_now.store(true, Ordering::SeqCst);
    r.run(1, 1, 1).await;
    assert!(!r.controller.ask_before_clock_out(T0), "an older ELEVATE sends no header");
}

#[tokio::test]
async fn clocking_out_closes_the_question() {
    let mut r = rig(true).await;
    says_status(&r.server, 200, state_with_header("working", json!([]))).await;
    r.run(0, 0, 1).await;
    assert!(r.controller.ask_before_clock_out(T0));
    r.controller.clock(ClockAction::ClockOut).await.unwrap();
    assert!(!r.shared.lock().unwrap().view("1.1.0").ask_clock_out);
}

#[tokio::test]
async fn the_breaks_elevate_offers_reach_the_window() {
    let mut r = rig(true).await;
    let mut body = state_body("working", true);
    body["breakChoices"] = json!([{ "minutes": 15, "allowedMinutes": 10, "resumes": true }]);
    says_status(&r.server, 200, body).await;
    r.run(0, 5, 5).await;
    let view = serde_json::to_value(r.shared.lock().unwrap().view("1.0.4")).unwrap();
    assert_eq!(view["breakChoices"], json!([{ "minutes": 15, "allowedMinutes": 10, "resumes": true }]));
}
