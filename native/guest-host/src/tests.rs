use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use cloud::{Active, Api};
use config::{Route, State};
use keys::{LEGACY_CONNECTOR, SHARED_PROJECT, Secrets};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    io::BufRead,
    path::Path,
    process::{Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;

const ZONE: &str = "11111111111111111111111111111111";
const ACCOUNT: &str = "22222222222222222222222222222222";
const API_TOKEN: &str = "fixture-api-token";
const PUSARAN: &str = "pusaran-guest.example.org";

#[derive(Default)]
struct TestKeys(Mutex<HashMap<String, String>>);
impl Secrets for TestKeys {
    fn get(&self, p: &str, profile: &str, key: &str) -> Result<Option<String>> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .get(&format!("{p}/{profile}/{key}"))
            .cloned())
    }
    fn set(&self, p: &str, profile: &str, key: &str, v: &str) -> Result<()> {
        self.0
            .lock()
            .unwrap()
            .insert(format!("{p}/{profile}/{key}"), v.into());
        Ok(())
    }
}

#[derive(Default)]
struct Remote {
    tunnels: HashMap<String, Value>,
    configs: HashMap<String, Value>,
    dns: HashMap<String, Value>,
    writes: Vec<(String, String)>,
    fail_after: Option<&'static str>,
    deny: Option<&'static str>,
}
fn info(name: &str, id: &str) -> Value {
    json!({"id":id,"account_tag":ACCOUNT,"name":name,"remote_config":true,"tun_type":"cfd_tunnel","deleted_at":null,"status":"inactive","connections":[]})
}
fn token(id: &str) -> String {
    STANDARD.encode(json!({"a":ACCOUNT,"t":id,"s":STANDARD.encode([42;32])}).to_string())
}
impl Remote {
    fn handle(&mut self, method: &str, url: &str, body: Value) -> (u16, Value) {
        let (path, qs) = url.split_once('?').unwrap_or((url, ""));
        let val = |name: &str| {
            qs.split('&')
                .filter_map(|s| s.split_once('='))
                .find(|(k, _)| *k == name)
                .map(|(_, v)| v)
                .unwrap_or("")
        };
        if self.deny.is_some_and(|p| path.contains(p)) {
            return (403, json!({"errors":[{"message":API_TOKEN}]}));
        }
        if method != "GET" {
            self.writes.push((method.into(), path.into()));
        }
        let parts = path.trim_matches('/').split('/').collect::<Vec<_>>();
        let value = match (method, parts.as_slice()) {
            ("GET", ["zones"]) if val("name") == "example.org" => {
                json!([{"id":ZONE,"name":"example.org","status":"active","account":{"id":ACCOUNT}}])
            }
            ("GET", ["zones"]) => json!([]),
            ("GET", ["zones", ZONE, "dns_records"]) => {
                json!(self.dns.get(val("name")).into_iter().collect::<Vec<_>>())
            }
            ("POST", ["zones", ZONE, "dns_records"]) => {
                let name = body["name"].as_str().unwrap().to_owned();
                if self.dns.contains_key(&name) {
                    return (409, Value::Null);
                }
                self.dns.insert(name, body.clone());
                body
            }
            ("GET", ["accounts", ACCOUNT, "cfd_tunnel"]) => json!(
                self.tunnels
                    .values()
                    .filter(|x| x["name"] == val("name"))
                    .collect::<Vec<_>>()
            ),
            ("POST", ["accounts", ACCOUNT, "cfd_tunnel"]) => {
                assert_eq!(body["config_src"], "cloudflare");
                let id = Uuid::new_v4().to_string();
                let v = info(body["name"].as_str().unwrap(), &id);
                self.tunnels.insert(id, v.clone());
                v
            }
            ("GET", ["accounts", ACCOUNT, "cfd_tunnel", id]) => {
                self.tunnels.get(*id).unwrap().clone()
            }
            ("GET", ["accounts", ACCOUNT, "cfd_tunnel", id, "token"]) => json!(token(id)),
            ("GET", ["accounts", ACCOUNT, "cfd_tunnel", id, "configurations"]) => {
                json!({"config":self.configs.get(*id)})
            }
            ("PUT", ["accounts", ACCOUNT, "cfd_tunnel", id, "configurations"]) => {
                self.configs.insert(id.to_string(), body["config"].clone());
                body
            }
            _ => panic!("Unexpected fixture request: {method} {url}"),
        };
        if method != "GET" && self.fail_after.is_some_and(|p| path.ends_with(p)) {
            self.fail_after = None;
            return (
                503,
                json!({"success":false,"errors":[{"message":API_TOKEN}]}),
            );
        }
        (200, json!({"success":true,"result":value}))
    }
}

