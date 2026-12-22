//! Downloads and installs an update, replacing the plugin's own
//! `downloadAndInstall` for one reason: on Windows the plugin closes every
//! window *before* it launches the installer, and if the launch then fails
//! (security software blocking the extracted installer, a policy, ...) it
//! returns the error to a window that no longer exists and leaves a windowless
//! process running. Here the windows stay open until the installer has really
//! been started (the process exits right after it launches - nothing else needs
//! tearing down), so a failure surfaces in About/Settings with its real reason.
//! Every step is also appended to `update.log` in the app's log folder.
use std::io::Write;

use semver::Version;
use serde::Serialize;
use tauri::{ipc::Channel, AppHandle, Manager};
use tauri_plugin_updater::UpdaterExt;

#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum InstallEvent {
    #[serde(rename_all = "camelCase")]
    Started { content_length: Option<u64> },
    #[serde(rename_all = "camelCase")]
    Progress { chunk_length: usize },
    Finished,
    /// The installer is about to be launched; on Windows the app exits right after.
    Launching,
}

/// `YYYY-MM-DD HH:MM:SS` (UTC) from a Unix timestamp.
fn utc_stamp(secs: u64) -> String {
    chrono::DateTime::from_timestamp(secs as i64, 0)
        .map(|d| d.format("%Y-%m-%d %H:%M:%S").to_string())
        .unwrap_or_else(|| "?".into())
}

fn log_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    let dir = app.path().app_log_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("update.log"))
}

fn log(app: &AppHandle, msg: &str) {
    let Some(path) = log_path(app) else { return };
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{} UTC  {msg}", utc_stamp(secs));
    }
}

/// Where the log is, for messages ("see <path>").
fn log_hint(app: &AppHandle) -> String {
    log_path(app)
        .map(|p| format!(" (details: {})", p.display()))
        .unwrap_or_default()
}

/// The Windows error codes for "a policy blocked this file": 4551 (Code Integrity:
/// Smart App Control, WDAC, or a security product built on it) and 1260 (AppLocker /
/// group policy). The updater's installer is unsigned, so on a machine that enforces
/// either, launching it can fail with one of these - sometimes only some of the time.
fn policy_block_code(err: &str) -> Option<u32> {
    [4551u32, 1260].into_iter().find(|code| {
        let needle = format!("os error {code}");
        // Exact code: "os error 45510" is not 4551.
        err.match_indices(&needle)
            .any(|(i, _)| !err[i + needle.len()..].starts_with(|c: char| c.is_ascii_digit()))
    })
}

pub const EARLY_ENDPOINT: &str =
    "https://github.com/marien/ChronoNote/releases/download/early/latest-beta.json";

#[derive(Clone, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub body: Option<String>,
}

/// Endpoint override for the updater. Early updates point to `EARLY_ENDPOINT`;
/// stable updates use the default manifest in `tauri.conf.json`.
pub fn updater_endpoints(early: bool) -> Option<Vec<tauri::Url>> {
    if early {
        Some(vec![EARLY_ENDPOINT.parse().unwrap()])
    } else {
        None
    }
}

/// §555: the manifest of the earlier release `wanted`, for going back to it. Every release has its own `latest.json`.
/// Only an older version: a page that asks for anything else gets nothing installed.
fn previous_release(current: &Version, wanted: &str) -> Result<(Version, tauri::Url), String> {
    let version = Version::parse(wanted).map_err(|e| format!("{wanted}: {e}"))?;
    if version >= *current {
        return Err(format!("v{version} is not older than v{current}"));
    }
    let url = format!("https://github.com/marien/ChronoNote/releases/download/v{version}/latest.json");
    let url = url.parse().map_err(|e| format!("{url}: {e}"))?;
    Ok((version, url))
}

