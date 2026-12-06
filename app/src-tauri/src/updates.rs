//! Automatic updates, from the GitHub release's `latest.json`. Only release builds have them: the update signing key's
//! public half is put in their config (`plugins.updater.pubkey`, see app/scripts/updater-config.mjs), so a build
//! without it (dev, or from source) never updates itself and doesn't offer to. Phones update through their app store,
//! so there the commands report that the build doesn't update itself.

use std::sync::Mutex;

use serde::Serialize;
#[cfg(desktop)]
use tauri::Emitter;
use tauri::{Manager, Runtime};
#[cfg(desktop)]
use tauri_plugin_updater::{Update, UpdaterExt};

/// What stands in for an update on a phone, where there never is one.
#[cfg(mobile)]
type Update = ();

/// Whether this build has an update key to check updates against.
#[cfg(mobile)]
fn enabled<R: Runtime>(_app: &impl Manager<R>) -> bool {
    false
}

/// Whether this build has an update key to check updates against.
#[cfg(desktop)]
fn enabled<R: Runtime>(app: &impl Manager<R>) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(|k| k.as_str())
        .is_some_and(|k| !k.trim().is_empty())
}

#[cfg(desktop)]
pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R, tauri_plugin_updater::Config> {
    tauri_plugin_updater::Builder::new().build()
}

/// The update found by the last check, ready to install.
#[derive(Default)]
#[cfg_attr(mobile, allow(dead_code))]
pub struct Pending(Mutex<Option<Update>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// Whether this build can update itself.
    enabled: bool,
    current: &'static str,
}

#[tauri::command]
pub fn update_status(app: tauri::AppHandle) -> Status {
    Status {
        enabled: enabled(&app),
        current: tuma_core::VERSION,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Available {
    version: String,
    notes: Option<String>,
    date: Option<String>,
}

/// Looks for a newer version. `None` when this is the newest, or the build doesn't update itself.
#[tauri::command]
pub async fn update_check(
    app: tauri::AppHandle,
    pending: tauri::State<'_, Pending>,
) -> Result<Option<Available>, String> {
    if !enabled(&app) {
        return Ok(None);
    }
    #[cfg(mobile)]
    {
        let _ = pending;
        Ok(None)
    }
    #[cfg(desktop)]
    {
        let update = app
            .updater()
            .map_err(|e| e.to_string())?
            .check()
            .await
            .map_err(|e| format!("could not check for updates: {e}"))?;
        let available = update.as_ref().map(|u| Available {
            version: u.version.clone(),
            notes: u.body.clone(),
            date: u.date.map(|d| d.to_string()),
        });
        *pending.0.lock().unwrap() = update;
        Ok(available)
    }
}

#[cfg(desktop)]
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress {
    downloaded: usize,
    total: Option<u64>,
}

/// Downloads and installs the update the last check found, then restarts into it. Progress goes to the UI as
/// `update-progress`.
#[cfg(mobile)]
#[tauri::command]
pub async fn update_install(
    _app: tauri::AppHandle,
    _pending: tauri::State<'_, Pending>,
) -> Result<(), String> {
    Err("Updates come from the app store on this device".into())
}

/// Downloads and installs the update the last check found, then restarts into it. Progress goes to the UI as
/// `update-progress`.
#[cfg(desktop)]
#[tauri::command]
pub async fn update_install(
    app: tauri::AppHandle,
    pending: tauri::State<'_, Pending>,
) -> Result<(), String> {
    let update = pending
        .0
        .lock()
        .unwrap()
        .take()
        .ok_or("Check for updates first")?;
    let mut downloaded = 0;
    let emitter = app.clone();
    update
        .download_and_install(
            move |chunk, total| {
                downloaded += chunk;
                let _ = emitter.emit("update-progress", Progress { downloaded, total });
            },
            || {},
        )
        .await
        .map_err(|e| format!("the update could not be installed: {e}"))?;
    app.restart();
}