struct Fixture {
    base: String,
    data: Arc<Mutex<Remote>>,
    keys: TestKeys,
    stop: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
}
impl Fixture {
    fn new() -> Self {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        let data = Arc::new(Mutex::new(Remote::default()));
        let stop = Arc::new(AtomicBool::new(false));
        let remote = data.clone();
        let done = stop.clone();
        let worker = thread::spawn(move || {
            while !done.load(Ordering::Acquire) {
                let Some(mut req) = server.recv_timeout(Duration::from_millis(30)).unwrap() else {
                    continue;
                };
                assert!(req.headers().iter().any(|h| h.field.equiv("Authorization")
                    && h.value.as_str() == "Bearer fixture-api-token"));
                let mut bytes = Vec::new();
                req.as_reader().read_to_end(&mut bytes).unwrap();
                let body = if bytes.is_empty() {
                    Value::Null
                } else {
                    serde_json::from_slice(&bytes).unwrap()
                };
                let (code, reply) =
                    remote
                        .lock()
                        .unwrap()
                        .handle(req.method().as_str(), req.url(), body);
                req.respond(
                    tiny_http::Response::from_string(reply.to_string()).with_status_code(code),
                )
                .unwrap();
            }
        });
        let keys = TestKeys::default();
        keys.set(SHARED_PROJECT, "dns", "CF_API_TOKEN", API_TOKEN)
            .unwrap();
        Self {
            base,
            data,
            keys,
            stop,
            worker: Some(worker),
        }
    }
    fn save(&self, dir: &Path, host: &str) -> Result<()> {
        setup::configure(
            dir,
            setup::Input {
                hostname: host.into(),
                ..Default::default()
            },
            &self.keys,
            &self.base,
        )
    }
    fn legacy(&self, dir: &Path) -> (String, Vec<u8>) {
        let raw =
            format!("{{ \"port\": 43771, \"origin\": \"https://{PUSARAN}\" }}\n").into_bytes();
        fs::write(dir.join("guest-ingress.json"), &raw).unwrap();
        let id = Uuid::new_v4().to_string();
        self.keys
            .set(LEGACY_CONNECTOR, "default", "TUNNEL_TOKEN", &token(&id))
            .unwrap();
        let mut data = self.data.lock().unwrap();
        let mut tunnel = info("pusaran-guest", &id);
        tunnel["status"] = json!("healthy");
        data.tunnels.insert(id.clone(), tunnel);
        data.dns.insert(PUSARAN.into(),json!({"name":PUSARAN,"type":"CNAME","proxied":true,"content":format!("{id}.cfargotunnel.com")}));
        data.configs.insert(id.clone(),json!({"ingress":[{"hostname":PUSARAN,"path":"^/(guest$|assets/|api/guest/)","service":"http://127.0.0.1:43771","originRequest":{}},{"service":"http_status:404"}],"warp-routing":{"enabled":false}}));
        (id, raw)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        self.worker.take().unwrap().join().unwrap();
    }
}

