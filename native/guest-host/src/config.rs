use crate::{Error, Result, keys::id32};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    net::TcpListener,
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub fn hostname(raw: &str) -> Result<String> {
    let host = raw
        .trim()
        .strip_suffix('.')
        .unwrap_or(raw.trim())
        .to_ascii_lowercase();
    let valid_label = |s: &str| {
        !s.is_empty()
            && s.len() <= 63
            && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            && !s.starts_with('-')
            && !s.ends_with('-')
    };
    if host.len() > 253
        || !host.contains('.')
        || !host.split('.').all(valid_label)
        || host
            .rsplit('.')
            .next()
            .is_none_or(|s| !s.bytes().any(|b| b.is_ascii_alphabetic()))
        || host == "localhost"
        || host.ends_with(".localhost")
        || host.parse::<std::net::IpAddr>().is_ok()
    {
        return Err(Error(
            "invalid_hostname",
            "Enter a fully qualified public hostname.",
        ));
    }
    Ok(host)
}

pub fn valid_project(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 120
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct Route {
    pub origin: String,
    pub port: u16,
}
impl Route {
    pub fn new(host: &str, port: u16) -> Self {
        Self {
            origin: format!("https://{host}"),
            port,
        }
    }
    pub fn host(&self) -> &str {
        self.origin
            .strip_prefix("https://")
            .unwrap_or("")
            .trim_end_matches('/')
    }
    fn validate(&self) -> Result<()> {
        let host = hostname(self.host()).map_err(|_| Error::STATE)?;
        if self.port == 0
            || self.host() != host
            || !(self.origin == format!("https://{host}")
                || self.origin == format!("https://{host}/"))
        {
            return Err(Error::STATE);
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Tunnel {
    pub account: String,
    pub zone: String,
    pub id: Uuid,
    pub name: String,
}
impl Tunnel {
    fn validate(&self) -> Result<()> {
        if !id32(&self.account)
            || !id32(&self.zone)
            || self.id.is_nil()
            || !valid_project(&self.name)
        {
            return Err(Error::STATE);
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Managed {
    #[serde(flatten)]
    pub route: Route,
    pub tunnel: Tunnel,
    pub credential_project: String,
    pub adopted: bool,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Intent {
    #[serde(flatten)]
    pub route: Route,
    pub name: String,
    pub tunnel: Option<Tunnel>,
}

pub fn new_name() -> String {
    format!("t3-guest-{}", Uuid::new_v4().simple())
}

#[derive(Serialize, Deserialize)]
pub struct Catalog {
    version: u32,
    pub hosts: Vec<Managed>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pending: Vec<Intent>,
}
impl Default for Catalog {
    fn default() -> Self {
        Self {
            version: 1,
            hosts: vec![],
            pending: vec![],
        }
    }
}

pub struct State {
    pub legacy: Option<Route>,
    pub catalog: Catalog,
}
impl State {
    pub fn legacy_only(dir: &Path) -> Result<Self> {
        let legacy: Option<Route> = read_json(&dir.join("guest-ingress.json"))?;
        if let Some(route) = &legacy {
            route.validate()?;
        }
        Ok(Self {
            legacy,
            catalog: Catalog::default(),
        })
    }
    pub fn load(dir: &Path) -> Result<Self> {
        let state = Self {
            legacy: read_json(&dir.join("guest-ingress.json"))?,
            catalog: read_json(&dir.join("guest-hosts.json"))?.unwrap_or_default(),
        };
        if state.catalog.version != 1 {
            return Err(Error::STATE);
        }
        let mut seen: Vec<&Route> = Vec::new();
        if let Some(r) = &state.legacy {
            r.validate()?;
            seen.push(r);
        }
        for m in &state.catalog.hosts {
            m.tunnel.validate()?;
            if !valid_project(&m.credential_project) {
                return Err(Error::STATE);
            }
            m.route.validate()?;
            if m.adopted
                && state
                    .legacy
                    .as_ref()
                    .is_some_and(|r| r.host() == m.route.host() && r.port == m.route.port)
            {
                continue;
            }
            check_unique(&seen, &m.route)?;
            seen.push(&m.route);
        }
        for p in &state.catalog.pending {
            p.route.validate()?;
            if !valid_project(&p.name) {
                return Err(Error::STATE);
            }
            if let Some(t) = &p.tunnel {
                t.validate()?;
                if t.name != p.name {
                    return Err(Error::STATE);
                }
            }
            check_unique(&seen, &p.route)?;
            seen.push(&p.route);
        }
        Ok(state)
    }
    pub fn routes(&self) -> Vec<&Route> {
        let mut routes = self.legacy.iter().collect::<Vec<_>>();
        routes.extend(
            self.catalog
                .hosts
                .iter()
                .map(|m| &m.route)
                .filter(|r| self.legacy.as_ref().is_none_or(|l| l.host() != r.host())),
        );
        routes
    }
    pub fn free_port(&self) -> Result<u16> {
        for _ in 0..32 {
            let port = TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port();
            if !self.routes().iter().any(|r| r.port == port)
                && !self.catalog.pending.iter().any(|p| p.route.port == port)
            {
                return Ok(port);
            }
        }
        Err(Error(
            "port_unavailable",
            "Could not allocate a distinct loopback port.",
        ))
    }
    pub fn save(&self, dir: &Path) -> Result<()> {
        let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer_pretty(&mut tmp, &self.catalog).map_err(|_| Error::IO)?;
        tmp.write_all(b"\n")?;
        tmp.as_file().sync_all()?;
        tmp.persist(dir.join("guest-hosts.json"))
            .map_err(|_| Error::IO)?;
        #[cfg(unix)]
        File::open(dir)?.sync_all()?;
        Ok(())
    }
}

fn check_unique(seen: &[&Route], r: &Route) -> Result<()> {
    if seen
        .iter()
        .any(|s| s.host() == r.host() || s.port == r.port)
    {
        Err(Error::STATE)
    } else {
        Ok(())
    }
}

fn read_json<T: DeserializeOwned>(path: &Path) -> Result<Option<T>> {
    match fs::read(path) {
        Ok(data) => serde_json::from_slice(&data)
            .map(Some)
            .map_err(|_| Error::STATE),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(Error::IO),
    }
}

pub fn lock(path: PathBuf) -> Result<File> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)?;
    file.try_lock().map_err(|err| match err {
        std::fs::TryLockError::WouldBlock => {
            Error("busy", "Another guest host operation holds this lock.")
        }
        std::fs::TryLockError::Error(_) => Error::IO,
    })?;
    Ok(file)
}
