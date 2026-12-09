//! Port-forwarding commands (ADR 0088): a session's rule states, raising and
//! stopping one rule by hand, and the panel's edit path to a server's rules.
//! The rules themselves live on the profile (`model::ForwardRule`); the live
//! side — listeners, relays, states — is `fwd::Forwards`.

use crate::error::{AppError, AppResult};
use crate::fwd::{ForwardState, Forwards};
use crate::locks::Locked;
use crate::model::{self, ForwardRule, ServerProfile};
use crate::store;
use crate::{fwd, session_arc, AppState};
use tauri::{AppHandle, Manager, State};

/// The session's rule states — the profile's rules with their live states,
/// what the panel opens with and what it falls back to when it takes a tab
/// over. An unknown session (a local tab, a closed one) simply has none.
#[tauri::command]
pub async fn fwd_list(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
) -> AppResult<Vec<ForwardState>> {
    let rules = state
        .session_server(&session_id)
        .map(|p| p.forwards)
        .unwrap_or_default();
    Ok(app.state::<Forwards>().merged(&session_id, &rules))
}

/// Raise one rule of this session by hand — a rule the profile keeps
/// disabled, or one that failed and is being given another chance.
#[tauri::command]
pub async fn fwd_start(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    session_id: String,
    rule_id: String,
) -> AppResult<Vec<ForwardState>> {
    let session = session_arc(&state, &session_id).await?;
    let rule = state
        .session_server(&session_id)
        .and_then(|p| p.forwards.into_iter().find(|r| r.id == rule_id))
        .ok_or(AppError::Message(format!(
            "no forwarding rule {rule_id} on this server"
        )))?;
    app.state::<Forwards>()
        .start_rule(&app, &session, &session_id, &rule, window.label())
        .await;
    let rules = state
        .session_server(&session_id)
        .map(|p| p.forwards)
        .unwrap_or_default();
    Ok(app.state::<Forwards>().merged(&session_id, &rules))
}

/// Stop one rule of this session: no new connections, the live ones finish.
#[tauri::command]
pub async fn fwd_stop(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    session_id: String,
    rule_id: String,
) -> AppResult<Vec<ForwardState>> {
    let session = session_arc(&state, &session_id).await?;
    app.state::<Forwards>()
        .stop_rule(&app, &session, &session_id, &rule_id, window.label())
        .await;
    let rules = state
        .session_server(&session_id)
        .map(|p| p.forwards)
        .unwrap_or_default();
    Ok(app.state::<Forwards>().merged(&session_id, &rules))
}

/// Save a server's forwarding rules and bring its live sessions to them —
/// the panel's edit path (`update_server` is the form's). Narrow on purpose,
/// like `set_server_databases`: a whole-profile save from two windows must
/// not race.
#[tauri::command]
pub async fn set_server_forwards(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: String,
    forwards: Vec<ForwardRule>,
) -> AppResult<ServerProfile> {
    model::valid_forwards(&forwards)?;
    let updated = {
        let mut servers = state.servers.locked();
        let mut next = servers.clone();
        let server = next
            .iter_mut()
            .find(|s| s.id == server_id)
            .ok_or(AppError::UnknownServer)?;
        server.forwards = forwards.clone();
        let updated = server.clone();
        store::save_servers(&next)?;
        *servers = next;
        updated
    };
    fwd::sync_server(&app, &state, &server_id, &forwards).await;
    Ok(updated)
}