#[test]
fn host_validation_and_keyring_scope() {
    assert_eq!(
        config::hostname("Team.Example.ORG.").unwrap(),
        "team.example.org"
    );
    for bad in [
        "localhost",
        "x.localhost",
        "127.0.0.1",
        "*.example.org",
        "api.example.org:9",
        "a/b.org",
        "-bad.org",
        "x..org",
        "a.org..",
        "a.123",
        "https://team.example.org",
        "ü.example.org",
    ] {
        assert!(config::hostname(bad).is_err(), "{bad}");
    }
    let f = Fixture::new();
    let d = tempfile::tempdir().unwrap();
    assert_eq!(
        setup::configure(
            d.path(),
            setup::Input {
                hostname: "a.example.org".into(),
                credential_project: Some("../x".into()),
                api_token: None
            },
            &f.keys,
            &f.base
        )
        .unwrap_err()
        .0,
        "invalid_project"
    );
    f.keys.0.lock().unwrap().clear();
    assert_eq!(
        f.save(d.path(), "a.example.org").unwrap_err(),
        Error::MISSING
    );
    setup::configure(
        d.path(),
        setup::Input {
            hostname: "a.example.org".into(),
            credential_project: None,
            api_token: Some(API_TOKEN.into()),
        },
        &f.keys,
        &f.base,
    )
    .unwrap();
    let state = State::load(d.path()).unwrap();
    let m = &state.catalog.hosts[0];
    assert!(m.tunnel.name.starts_with("t3-guest-"));
    assert_eq!(m.credential_project, m.tunnel.name);
    assert_eq!(f.keys.api(&m.credential_project).unwrap(), API_TOKEN);
    let serialized = fs::read_to_string(d.path().join("guest-hosts.json")).unwrap();
    assert!(!serialized.contains(API_TOKEN));
    assert!(!serialized.contains(&token(&m.tunnel.id.to_string())));
}

#[test]
fn read_only_adoption_and_two_independent_new_hosts() {
    let f = Fixture::new();
    let d = tempfile::tempdir().unwrap();
    let (id, raw) = f.legacy(d.path());
    let share = d.path().join("redeemed-share.fixture");
    fs::write(&share, b"already redeemed").unwrap();
    let api = Api::new(&f.base, API_TOKEN).unwrap();
    let r = Route::new(PUSARAN, 43771);
    assert!(matches!(
        setup::verify_adoption(&api, &f.keys, &r).unwrap().1,
        Active::Connected
    ));
    f.save(d.path(), PUSARAN).unwrap();
    assert!(f.data.lock().unwrap().writes.is_empty());
    f.save(d.path(), "a.example.org").unwrap();
    f.save(d.path(), "b.example.org").unwrap();
    let writes = f.data.lock().unwrap().writes.len();
    f.save(d.path(), "a.example.org").unwrap();
    let remote = f.data.lock().unwrap();
    assert_eq!(remote.writes.len(), writes);
    assert_eq!(remote.tunnels.len(), 3);
    assert_eq!(remote.dns.len(), 3);
    let state = State::load(d.path()).unwrap();
    let s = summary(Some(&state), None);
    assert_eq!(s["hostname"], PUSARAN);
    assert_eq!(s["hosts"].as_array().unwrap().len(), 3);
    let mut ports = state
        .routes()
        .into_iter()
        .map(|r| r.port)
        .collect::<Vec<_>>();
    ports.sort();
    ports.dedup();
    assert_eq!(ports.len(), 3);
    for m in &state.catalog.hosts {
        let config = &remote.configs[&m.tunnel.id.to_string()];
        assert_eq!(config["ingress"][0]["hostname"], m.route.host());
        assert_eq!(
            config["ingress"][0]["service"],
            format!("http://127.0.0.1:{}", m.route.port)
        );
        assert_eq!(config["ingress"][1], json!({"service":"http_status:404"}));
    }
    assert_eq!(state.catalog.hosts[0].tunnel.id.to_string(), id);
    assert_eq!(fs::read(d.path().join("guest-ingress.json")).unwrap(), raw);
    assert_eq!(fs::read(share).unwrap(), b"already redeemed");
}

