use crate::{
    Error, Result,
    cloud::{Active, Api, ENDPOINT},
    config::{self, State, Tunnel},
    keys::{OsKeys, SHARED_PROJECT, Secrets},
    setup,
};
use std::{
    env, fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::mpsc::{self, Receiver, RecvTimeoutError},
    thread,
    time::Duration,
};

const TICK: Duration = Duration::from_millis(100);

fn announce(announced: &mut bool) -> Result<()> {
    if !*announced {
        let mut out = io::stdout().lock();
        out.write_all(b"{\"ready\":true}\n")?;
        out.flush()?;
        *announced = true;
    }
    Ok(())
}

pub fn resolve(home: &Path, explicit: Option<&Path>) -> Result<PathBuf> {
    let exe = if cfg!(windows) {
        "cloudflared.exe"
    } else {
        "cloudflared"
    };
    let mut paths = Vec::new();
    if let Some(path) = explicit {
        if !path.is_absolute() || path.file_name().and_then(|s| s.to_str()) != Some(exe) {
            return Err(Error::BINARY);
        }
        paths.push(path.to_owned());
    } else {
        if let Some(dir) = env::current_exe()?.parent() {
            paths.push(dir.join(exe));
        }
        paths.push(home.join("bin").join(exe));
        #[cfg(windows)]
        for key in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(dir) = env::var_os(key) {
                paths.push(PathBuf::from(dir).join("cloudflared").join(exe));
            }
        }
        #[cfg(unix)]
        for dir in ["/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"] {
            paths.push(Path::new(dir).join(exe));
        }
    }
    paths
        .into_iter()
        .find(|p| p.is_absolute() && p.is_file())
        .and_then(|p| fs::canonicalize(p).ok())
        .ok_or(Error::BINARY)
}

pub fn lease(input: impl Read + Send + 'static) -> Result<Receiver<()>> {
    let (tx, rx) = mpsc::channel();
    watch_parent(tx.clone())?;
    thread::spawn(move || {
        let _ = io::copy(&mut { input }, &mut io::sink());
        let _ = tx.send(());
    });
    Ok(rx)
}

#[cfg(windows)]
fn watch_parent(done: mpsc::Sender<()>) -> Result<()> {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::{ERROR_INVALID_PARAMETER, FILETIME, GetLastError, INVALID_HANDLE_VALUE},
        System::{Diagnostics::ToolHelp::*, Threading::*},
    };
    unsafe {
        let raw = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if raw == INVALID_HANDLE_VALUE {
            return Err(Error::CUSTODY);
        }
        let snapshot = OwnedHandle::from_raw_handle(raw);
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut next = Process32FirstW(snapshot.as_raw_handle(), &mut entry);
        while next != 0 && entry.th32ProcessID != std::process::id() {
            next = Process32NextW(snapshot.as_raw_handle(), &mut entry);
        }
        if next == 0 {
            return Err(Error::CUSTODY);
        }
        let parent = OpenProcess(
            PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
            0,
            entry.th32ParentProcessID,
        );
        if parent.is_null() {
            if GetLastError() != ERROR_INVALID_PARAMETER {
                return Err(Error::CUSTODY);
            }
            let _ = done.send(());
            return Ok(());
        }
        let parent = OwnedHandle::from_raw_handle(parent);
        let created = |process| {
            let mut birth = FILETIME::default();
            let mut exit = FILETIME::default();
            let mut kernel = FILETIME::default();
            let mut user = FILETIME::default();
            if GetProcessTimes(process, &mut birth, &mut exit, &mut kernel, &mut user) == 0 {
                return Err(Error::CUSTODY);
            }
            Ok((birth.dwHighDateTime, birth.dwLowDateTime))
        };
        if created(parent.as_raw_handle())? > created(GetCurrentProcess())? {
            let _ = done.send(());
        } else {
            thread::spawn(move || {
                WaitForSingleObject(parent.as_raw_handle(), INFINITE);
                let _ = done.send(());
            });
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn watch_parent(done: mpsc::Sender<()>) -> Result<()> {
    let parent = unsafe { libc::getppid() };
    thread::spawn(move || {
        while parent != 1 && unsafe { libc::getppid() } == parent {
            thread::sleep(TICK);
        }
        let _ = done.send(());
    });
    Ok(())
}

#[cfg(not(any(windows, target_os = "linux")))]
fn watch_parent(_: mpsc::Sender<()>) -> Result<()> {
    Err(Error(
        "unsupported_platform",
        "Managed guest connectors are unavailable on this platform.",
    ))
}

fn closed(lease: &Receiver<()>, timeout: Duration) -> bool {
    !matches!(lease.recv_timeout(timeout), Err(RecvTimeoutError::Timeout))
}

// A slow Cloudflare response cannot keep a dead desktop's helper alive.
fn while_open<T: Send + 'static>(
    lease: &Receiver<()>,
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<Option<T>> {
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(work());
    });
    loop {
        if closed(lease, TICK) {
            return Ok(None);
        }
        match rx.try_recv() {
            Ok(result) => return result.map(Some),
            Err(mpsc::TryRecvError::Disconnected) => return Err(Error::CLOUD),
            Err(mpsc::TryRecvError::Empty) => (),
        }
    }
}

