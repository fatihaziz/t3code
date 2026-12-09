mod cloud;
mod config;
mod connector;
mod keys;
mod setup;
#[cfg(test)]
mod tests;

use config::State;
use serde_json::{Value, json};
use std::{
    env,
    io::{self, Read},
    path::PathBuf,
    process::ExitCode,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Error(&'static str, &'static str);
pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    const IO: Self = Self(
        "local_io",
        "The local guest host files could not be accessed.",
    );
    const STATE: Self = Self(
        "invalid_state",
        "The saved guest host configuration is invalid or missing.",
    );
    const KEYRING: Self = Self(
        "keyring_unavailable",
        "The OS credential store could not be accessed.",
    );
    const MISSING: Self = Self(
        "missing_credentials",
        "The required credential is missing from the OS credential store.",
    );
    const CLOUD: Self = Self(
        "cloud_error",
        "Cloudflare did not complete the request. Check the account, zone and token permissions, then retry.",
    );
    const PERMISSION: Self = Self(
        "permission_denied",
        "Cloudflare denied access. Check Zone Read, DNS Edit and Cloudflare Tunnel Edit for the selected zone and account.",
    );
    const COLLISION: Self = Self(
        "resource_collision",
        "An existing DNS record or Cloudflare resource could not be matched to this guest host.",
    );
    const INGRESS: Self = Self(
        "ingress_mismatch",
        "The tunnel configuration does not match the dedicated guest listener.",
    );
    const IDENTITY: Self = Self(
        "identity_mismatch",
        "The named tunnel and its connector credential could not be matched.",
    );
    const BINARY: Self = Self(
        "connector_unavailable",
        "The trusted cloudflared executable could not be started.",
    );
    const CUSTODY: Self = Self(
        "connector_custody",
        "The operating system could not guarantee connector cleanup.",
    );
    const ARGS: Self = Self("invalid_input", "Invalid guest host command or input.");
}
impl From<io::Error> for Error {
    fn from(_: io::Error) -> Self {
        Self::IO
    }
}

fn summary(state: Option<&State>, error: Option<Error>) -> Value {
    let hosts: Vec<_> = state
        .into_iter()
        .flat_map(State::routes)
        .map(|r| json!({"hostname":r.host(),"port":r.port}))
        .collect();
    let mut value = json!({"configured":!hosts.is_empty(),"hostname":hosts.first().map(|h|&h["hostname"]),
        "port":hosts.first().map(|h|&h["port"]),"hosts":hosts});
    if let Some(Error(code, msg)) = error {
        value["errorCode"] = json!(code);
        value["message"] = json!(msg);
    }
    value
}

fn input() -> Result<setup::Input> {
    let mut bytes = Vec::new();
    io::stdin().lock().take(16_385).read_to_end(&mut bytes)?;
    if bytes.len() > 16_384 {
        return Err(Error::ARGS);
    }
    serde_json::from_slice(&bytes).map_err(|_| Error::ARGS)
}

fn main() -> ExitCode {
    let mut args = env::args_os().skip(1);
    let action = args
        .next()
        .and_then(|s| s.into_string().ok())
        .unwrap_or_default();
    let mut home = None;
    let mut host = None;
    let mut executable = None;
    let mut invalid = false;
    while let Some(key) = args.next() {
        let Some(value) = args.next() else {
            invalid = true;
            break;
        };
        match key.to_str() {
            Some("--home") if home.is_none() => home = Some(PathBuf::from(value)),
            Some("--hostname") if action == "run" && host.is_none() => {
                host = value.into_string().ok()
            }
            Some("--cloudflared") if action == "run" && executable.is_none() => {
                executable = Some(PathBuf::from(value))
            }
            _ => {
                invalid = true;
                break;
            }
        }
    }
    let dir = home
        .as_ref()
        .filter(|p| p.is_absolute())
        .map(|p| p.join("userdata"));
    let operation = || -> Result<()> {
        let dir = dir.as_deref().filter(|_| !invalid).ok_or(Error::ARGS)?;
        match action.as_str() {
            "status" => Ok(()),
            "configure" => setup::configure(dir, input()?, &keys::OsKeys, cloud::ENDPOINT),
            "run" => {
                let hostname = config::hostname(host.as_deref().ok_or(Error::ARGS)?)?;
                connector::run(
                    home.as_deref().unwrap(),
                    &hostname,
                    executable.as_deref(),
                    &connector::lease(io::stdin())?,
                )
            }
            _ => Err(Error::ARGS),
        }
    };
    let mut error = operation().err();
    if action == "run" {
        if let Some(Error(_, msg)) = error {
            eprintln!("{msg}");
        }
    } else {
        let result = dir.as_deref().map(State::load).transpose();
        let state = match result {
            Ok(v) => v,
            Err(e) => {
                error.get_or_insert(e);
                dir.as_deref().and_then(|p| State::legacy_only(p).ok())
            }
        };
        println!("{}", summary(state.as_ref(), error));
    }
    if error.is_some() {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}