#[test]
fn conflicting_dns_permission_and_setup_lock_preserve_previous_host() {
    let f = Fixture::new();
    let d = tempfile::tempdir().unwrap();
    f.save(d.path(), "a.example.org").unwrap();
    let old = fs::read(d.path().join("guest-hosts.json")).unwrap();
    let writes = f.data.lock().unwrap().writes.len();
    let held = config::lock(d.path().join("guest-hosts.lock")).unwrap();
    assert_eq!(f.save(d.path(), "b.example.org").unwrap_err().0, "busy");
    drop(held);
    f.data.lock().unwrap().dns.insert(
        "b.example.org".into(),
        json!({"name":"b.example.org","type":"A","content":"192.0.2.1"}),
    );
    assert_eq!(
        f.save(d.path(), "b.example.org").unwrap_err(),
        Error::COLLISION
    );
    f.data.lock().unwrap().deny = Some("/zones");
    assert_eq!(
        f.save(d.path(), "b.example.org").unwrap_err(),
        Error::PERMISSION
    );
    assert_eq!(f.data.lock().unwrap().writes.len(), writes);
    assert_eq!(fs::read(d.path().join("guest-hosts.json")).unwrap(), old);
    assert_eq!(
        summary(
            Some(&State::load(d.path()).unwrap()),
            Some(Error::PERMISSION)
        )["hostname"],
        "a.example.org"
    );
}

#[test]
fn lost_dns_response_and_configuration_response_resume_owned_tunnel() {
    for stage in ["dns_records", "configurations"] {
        let f = Fixture::new();
        let d = tempfile::tempdir().unwrap();
        f.data.lock().unwrap().fail_after = Some(stage);
        assert!(f.save(d.path(), "a.example.org").is_err());
        let state = State::load(d.path()).unwrap();
        assert!(state.routes().is_empty());
        let p = &state.catalog.pending[0];
        let (port, id, name) = (p.route.port, p.tunnel.as_ref().unwrap().id, p.name.clone());
        f.save(d.path(), "a.example.org").unwrap();
        let state = State::load(d.path()).unwrap();
        let m = &state.catalog.hosts[0];
        assert_eq!(
            (m.route.port, m.tunnel.id, &m.tunnel.name),
            (port, id, &name)
        );
        assert!(state.catalog.pending.is_empty());
        let remote = f.data.lock().unwrap();
        assert_eq!(remote.tunnels.len(), 1);
        assert_eq!(
            remote
                .writes
                .iter()
                .filter(|(_, p)| p.ends_with("dns_records"))
                .count(),
            1
        );
        assert_eq!(
            remote
                .writes
                .iter()
                .filter(|(_, p)| p.ends_with("configurations"))
                .count(),
            1
        );
    }
}

#[test]
fn uncertain_tunnel_creation_never_adopts_by_name() {
    let f = Fixture::new();
    let d = tempfile::tempdir().unwrap();
    f.data.lock().unwrap().fail_after = Some("cfd_tunnel");
    assert!(f.save(d.path(), "a.example.org").is_err());
    let unused = State::load(d.path()).unwrap().catalog.pending[0]
        .name
        .clone();
    f.save(d.path(), "a.example.org").unwrap();
    let state = State::load(d.path()).unwrap();
    let remote = f.data.lock().unwrap();
    assert_ne!(unused, state.catalog.hosts[0].tunnel.name);
    assert_eq!(remote.tunnels.len(), 2);
    let old = remote
        .tunnels
        .values()
        .find(|t| t["name"] == unused)
        .unwrap()["id"]
        .as_str()
        .unwrap();
    assert!(!remote.configs.contains_key(old));
    assert_eq!(remote.dns.len(), 1);
}

#[test]
fn unsafe_adoption_refuses_without_remote_writes() {
    let f = Fixture::new();
    let d = tempfile::tempdir().unwrap();
    let (id, raw) = f.legacy(d.path());
    f.data.lock().unwrap().configs.get_mut(&id).unwrap()["ingress"][0]["service"] =
        json!("http://127.0.0.1:3773");
    assert_eq!(f.save(d.path(), PUSARAN).unwrap_err(), Error::INGRESS);
    assert_eq!(fs::read(d.path().join("guest-ingress.json")).unwrap(), raw);
    assert!(f.data.lock().unwrap().writes.is_empty());
    assert!(!d.path().join("guest-hosts.json").exists());
}

