use crate::{
    Error, Result,
    config::{Route, Tunnel},
    keys::id32,
};
use serde_json::{Value, json};
use std::time::Duration;
use uuid::Uuid;

const GUEST_PATH: &str = "^/(guest$|assets/|api/guest/)";
pub const ENDPOINT: &str = "https://api.cloudflare.com/client/v4";

pub struct Api<'a> {
    client: ureq::Agent,
    base: &'a str,
    token: &'a str,
}

impl<'a> Api<'a> {
    pub fn new(base: &'a str, token: &'a str) -> Result<Self> {
        if token.is_empty() || !token.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(Error::MISSING);
        }
        let client = ureq::Agent::config_builder()
            .max_redirects(0)
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(12)))
            .build()
            .into();
        Ok(Self {
            client,
            base,
            token,
        })
    }

    fn request(&self, method: &str, path: &str, payload: Option<Value>) -> Result<Value> {
        let url = format!("{}{path}", self.base);
        let auth = format!("Bearer {}", self.token);
        let response = match (method, payload) {
            ("GET", None) => self.client.get(url).header("Authorization", auth).call(),
            ("POST", Some(body)) => self
                .client
                .post(url)
                .header("Authorization", auth)
                .send_json(body),
            ("PUT", Some(body)) => self
                .client
                .put(url)
                .header("Authorization", auth)
                .send_json(body),
            _ => unreachable!(),
        };
        let mut response = response.map_err(|_| {
            Error(
                "cloud_unavailable",
                "Cloudflare could not be reached. Retry setup when connected.",
            )
        })?;
        let status = response.status().as_u16();
        if matches!(status, 401 | 403) {
            return Err(Error::PERMISSION);
        }
        if status == 404 {
            return Err(Error("not_found", "The Cloudflare resource was not found."));
        }
        let reply: Value = response
            .body_mut()
            .with_config()
            .limit(2 * 1024 * 1024)
            .read_json()
            .map_err(|_| Error::CLOUD)?;
        if reply["errors"].as_array().is_some_and(|errors| {
            errors
                .iter()
                .any(|e| matches!(e["code"].as_i64(), Some(10000 | 9109 | 10001)))
        }) {
            return Err(Error::PERMISSION);
        }
        if !(200..300).contains(&status) || reply["success"] != true {
            return Err(Error::CLOUD);
        }
        if let Some(items) = reply["result"].as_array() {
            let info = &reply["result_info"];
            if info["total_pages"].as_u64().is_some_and(|n| n > 1)
                || info["total_count"]
                    .as_u64()
                    .is_some_and(|n| n > items.len() as u64)
            {
                return Err(Error::COLLISION);
            }
        }
        reply.get("result").cloned().ok_or(Error::CLOUD)
    }

    pub fn zone(&self, host: &str) -> Result<(String, String)> {
        let mut suffix = host;
        while let Some((_, parent)) = suffix.split_once('.') {
            let zones = self.request("GET", &format!("/zones?name={suffix}&per_page=50"), None)?;
            match zones.as_array().ok_or(Error::CLOUD)?.as_slice() {
                [] => suffix = parent,
                [zone] if zone["name"] == suffix && zone["status"] == "active" => {
                    let zid = zone["id"]
                        .as_str()
                        .filter(|s| id32(s))
                        .ok_or(Error::CLOUD)?;
                    let account = zone["account"]["id"]
                        .as_str()
                        .filter(|s| id32(s))
                        .ok_or(Error::CLOUD)?;
                    return Ok((zid.into(), account.into()));
                }
                _ => return Err(Error::COLLISION),
            }
        }
        Err(Error(
            "permission_denied",
            "No matching active Cloudflare zone is visible. Check the hostname and Zone Read access.",
        ))
    }

    pub fn records(&self, zone: &str, host: &str) -> Result<Vec<Value>> {
        self.request(
            "GET",
            &format!("/zones/{zone}/dns_records?name={host}&per_page=100"),
            None,
        )?
        .as_array()
        .cloned()
        .ok_or(Error::CLOUD)
    }

    pub fn has_record(&self, tunnel: &Tunnel, host: &str) -> Result<bool> {
        let records = self.records(&tunnel.zone, host)?;
        match records.as_slice() {
            [] => Ok(false),
            [r] if r["type"] == "CNAME"
                && r["proxied"] == true
                && r["name"] == host
                && r["content"].as_str().is_some_and(|s| {
                    s.trim_end_matches('.')
                        .eq_ignore_ascii_case(&format!("{}.cfargotunnel.com", tunnel.id))
                }) =>
            {
                Ok(true)
            }
            _ => Err(Error::COLLISION),
        }
    }

    pub fn ensure_dns(&self, tunnel: &Tunnel, host: &str) -> Result<()> {
        if self.has_record(tunnel, host)? {
            return Ok(());
        }
        self.request("POST", &format!("/zones/{}/dns_records",tunnel.zone),
            Some(json!({"type":"CNAME","name":host,"content":format!("{}.cfargotunnel.com",tunnel.id),"proxied":true,"ttl":1})))?;
        if !self.has_record(tunnel, host)? {
            return Err(Error::COLLISION);
        }
        Ok(())
    }

    pub fn name_exists(&self, account: &str, name: &str) -> Result<bool> {
        let result = self.request(
            "GET",
            &format!("/accounts/{account}/cfd_tunnel?name={name}&is_deleted=false"),
            None,
        )?;
        Ok(!result.as_array().ok_or(Error::CLOUD)?.is_empty())
    }

    pub fn create(&self, zone: String, account: String, name: String) -> Result<Tunnel> {
        let created = self.request(
            "POST",
            &format!("/accounts/{account}/cfd_tunnel"),
            Some(json!({"name":name,"config_src":"cloudflare"})),
        )?;
        let id =
            serde_json::from_value::<Uuid>(created["id"].clone()).map_err(|_| Error::IDENTITY)?;
        let tunnel = Tunnel {
            zone,
            account,
            id,
            name,
        };
        validate_tunnel(&created, &tunnel)?;
        Ok(tunnel)
    }

    pub fn info(&self, t: &Tunnel) -> Result<Active> {
        let info = self.request("GET", &path(t), None)?;
        validate_tunnel(&info, t)?;
        match info["status"].as_str() {
            Some("healthy" | "degraded") => Ok(Active::Connected),
            Some("inactive" | "down")
                if info["connections"].as_array().is_none_or(|c| c.is_empty()) =>
            {
                Ok(Active::Offline)
            }
            _ => Err(Error::IDENTITY),
        }
    }

    pub fn connector_token(&self, t: &Tunnel) -> Result<String> {
        self.request("GET", &format!("{}/token", path(t)), None)?
            .as_str()
            .map(String::from)
            .ok_or(Error::IDENTITY)
    }

    pub fn ingress(&self, t: &Tunnel, route: &Route, allow_initial: bool) -> Result<()> {
        let endpoint = format!("{}/configurations", path(t));
        let desired = json!({"ingress":[
            {"hostname":route.host(),"path":GUEST_PATH,"service":format!("http://127.0.0.1:{}",route.port)},
            {"service":"http_status:404"}
        ]});
        let read = || self.request("GET", &endpoint, None);
        let existing = match read() {
            Ok(v) => normalized_config(v)?,
            Err(Error("not_found", _)) if allow_initial => Value::Null,
            Err(e) => return Err(e),
        };
        if existing == desired {
            return Ok(());
        }
        let blank = existing.is_null()
            || existing == json!({})
            || existing == json!({"ingress":[]})
            || existing == json!({"ingress":[{"service":"http_status:404"}]})
            || existing == json!({"ingress":[{"service":"http_status:503"}]});
        if !allow_initial || !blank {
            return Err(Error::INGRESS);
        }
        self.request("PUT", &endpoint, Some(json!({"config":desired})))?;
        if normalized_config(read()?)? != desired {
            return Err(Error::INGRESS);
        }
        Ok(())
    }
}

