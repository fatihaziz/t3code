use crate::{
    Error, Result,
    cloud::{Active, Api},
    config::{self, Intent, Managed, Route, State, Tunnel},
    keys::{Identity, LEGACY_CONNECTOR, SHARED_PROJECT, Secrets},
};
use serde::Deserialize;
use std::{fs, path::Path};

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Input {
    pub hostname: String,
    pub credential_project: Option<String>,
    pub api_token: Option<String>,
}

fn validate_token(raw: &str, t: &Tunnel) -> Result<Identity> {
    let id = Identity::decode(raw)?;
    if id.a != t.account || id.t != t.id {
        return Err(Error::IDENTITY);
    }
    Ok(id)
}

pub fn verify_adoption(
    api: &Api,
    keys: &impl Secrets,
    route: &Route,
) -> Result<(Tunnel, Active, String)> {
    let local = keys.connector(LEGACY_CONNECTOR)?;
    let id = Identity::decode(&local)?;
    let (zone, account) = api.zone(route.host())?;
    if account != id.a {
        return Err(Error::IDENTITY);
    }
    let t = Tunnel {
        zone,
        account,
        id: id.t,
        name: "pusaran-guest".into(),
    };
    if !api.has_record(&t, route.host())? {
        return Err(Error::COLLISION);
    }
    api.ingress(&t, route, false)?;
    if validate_token(&api.connector_token(&t)?, &t)? != id {
        return Err(Error::IDENTITY);
    }
    let active = api.info(&t)?;
    Ok((t, active, local))
}

pub fn configure(dir: &Path, input: Input, keys: &impl Secrets, base: &str) -> Result<()> {
    let host = config::hostname(&input.hostname)?;
    if input
        .credential_project
        .as_deref()
        .is_some_and(|s| !config::valid_project(s))
    {
        return Err(Error(
            "invalid_project",
            "Enter a valid SecretSpec project name.",
        ));
    }
    fs::create_dir_all(dir)?;
    let _lock = config::lock(dir.join("guest-hosts.lock"))?;
    let mut state = State::load(dir)?;
    let current = state
        .catalog
        .hosts
        .iter()
        .find(|m| m.route.host() == host)
        .cloned();
    let legacy = state.legacy.as_ref().filter(|r| r.host() == host).cloned();
    let current_was_saved = current.is_some();
    let pending = state
        .catalog
        .pending
        .iter()
        .position(|p| p.route.host() == host);
    let mut name = current
        .as_ref()
        .map(|m| m.tunnel.name.clone())
        .or_else(|| pending.map(|i| state.catalog.pending[i].name.clone()))
        .unwrap_or_else(config::new_name);
    let own_project = if legacy.is_some() || current.as_ref().is_some_and(|m| m.adopted) {
        "t3-guest-adopted-pusaran".to_owned()
    } else {
        name.clone()
    };
    let (mut project, api_token) = if let Some(value) = input.api_token {
        (own_project.clone(), value)
    } else if let Some(project) = input
        .credential_project
        .or_else(|| current.as_ref().map(|m| m.credential_project.clone()))
    {
        let token = keys.api(&project)?;
        (project, token)
    } else if pending.is_some()
        && let Some(token) = keys.get(&own_project, "dns", "CF_API_TOKEN")?
    {
        (own_project.clone(), token)
    } else {
        (SHARED_PROJECT.to_string(), keys.api(SHARED_PROJECT)?)
    };
    let api = Api::new(base, &api_token)?;

    let managed = if let Some(route) = legacy.or_else(|| {
        current
            .as_ref()
            .filter(|m| m.adopted)
            .map(|m| m.route.clone())
    }) {
        let (tunnel, _, _) = verify_adoption(&api, keys, &route)?;
        Managed {
            route,
            tunnel,
            credential_project: project.clone(),
            adopted: true,
        }
    } else if let Some(mut saved) = current {
        let (zone, account) = api.zone(&host)?;
        if (zone, account) != (saved.tunnel.zone.clone(), saved.tunnel.account.clone()) {
            return Err(Error::IDENTITY);
        }
        api.info(&saved.tunnel)?;
        if !api.has_record(&saved.tunnel, &host)? {
            return Err(Error::COLLISION);
        }
        api.ingress(&saved.tunnel, &saved.route, false)?;
        let token = api.connector_token(&saved.tunnel)?;
        validate_token(&token, &saved.tunnel)?;
        keys.set(&saved.tunnel.name, "default", "TUNNEL_TOKEN", &token)?;
        saved.credential_project = project.clone();
        saved
    } else {
        let (zone, account) = api.zone(&host)?;
        let index = if let Some(i) = pending {
            i
        } else {
            let port = state.free_port()?;
            state.catalog.pending.push(Intent {
                route: Route::new(&host, port),
                name: name.clone(),
                tunnel: None,
            });
            state.catalog.pending.len() - 1
        };
        let route = state.catalog.pending[index].route.clone();
        let t = if let Some(t) = &state.catalog.pending[index].tunnel {
            if t.zone != zone || t.account != account {
                return Err(Error::IDENTITY);
            }
            api.info(t)?;
            api.has_record(t, &host)?;
            t.clone()
        } else {
            if !api.records(&zone, &host)?.is_empty() {
                return Err(Error::COLLISION);
            }
            // A lost create response leaves an empty tunnel. A matching name alone cannot prove ownership.
            if api.name_exists(&account, &name)? {
                name = config::new_name();
                if api.name_exists(&account, &name)? {
                    return Err(Error::COLLISION);
                }
                state.catalog.pending[index].name = name.clone();
                if project == own_project {
                    project = name.clone();
                }
            }
            state.save(dir)?;
            let t = api.create(zone, account, name.clone())?;
            state.catalog.pending[index].tunnel = Some(t.clone());
            state.save(dir)?;
            t
        };
        let token = api.connector_token(&t)?;
        validate_token(&token, &t)?;
        keys.set(&t.name, "default", "TUNNEL_TOKEN", &token)?;
        if project == name {
            keys.set(&project, "dns", "CF_API_TOKEN", &api_token)?;
        }
        let published = api.has_record(&t, &host)?;
        api.ingress(&t, &route, !published)?;
        api.ensure_dns(&t, &host)?;
        state.catalog.pending.remove(index);
        Managed {
            route,
            tunnel: t,
            credential_project: project.clone(),
            adopted: false,
        }
    };
    if (current_was_saved || managed.adopted) && project == own_project {
        keys.set(&project, "dns", "CF_API_TOKEN", &api_token)?;
    }
    if let Some(previous) = state
        .catalog
        .hosts
        .iter_mut()
        .find(|m| m.route.host() == host)
    {
        *previous = managed;
    } else {
        state.catalog.hosts.push(managed);
    }
    state.save(dir)
}

pub fn managed_token(keys: &impl Secrets, m: &Managed) -> Result<String> {
    let token = keys.connector(&m.tunnel.name)?;
    validate_token(&token, &m.tunnel)?;
    Ok(token)
}