pub fn run(home: &Path, host: &str, explicit: Option<&Path>, lease: &Receiver<()>) -> Result<()> {
    let dir = home.join("userdata");
    let state = State::load(&dir)?;
    let route = state
        .routes()
        .into_iter()
        .find(|r| r.host() == host)
        .cloned()
        .ok_or(Error::STATE)?;
    let _lock = config::lock(dir.join(format!("guest-host-run-{}.lock", route.port)))?;
    let saved = state.catalog.hosts.iter().find(|m| m.route.host() == host);
    let mut announced = false;
    let token = match saved {
        Some(m) if !m.adopted => setup::managed_token(&OsKeys, m)?,
        _ => {
            let project = saved
                .map(|m| m.credential_project.as_str())
                .unwrap_or(SHARED_PROJECT);
            let api_token = OsKeys.api(project)?;
            let mut observed: Option<Tunnel> = None;
            loop {
                let route = route.clone();
                let api_token = api_token.clone();
                let known = observed.take();
                let result = while_open(lease, move || {
                    let api = Api::new(ENDPOINT, &api_token)?;
                    if let Some(tunnel) = known
                        && api.info(&tunnel)? == Active::Connected
                    {
                        return Ok((tunnel, None));
                    }
                    let (tunnel, active, token) = setup::verify_adoption(&api, &OsKeys, &route)?;
                    Ok((tunnel, (active == Active::Offline).then_some(token)))
                })?;
                match result {
                    None => return Ok(()),
                    Some((_, Some(token))) => break token,
                    Some((tunnel, None)) => {
                        observed = Some(tunnel);
                        announce(&mut announced)?;
                        if closed(lease, Duration::from_secs(20)) {
                            return Ok(());
                        }
                    }
                }
            }
        }
    };
    if closed(lease, Duration::ZERO) {
        return Ok(());
    }
    let executable = resolve(home, explicit)?;
    let mut command = Command::new(executable);
    let ready_dir = tempfile::Builder::new()
        .prefix("guest-connector-")
        .tempdir_in(&dir)?;
    let pidfile = ready_dir.path().join("registered.pid");
    let empty_config = if cfg!(windows) { "NUL" } else { "/dev/null" };
    command
        .args([
            "tunnel",
            "--config",
            empty_config,
            "--no-autoupdate",
            "--pidfile",
        ])
        .arg(&pidfile)
        .arg("run")
        .env_clear();
    for name in [
        "SystemRoot",
        "WINDIR",
        "ProgramData",
        "TEMP",
        "TMP",
        "HOME",
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
    ] {
        if let Some(value) = env::var_os(name) {
            command.env(name, value);
        }
    }
    command
        .env("TUNNEL_TOKEN", token)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    supervise(command, lease, &pidfile, announced)
}

struct Reap(Child);
impl Drop for Reap {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

pub fn supervise(
    mut command: Command,
    lease: &Receiver<()>,
    pidfile: &Path,
    mut announced: bool,
) -> Result<()> {
    contain(&mut command)?;
    if closed(lease, Duration::ZERO) {
        return Ok(());
    }
    let mut child = Reap(command.spawn().map_err(|_| Error::BINARY)?);
    let expected_pid = child.0.id();
    loop {
        if closed(lease, TICK) {
            // kill can race a natural exit. wait still reaps that exact child.
            let _ = child.0.kill();
            child.0.wait()?;
            return Ok(());
        }
        match child.0.try_wait() {
            Ok(None) => {
                if !announced
                    && fs::read_to_string(pidfile)
                        .ok()
                        .and_then(|s| s.trim().parse::<u32>().ok())
                        == Some(expected_pid)
                {
                    announce(&mut announced)?;
                }
            }
            Ok(Some(_)) => {
                return Err(Error(
                    "connector_exited",
                    "The guest connector exited. Check network access and its tunnel credential.",
                ));
            }
            Err(_) => return Err(Error::IO),
        }
    }
}

#[cfg(windows)]
fn contain(command: &mut Command) -> Result<()> {
    use std::{
        mem,
        os::windows::{
            io::{FromRawHandle, OwnedHandle},
            process::CommandExt,
        },
        ptr,
    };
    use windows_sys::Win32::System::{
        JobObjects::*,
        Threading::{CREATE_NO_WINDOW, GetCurrentProcess},
    };
    // Put this single-purpose supervisor in the job before spawn. Child membership is atomic,
    // including a hard kill between CreateProcess and returning the child handle.
    unsafe {
        let job = CreateJobObjectW(ptr::null(), ptr::null());
        if job.is_null() {
            return Err(Error::CUSTODY);
        }
        let handle = OwnedHandle::from_raw_handle(job);
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            std::ptr::from_ref(&limits).cast(),
            mem::size_of_val(&limits) as u32,
        ) == 0
            || AssignProcessToJobObject(job, GetCurrentProcess()) == 0
        {
            return Err(Error::CUSTODY);
        }
        // Only the supervisor owns this non-inheritable handle. Windows closes it on process exit.
        mem::forget(handle);
    }
    command.creation_flags(CREATE_NO_WINDOW);
    Ok(())
}

#[cfg(target_os = "linux")]
fn contain(command: &mut Command) -> Result<()> {
    use std::os::unix::process::CommandExt;
    let supervisor = std::process::id();
    unsafe {
        command.pre_exec(move || {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL) < 0 {
                return Err(io::Error::last_os_error());
            }
            if libc::getppid() as u32 != supervisor {
                return Err(io::Error::from(io::ErrorKind::BrokenPipe));
            }
            Ok(())
        });
    }
    Ok(())
}

#[cfg(not(any(windows, target_os = "linux")))]
fn contain(_: &mut Command) -> Result<()> {
    Err(Error(
        "unsupported_platform",
        "Managed guest connectors are unavailable on this platform.",
    ))
}
