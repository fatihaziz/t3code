use crate::{Error, Result};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use uuid::Uuid;

pub const SHARED_PROJECT: &str = "pusaran";
pub const LEGACY_CONNECTOR: &str = "t3-pusaran-guest-tunnel";

pub trait Secrets {
    fn get(&self, project: &str, profile: &str, key: &str) -> Result<Option<String>>;
    fn set(&self, project: &str, profile: &str, key: &str, value: &str) -> Result<()>;

    fn api(&self, project: &str) -> Result<String> {
        self.get(project, "dns", "CF_API_TOKEN")?
            .ok_or(Error::MISSING)
    }
    fn connector(&self, project: &str) -> Result<String> {
        self.get(project, "default", "TUNNEL_TOKEN")?
            .ok_or(Error::MISSING)
    }
}

pub struct OsKeys;
impl OsKeys {
    fn entry(project: &str, profile: &str, key: &str) -> Result<keyring::Entry> {
        let user = whoami::username().map_err(|_| Error::KEYRING)?;
        keyring::Entry::new(&format!("secretspec/{project}/{profile}/{key}"), &user)
            .map_err(|_| Error::KEYRING)
    }
}

impl Secrets for OsKeys {
    fn get(&self, project: &str, profile: &str, key: &str) -> Result<Option<String>> {
        match Self::entry(project, profile, key)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(Error::KEYRING),
        }
    }
    fn set(&self, project: &str, profile: &str, key: &str, value: &str) -> Result<()> {
        Self::entry(project, profile, key)?
            .set_password(value)
            .map_err(|_| Error::KEYRING)
    }
}

#[derive(Deserialize, PartialEq)]
pub struct Identity {
    pub a: String,
    pub t: Uuid,
    s: String,
    #[serde(default)]
    e: String,
}

impl Identity {
    pub fn decode(token: &str) -> Result<Self> {
        let bytes = STANDARD.decode(token).map_err(|_| Error::IDENTITY)?;
        let id: Self = serde_json::from_slice(&bytes).map_err(|_| Error::IDENTITY)?;
        if !id32(&id.a) || id.t.is_nil() || !STANDARD.decode(&id.s).is_ok_and(|s| s.len() >= 32) {
            return Err(Error::IDENTITY);
        }
        Ok(id)
    }
}

pub fn id32(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|b| b.is_ascii_hexdigit())
}