#[derive(PartialEq, Eq)]
pub enum Active {
    Connected,
    Offline,
}

fn path(t: &Tunnel) -> String {
    format!("/accounts/{}/cfd_tunnel/{}", t.account, t.id)
}
fn validate_tunnel(v: &Value, t: &Tunnel) -> Result<()> {
    if v["id"] != t.id.to_string()
        || t.id.is_nil()
        || v["account_tag"] != t.account
        || v["name"] != t.name
        || !v["deleted_at"].is_null()
        || v["remote_config"] != true
        || v["tun_type"] != "cfd_tunnel"
    {
        return Err(Error::IDENTITY);
    }
    Ok(())
}

fn normalized_config(mut reply: Value) -> Result<Value> {
    let mut config = reply.get_mut("config").ok_or(Error::INGRESS)?.take();
    if let Some(obj) = config.as_object_mut() {
        if obj
            .get("warp-routing")
            .is_some_and(|v| v == &json!({"enabled":false}) || v == &json!({}))
        {
            obj.remove("warp-routing");
        }
        if obj.get("originRequest") == Some(&json!({})) {
            obj.remove("originRequest");
        }
        if let Some(entries) = obj.get_mut("ingress").and_then(Value::as_array_mut) {
            for rule in entries {
                if rule["originRequest"] == json!({}) {
                    rule.as_object_mut().unwrap().remove("originRequest");
                }
            }
        }
    }
    Ok(config)
}