#[test]
fn fixture_process() {
    let Some(mode) = std::env::var_os("T3_TEST_GUEST_PROCESS") else {
        return;
    };
    let dir = PathBuf::from(std::env::var_os("T3_TEST_GUEST_DIR").unwrap());
    let ready = dir.join("registered.pid");
    if mode == "supervisor" {
        let mut command = fixture_command(&dir, "connector");
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let result = connector::supervise(
            command,
            &connector::lease(io::stdin()).unwrap(),
            &ready,
            false,
        );
        std::process::exit(if result.is_ok() { 0 } else { 7 });
    }
    if mode == "desktop" {
        let mut helper = fixture_command(&dir, "supervisor").spawn().unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        while !dir.join("register").exists() {
            assert!(helper.try_wait().unwrap().is_none() && Instant::now() < deadline);
            thread::sleep(Duration::from_millis(10));
        }
        std::process::exit(0);
    }
    let pid = std::process::id().to_string();
    let _guard = config::lock(dir.join("alive.lock")).unwrap();
    fs::write(dir.join("started"), pid.as_bytes()).unwrap();
    let deadline = Instant::now() + Duration::from_secs(25);
    while !dir.join("register").exists() {
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(10));
    }
    fs::write(ready, pid).unwrap();
    while !dir.join("exit").exists() {
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(15));
    }
    std::process::exit(0);
}
fn fixture_command(dir: &Path, mode: &str) -> Command {
    let mut cmd = Command::new(env::current_exe().unwrap());
    cmd.args(["--exact", "tests::fixture_process", "--nocapture"])
        .env("T3_TEST_GUEST_PROCESS", mode)
        .env("T3_TEST_GUEST_DIR", dir);
    cmd
}

#[test]
#[cfg(any(windows, target_os = "linux"))]
fn parent_loss_reaps_even_with_stdin_writer_open() {
    let d = tempfile::tempdir().unwrap();
    let dir = d.path();
    let mut desktop = fixture_command(dir, "desktop")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let _open_writer = desktop.stdin.take().unwrap();
    let deadline = Instant::now() + Duration::from_secs(12);
    while !dir.join("started").exists() {
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(10));
    }
    assert!(config::lock(dir.join("alive.lock")).is_err());
    fs::write(dir.join("register"), b"").unwrap();
    assert!(desktop.wait().unwrap().success());
    while config::lock(dir.join("alive.lock")).is_err() {
        assert!(
            Instant::now() < deadline,
            "connector outlived desktop while stdin writer was held"
        );
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
#[cfg(any(windows, target_os = "linux"))]
fn supervision_reports_registration_and_reaps_on_eof_crash_or_child_exit() {
    for end in ["eof", "kill", "exit"] {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path();
        let mut supervisor = fixture_command(dir, "supervisor")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let out = supervisor.stdout.take().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        thread::spawn(move || {
            for line in io::BufReader::new(out)
                .lines()
                .map_while(std::result::Result::ok)
            {
                if line.contains("{\"ready\":true}") {
                    let _ = tx.send(());
                }
            }
        });
        let deadline = Instant::now() + Duration::from_secs(12);
        while !dir.join("started").exists() {
            assert!(Instant::now() < deadline, "connector never started");
            thread::sleep(Duration::from_millis(10));
        }
        assert!(
            config::lock(dir.join("alive.lock")).is_err(),
            "fixture must hold lock"
        );
        assert!(
            rx.recv_timeout(Duration::from_millis(200)).is_err(),
            "ready before registration"
        );
        fs::write(dir.join("register"), b"").unwrap();
        rx.recv_timeout(Duration::from_secs(4)).unwrap();
        match end {
            "eof" => drop(supervisor.stdin.take()),
            "kill" => supervisor.kill().unwrap(),
            _ => fs::write(dir.join("exit"), b"").unwrap(),
        }
        loop {
            if let Some(exit) = supervisor.try_wait().unwrap() {
                if end == "eof" {
                    assert!(exit.success(), "{exit}");
                } else {
                    assert!(!exit.success());
                }
                break;
            }
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(10));
        }
        while config::lock(dir.join("alive.lock")).is_err() {
            assert!(Instant::now() < deadline, "orphan connector");
            thread::sleep(Duration::from_millis(10));
        }
        assert!(rx.try_recv().is_err());
    }
}
