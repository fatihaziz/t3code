use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::Path,
    process::{Command, Stdio},
};

fn invoke(home: &Path, action: &str, input: Option<Value>) -> (bool, Value) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_t3-guest-host"))
        .arg(action)
        .arg("--home")
        .arg(home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    if let Some(body) = input {
        child
            .stdin
            .take()
            .unwrap()
            .write_all(body.to_string().as_bytes())
            .unwrap();
    }
    let output = child.wait_with_output().unwrap();
    assert!(output.stderr.is_empty());
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert_eq!(stdout.lines().count(), 1);
    assert!(!stdout.contains("fixture-private-value"));
    (
        output.status.success(),
        serde_json::from_str(&stdout).unwrap(),
    )
}

#[test]
fn executable_reports_saved_hosts_and_redacts_configure_failures() {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join("userdata");
    let empty = invoke(home.path(), "status", None);
    assert_eq!(
        empty,
        (
            true,
            json!({"configured":false,"hostname":null,"port":null,"hosts":[]})
        )
    );
    assert!(!dir.exists());
    fs::create_dir(&dir).unwrap();
    let legacy = br#"{"origin":"https://guests.example.org","port":43771}"#;
    fs::write(dir.join("guest-ingress.json"), legacy).unwrap();
    let (ok, status) = invoke(home.path(), "status", None);
    assert!(ok);
    assert_eq!(
        status["hosts"],
        json!([{"hostname":"guests.example.org","port":43771}])
    );
    let (ok, failure) = invoke(
        home.path(),
        "configure",
        Some(json!({"hostname":"https://bad/","apiToken":"fixture-private-value"})),
    );
    assert!(!ok);
    assert_eq!(failure["errorCode"], "invalid_hostname");
    assert_eq!(failure["hosts"], status["hosts"]);
    fs::write(dir.join("guest-hosts.json"), b"invalid").unwrap();
    let (ok, damaged) = invoke(home.path(), "status", None);
    assert!(!ok);
    assert_eq!(damaged["errorCode"], "invalid_state");
    assert_eq!(damaged["hosts"], status["hosts"]);
    assert_eq!(fs::read(dir.join("guest-ingress.json")).unwrap(), legacy);
}
