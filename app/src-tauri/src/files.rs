//! Files the person picks with the system's dialogs. On Android those dialogs hand back `content://` addresses, which
//! the rest of the app cannot open: it reads and writes files by path. A picked file is copied into the app's own
//! storage and used from there; a file to save is written to a scratch path first and then copied to the address.
//! The frontend only calls these for `content://` addresses (see files.ts), so on the desktop nothing changes.

use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::Manager;
use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

type Result<T> = std::result::Result<T, String>;

/// A folder no other call uses, so two files with the same name never meet.
fn fresh(base: PathBuf) -> Result<PathBuf> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = base.join(stamp.to_string());
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    Ok(dir)
}

/// Keeps the name a plain file name: no folders, nothing empty.
fn file_name(name: &str) -> String {
    let name: String = name
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | '\0') {
                '_'
            } else {
                c
            }
        })
        .collect();
    match name.trim() {
        "" | "." | ".." => "file".into(),
        name => name.into(),
    }
}

fn address(uri: &str) -> FilePath {
    uri.parse().expect("parsing a FilePath never fails")
}

/// Copies a picked file into the app's storage and returns its path there. The copy stays, because some files are
/// used again later (certificates, proto files, a request's body file).
#[tauri::command]
pub fn file_import(app: tauri::AppHandle, uri: String, name: String) -> Result<String> {
    let mut options = OpenOptions::new();
    options.read(true);
    let mut source = app
        .fs()
        .open(address(&uri), options)
        .map_err(|e| format!("could not read {uri}: {e}"))?;
    let dir = fresh(
        app.path()
            .app_data_dir()
            .map_err(|e| e.to_string())?
            .join("Files"),
    )?;
    let path = dir.join(file_name(&name));
    let mut copy = std::fs::File::create(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    std::io::copy(&mut source, &mut copy).map_err(|e| format!("could not read {uri}: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

/// A scratch path to write a file to before [`file_export`] copies it to where the person chose.
#[tauri::command]
pub fn file_temp(app: tauri::AppHandle, name: String) -> Result<String> {
    let dir = fresh(
        app.path()
            .app_cache_dir()
            .map_err(|e| e.to_string())?
            .join("Exports"),
    )?;
    Ok(dir.join(file_name(&name)).to_string_lossy().into_owned())
}

/// Copies the scratch file at `path` to the chosen address, then removes it.
#[tauri::command]
pub fn file_export(app: tauri::AppHandle, path: String, uri: String) -> Result<()> {
    let path = PathBuf::from(path);
    let mut source = std::fs::File::open(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut options = OpenOptions::new();
    options.read(false).write(true).truncate(true);
    let mut target = app
        .fs()
        .open(address(&uri), options)
        .map_err(|e| format!("could not write {uri}: {e}"))?;
    std::io::copy(&mut source, &mut target).map_err(|e| format!("could not write {uri}: {e}"))?;
    if let Some(dir) = path.parent() {
        let _ = std::fs::remove_dir_all(dir);
    }
    Ok(())
}