#[tauri::command]
pub async fn check_update(app: AppHandle, early: bool) -> Result<Option<UpdateInfo>, String> {
    let mut builder = app.updater_builder();
    if let Some(endpoints) = updater_endpoints(early) {
        builder = builder.endpoints(endpoints).map_err(|e| e.to_string())?;
    }
    let updater = builder.build().map_err(|e| e.to_string())?;
    let update = updater.check().await.map_err(|e| e.to_string())?;
    Ok(update.map(|u| UpdateInfo {
        version: u.version,
        body: u.body,
    }))
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    early: bool,
    previous: Option<String>,
    on_event: Channel<InstallEvent>,
) -> Result<(), String> {
    let exe = std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_else(|_| "?".into());
    log(
        &app,
        &format!("install requested (running v{} from {exe}; times in this log are UTC)", app.package_info().version),
    );

    let fail = |app: &AppHandle, what: &str, e: String| -> String {
        log(app, &format!("FAILED {what}: {e}"));
        format!("{what}: {e}{}", log_hint(app))
    };

    // The before-exit hook does not destroy the windows: the plugin's default one does,
    // which is exactly what hides a failed launch (see the module comment). The plugin
    // ends the process itself, skipping the window's Destroyed event, so this gives a
    // docked Peek's screen strip back and writes the run's exit line (§404).
    let exit_app = app.clone();
    let mut builder = app.updater_builder().on_before_exit(move || {
        crate::peek_dock::release_app(&exit_app, "installing an update");
        crate::applog::write("INFO", "exit: installing an update");
    });
    let endpoints = match &previous {
        Some(wanted) => {
            let (version, url) = previous_release(&app.package_info().version, wanted)
                .map_err(|e| fail(&app, "can't go back to that version", e))?;
            log(&app, &format!("going back to v{version}"));
            builder = builder.version_comparator(move |_, release| release.version == version);
            Some(vec![url])
        }
        None => updater_endpoints(early),
    };
    if let Some(endpoints) = endpoints {
        builder = builder
            .endpoints(endpoints)
            .map_err(|e| fail(&app, "couldn't set up the updater", e.to_string()))?;
    }
    let updater = builder
        .build()
        .map_err(|e| fail(&app, "couldn't set up the updater", e.to_string()))?;

    let update = updater
        .check()
        .await
        .map_err(|e| fail(&app, "couldn't check for the update", e.to_string()))?
        .ok_or_else(|| fail(&app, "no update found", "the release may have changed - check again".into()))?;
    log(&app, &format!("found v{}", update.version));

    let mut first_chunk = true;
    let mut total: usize = 0;
    let progress = on_event.clone();
    let finished = on_event.clone();
    let bytes = update
        .download(
            |chunk_length, content_length| {
                if first_chunk {
                    first_chunk = false;
                    let _ = progress.send(InstallEvent::Started { content_length });
                }
                total += chunk_length;
                let _ = progress.send(InstallEvent::Progress { chunk_length });
            },
            || {
                let _ = finished.send(InstallEvent::Finished);
            },
        )
        .await
        .map_err(|e| fail(&app, "the download failed", e.to_string()))?;
    log(&app, &format!("downloaded {} bytes (streamed {total}); signature verified", bytes.len()));

    let _ = on_event.send(InstallEvent::Launching);
    // The plugin extracts the installer to <temp>\ChronoNote-<version>-updater-<random>\; naming
    // the place makes a later "which file did Windows block" lookup (Code Integrity events,
    // security-software logs) a matter of searching for it.
    log(
        &app,
        &format!(
            "launching the installer (extracted under {}\\ChronoNote-{}-updater-*)",
            std::env::temp_dir().display().to_string().trim_end_matches('\\'),
            update.version
        ),
    );
    // Blocking work (write the installer to %TEMP%, start it). On Windows success
    // never returns: the plugin exits the process once the installer is running.
    let app_for_install = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _ = &app_for_install;
        // The installer runs quietly (installMode "quiet", no window of its own), so About's
        // "closes and reopens in a moment" line is the only notice: give it time to be read.
        std::thread::sleep(std::time::Duration::from_millis(1500));
        update.install(bytes)
    })
    .await
    .map_err(|e| fail(&app, "the install task failed", e.to_string()))?;

    match result {
        Ok(()) => {
            log(&app, "install returned Ok (non-Windows: restart to finish)");
            Ok(())
        }
        Err(e) => {
            let msg = e.to_string();
            if let Some(code) = policy_block_code(&msg) {
                log(
                    &app,
                    &format!(
                        "windows refused to run the installer (policy block, code {code}): usually Smart App Control, \
                         WDAC or security software rejecting an unsigned file. Look in the Event Viewer log \
                         Microsoft-Windows-CodeIntegrity/Operational (ids 3076/3077, local time) and your security \
                         product's log around this time"
                    ),
                );
            }
            Err(fail(&app, "couldn't start the installer", msg))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{policy_block_code, previous_release, utc_stamp, Version};

    #[test]
    fn goes_back_only_to_an_older_release() {
        let current = Version::parse("0.41.0-1").unwrap();
        let (version, url) = previous_release(&current, "0.40.5").unwrap();
        assert_eq!(version.to_string(), "0.40.5");
        assert_eq!(url.as_str(), "https://github.com/marien/ChronoNote/releases/download/v0.40.5/latest.json");
        for wanted in ["0.41.0-1", "0.41.0", "9.9.9", "", "../0.40.5", "0.40.5/../../x", "v0.40.5"] {
            assert!(previous_release(&current, wanted).is_err(), "{wanted}");
        }
    }

    #[test]
    fn recognises_policy_block_errors() {
        let msg = "Dit bestand is geblokkeerd door een beleid voor toepassingsbeheer. (os error 4551)";
        assert_eq!(policy_block_code(msg), Some(4551));
        assert_eq!(policy_block_code("This program is blocked by group policy. (os error 1260)"), Some(1260));
        assert_eq!(policy_block_code("Access is denied. (os error 5)"), None);
        // A longer code that merely starts with the same digits is not a match.
        assert_eq!(policy_block_code("os error 45510"), None);
        assert_eq!(policy_block_code("os error 12600"), None);
    }

    #[test]
    fn formats_known_timestamps() {
        assert_eq!(utc_stamp(0), "1970-01-01 00:00:00");
        assert_eq!(utc_stamp(1_789_884_960), "2026-09-20 06:16:00");
        assert_eq!(utc_stamp(951_782_400), "2000-02-29 00:00:00"); // a leap day
    }

    #[test]
    fn endpoint_choice_returns_early_manifest_only_when_requested() {
        assert!(super::updater_endpoints(false).is_none());
        let endpoints = super::updater_endpoints(true).expect("endpoints when early");
        assert_eq!(endpoints.len(), 1);
        assert_eq!(endpoints[0].as_str(), super::EARLY_ENDPOINT);
    }
}
