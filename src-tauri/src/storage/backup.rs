//! §551: the daily backup. Once a day every note goes into one `.zip` in the app's own data folder on this computer
//! (outside the notes folder, so whatever happens there can't reach it), read back and compared before it counts.
//! Optionally the same files are kept in a second folder the user chose. Restoring never deletes a note, and what it
//! replaces is kept as an earlier version.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use chrono::{Datelike, Local, NaiveDateTime, TimeZone, Timelike};
use ts_rs::TS;
use super::conflicts::synced_copy_of;
use super::disk::{NOTE_LOCK, atomic_write, quarantine_corrupt_file, resolve_workspace_path};
use super::notes::{CONFLICTS_DIRNAME, is_valid_conflict_filename, is_valid_note_filename, normalize_note_text};
use super::phone::{SAVED_SEARCHES_FILENAME, per_folder_path_at};
use super::versions::keep_version_at;

/// Every backup of this many days is kept, and never fewer than this many files (a clock that jumped ahead must not
/// thin them out); older ones thin out to one a month for a year, then one a year.
const KEEP_ALL_DAYS: i64 = 30;
const KEEP_MONTHLY_DAYS: i64 = 365;
const STATE_FILENAME: &str = "state.json";
const SECOND_DIRNAME: &str = "ChronoNote backup";
/// No note comes near this; it keeps a damaged or foreign zip from filling the memory.
const MAX_ENTRY_BYTES: u64 = 64 * 1024 * 1024;

/// One backup at a time. Not taken for reading the state, so a slow second folder never holds up the Settings page.
static BACKUP_LOCK: Mutex<()> = Mutex::new(());

/// What the last run found. Kept in `state.json` next to the backups.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct BackupStatus {
    /// When a backup was last compared with the notes and found equal.
    pub checked_ms: Option<i64>,
    /// The first time a backup was tried here: "no backup for 3 days" counts from this when there never was one.
    pub since_ms: Option<i64>,
    pub note_count: u32,
    /// Files the last run could not read (left out of that backup).
    pub unreadable: Vec<String>,
    /// Why the last run made no backup: `folder-missing`, `folder-empty`, `unreadable` (no note could be read), or the system's own message.
    pub error: Option<String>,
    /// When the second folder last held every backup it should.
    pub second_ms: Option<i64>,
    /// Why it doesn't: `folder-missing`, or the system's own message.
    pub second_error: Option<String>,
}

#[derive(Serialize, Clone, PartialEq, Debug, TS)]
#[serde(rename_all = "camelCase")]
pub struct BackupFile {
    pub path: String,
    pub saved_ms: i64,
    pub size_bytes: u64,
    /// Only in the second folder, no longer in the app's own.
    pub second_only: bool,
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug, TS)]
#[serde(rename_all = "camelCase")]
pub enum BackupDifferenceKind {
    /// In the backup, no longer in the notes folder.
    Missing,
    Different,
    /// The file of now can't be read.
    Unreadable,
}

#[derive(Serialize, Clone, PartialEq, Debug, TS)]
#[serde(rename_all = "camelCase")]
pub struct BackupDifference {
    pub filename: String,
    pub kind: BackupDifferenceKind,
    pub lines_now: u32,
    pub lines_then: u32,
}

#[derive(Serialize, Clone, PartialEq, Debug, TS)]
#[serde(rename_all = "camelCase")]
pub struct BackupComparison {
    pub note_count: u32,
    pub differences: Vec<BackupDifference>,
    /// Notes of now that are not in the backup; a restore leaves them alone.
    pub only_now: u32,
}

#[derive(Serialize, Clone, Default, PartialEq, Debug, TS)]
#[serde(rename_all = "camelCase")]
pub struct BackupRestoreResult {
    pub restored: Vec<String>,
    pub failed: Vec<String>,
}

/// What the notes folder holds right now, for the Health page.
#[derive(Serialize, Clone, Default, PartialEq, Debug, TS)]
#[serde(rename_all = "camelCase")]
pub struct NotesCheck {
    pub note_count: u32,
    pub unreadable: Vec<String>,
    /// When `.agenda.json` was last written, by whatever exports the calendar.
    pub agenda_ms: Option<i64>,
}

// --- Reading the notes folder ----------------------------------------------

struct Entry {
    bytes: Vec<u8>,
    modified: Option<SystemTime>,
}

#[derive(Default)]
struct Scan {
    /// Name inside the backup (forward slashes) -> content.
    files: BTreeMap<String, Entry>,
    note_count: u32,
    unreadable: Vec<String>,
}

/// Text ChronoNote can show. A file of only zero bytes is what a power cut can leave of a file that was being written.
fn is_readable_text(bytes: &[u8]) -> bool {
    std::str::from_utf8(bytes).is_ok() && (bytes.is_empty() || bytes.iter().any(|b| *b != 0))
}

/// Reads a file, trying again for a moment when another program holds it. `None` when it is gone.
fn read_patiently(path: &Path) -> std::io::Result<Option<Entry>> {
    let mut attempt = 0;
    loop {
        match fs::read(path) {
            Ok(bytes) => {
                let modified = fs::metadata(path).and_then(|m| m.modified()).ok();
                return Ok(Some(Entry { bytes, modified }));
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) if attempt >= 3 || e.kind() == std::io::ErrorKind::IsADirectory => return Err(e),
            Err(_) => {
                attempt += 1;
                std::thread::sleep(Duration::from_millis(60));
            }
        }
    }
}

/// `keep` false: only counts and checks, without holding every note in memory.
fn scan_at(root: &Path, keep: bool) -> Result<Scan, String> {
    let entries = match fs::read_dir(root) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err("folder-missing".into()),
        Err(e) => return Err(e.to_string()),
    };
    let mut paths: Vec<(String, PathBuf)> = vec![];
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let Some(name) = entry.file_name().to_str().map(String::from) else { continue };
        if is_valid_note_filename(&name) || name == SAVED_SEARCHES_FILENAME {
            paths.push((name, entry.path()));
        } else if synced_copy_of(&name).is_some() {
            paths.push((format!("{CONFLICTS_DIRNAME}/{name}"), entry.path()));
        }
    }
    match fs::read_dir(root.join(CONFLICTS_DIRNAME)) {
        Ok(copies) => {
            for copy in copies {
                let copy = copy.map_err(|e| e.to_string())?;
                let Some(name) = copy.file_name().to_str().map(String::from) else { continue };
                if is_valid_conflict_filename(&name) {
                    paths.push((format!("{CONFLICTS_DIRNAME}/{name}"), copy.path()));
                }
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    paths.sort();

    let mut scan = Scan::default();
    for (name, path) in paths {
        let is_note = is_valid_note_filename(&name);
        match read_patiently(&path) {
            Ok(None) => {}
            Ok(Some(entry)) if is_readable_text(&entry.bytes) => {
                scan.note_count += u32::from(is_note);
                if keep {
                    scan.files.insert(name, entry);
                }
            }
            // Damaged or locked: named, and left out, so a backup never holds something that can't be put back.
            Ok(Some(_)) | Err(_) => {
                scan.note_count += u32::from(is_note);
                scan.unreadable.push(name);
            }
        }
    }
    Ok(scan)
}

pub(super) fn check_notes_at(root: &Path) -> Result<NotesCheck, String> {
    let scan = scan_at(root, false)?;
    let agenda_ms = fs::metadata(root.join(".agenda.json")).and_then(|m| m.modified()).ok().and_then(system_ms);
    Ok(NotesCheck { note_count: scan.note_count, unreadable: scan.unreadable, agenda_ms })
}

fn system_ms(t: SystemTime) -> Option<i64> {
    t.duration_since(UNIX_EPOCH).ok().map(|d| d.as_millis() as i64)
}

// --- The zip file ----------------------------------------------------------

fn is_backup_entry(name: &str) -> bool {
    is_valid_note_filename(name)
        || name == SAVED_SEARCHES_FILENAME
        || name.strip_prefix(CONFLICTS_DIRNAME).and_then(|r| r.strip_prefix('/')).is_some_and(is_valid_conflict_filename)
}

fn zip_time(t: Option<SystemTime>) -> zip::DateTime {
    let t: chrono::DateTime<Local> = t.unwrap_or_else(SystemTime::now).into();
    zip::DateTime::from_date_and_time(
        t.year().clamp(1980, 2107) as u16,
        t.month() as u8,
        t.day() as u8,
        t.hour() as u8,
        t.minute() as u8,
        t.second() as u8,
    )
    .unwrap_or_default()
}

fn pack(files: &BTreeMap<String, Entry>) -> Result<Vec<u8>, String> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, entry) in files {
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .last_modified_time(zip_time(entry.modified));
        zip.start_file(name.as_str(), options).map_err(|e| e.to_string())?;
        zip.write_all(&entry.bytes).map_err(|e| e.to_string())?;
    }
    zip.finish().map(Cursor::into_inner).map_err(|e| e.to_string())
}

/// Reads a whole backup, checksums included. Entries ChronoNote did not write are ignored, so a zip can never name a
/// path outside the notes folder.
fn unpack(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>, String> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|e| e.to_string())?;
    let mut out = BTreeMap::new();
    for i in 0..zip.len() {
        let file = zip.by_index(i).map_err(|e| e.to_string())?;
        let name = file.name().map_err(|e| e.to_string())?.into_owned();
        if !is_backup_entry(&name) {
            continue;
        }
        let mut content = vec![];
        file.take(MAX_ENTRY_BYTES + 1).read_to_end(&mut content).map_err(|e| e.to_string())?;
        if content.len() as u64 > MAX_ENTRY_BYTES {
            return Err(format!("{name} is too large"));
        }
        out.insert(name, content);
    }
    Ok(out)
}

fn same_content(packed: &BTreeMap<String, Vec<u8>>, files: &BTreeMap<String, Entry>) -> bool {
    packed.len() == files.len() && files.iter().all(|(name, e)| packed.get(name) == Some(&e.bytes))
}

/// Writes `bytes` under `name`, which only exists once what is on the disk was read back and equals `bytes`. Not
/// `atomic_write`: that holds the lock every note save needs, and a USB stick is slow.
fn write_checked(dir: &Path, name: &str, bytes: &[u8]) -> Result<(), String> {
    let mut tmp = tempfile::Builder::new().prefix(".chrono-").suffix(".tmp").tempfile_in(dir).map_err(|e| e.to_string())?;
    tmp.write_all(bytes).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    if fs::read(tmp.path()).map_err(|e| e.to_string())? != bytes {
        return Err("the backup file read back differently".into());
    }
    tmp.persist(dir.join(name)).map(|_| ()).map_err(|e| e.error.to_string())
}

// --- Which backups there are, and which are kept ---------------------------

fn backup_name(at: NaiveDateTime) -> String {
    at.format("chrononote-%Y-%m-%d-%H%M%S.zip").to_string()
}

fn parse_backup_name(name: &str) -> Option<NaiveDateTime> {
    let at = NaiveDateTime::parse_from_str(name, "chrononote-%Y-%m-%d-%H%M%S.zip").ok()?;
    // The parser accepts "2026-1-2" too; only our own spelling is ours to read or delete.
    (backup_name(at) == name).then_some(at)
}

/// The backups in `dir`, newest first.
fn backups_in(dir: &Path) -> Vec<NaiveDateTime> {
    let mut found: Vec<NaiveDateTime> = fs::read_dir(dir)
        .map(|entries| entries.flatten().filter_map(|e| parse_backup_name(e.file_name().to_str()?)).collect())
        .unwrap_or_default();
    found.sort_unstable_by(|a, b| b.cmp(a));
    found
}

/// The month or year whose newest backup stands in for `at` once it is too old to keep on its own.
fn period(at: NaiveDateTime, now: NaiveDateTime) -> (i32, u32) {
    if (now - at).num_days() <= KEEP_MONTHLY_DAYS { (at.year(), at.month()) } else { (at.year(), 0) }
}

/// `all` newest first. Returns the ones to drop, each with the backup that stands in for it.
fn to_drop(all: &[NaiveDateTime], now: NaiveDateTime) -> Vec<(NaiveDateTime, NaiveDateTime)> {
    all.iter()
        .enumerate()
        .filter(|(i, at)| *i >= KEEP_ALL_DAYS as usize && (now - **at).num_days() > KEEP_ALL_DAYS)
        .filter_map(|(_, at)| {
            let p = period(*at, now);
            let newest = all.iter().find(|x| x.year() == p.0 && (p.1 == 0 || x.month() == p.1))?;
            (newest != at).then_some((*at, *newest))
        })
        .collect()
}

/// Deletes the backups that are not kept, but only where the one standing in for them can be read and has notes in it.
fn clean_up(dir: &Path, now: NaiveDateTime) {
    let mut good: HashMap<NaiveDateTime, bool> = HashMap::new();
    for (old, keeper) in to_drop(&backups_in(dir), now) {
        let ok = *good
            .entry(keeper)
            .or_insert_with(|| fs::read(dir.join(backup_name(keeper))).is_ok_and(|b| unpack(&b).is_ok_and(|e| e.keys().any(|n| is_valid_note_filename(n)))));
        if ok {
            let _ = fs::remove_file(dir.join(backup_name(old)));
        }
    }
    remove_leftovers(dir);
}

/// Half-written files of a run that was cut off. A day old, so another computer's copy in progress is left alone.
fn remove_leftovers(dir: &Path) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| SystemTime::now().duration_since(t).ok())
            .is_some_and(|age| age > Duration::from_secs(24 * 60 * 60));
        if old && name.starts_with(".chrono-") && name.ends_with(".tmp") {
            let _ = fs::remove_file(entry.path());
        }
    }
}

// --- State -----------------------------------------------------------------

/// The backups of one notes folder: `<data>/backups/<16 hex>/`.
fn backups_dir_at(data_dir: &Path, root: &Path) -> PathBuf {
    per_folder_path_at(data_dir, "backups", root).with_extension("")
}

/// Its folder in the second place, named so a person recognises it: `<second>/ChronoNote backup/<folder>-<8 hex>/`.
fn second_dir_at(second: &Path, data_dir: &Path, root: &Path) -> PathBuf {
    let own = backups_dir_at(data_dir, root);
    let hex: String = own.file_name().and_then(|n| n.to_str()).unwrap_or("notes").chars().take(8).collect();
    let folder = root.file_name().and_then(|n| n.to_str()).unwrap_or("Notes");
    second.join(SECOND_DIRNAME).join(format!("{folder}-{hex}"))
}

pub(super) fn backup_status_at(data_dir: &Path, root: &Path) -> BackupStatus {
    fs::read_to_string(backups_dir_at(data_dir, root).join(STATE_FILENAME))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn write_status(dir: &Path, status: &BackupStatus) {
    let result = serde_json::to_string_pretty(status)
        .map_err(|e| e.to_string())
        .and_then(|raw| atomic_write(&dir.join(STATE_FILENAME), raw.as_bytes()).map_err(|e| e.to_string()));
    if let Err(e) = result {
        crate::applog::write("WARN", &format!("backup state not written: {e}"));
    }
}

fn is_today(ms: Option<i64>, now: chrono::DateTime<Local>) -> bool {
    ms.and_then(|ms| Local.timestamp_millis_opt(ms).single()).is_some_and(|t| t.date_naive() == now.date_naive())
}

// --- Making a backup -------------------------------------------------------

/// Makes today's backup if there is none yet (`force`: also if there is), then brings the second folder up to date.
/// Never fails as a whole: what went wrong is in the status.
pub(super) fn run_backup_at(
    data_dir: &Path,
    root: &Path,
    second: Option<&Path>,
    now: chrono::DateTime<Local>,
    force: bool,
) -> BackupStatus {
    let _guard = BACKUP_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let dir = backups_dir_at(data_dir, root);
    let mut status = backup_status_at(data_dir, root);
    status.since_ms.get_or_insert(now.timestamp_millis());

    if force || status.error.is_some() || !is_today(status.checked_ms, now) {
        let scanned = scan_at(root, true);
        if let Ok(scan) = &scanned {
            status.unreadable = scan.unreadable.clone(); // also when no backup comes of it
        }
        match scanned.and_then(|scan| back_up(&dir, scan, now)) {
            Ok(scan) => {
                status.error = None;
                status.checked_ms = Some(now.timestamp_millis());
                status.note_count = scan.note_count;
                // While a note can't be read, an older backup may hold its only good copy.
                if status.unreadable.is_empty() {
                    clean_up(&dir, now.naive_local());
                } else {
                    crate::applog::write("WARN", &format!("backup: {} file(s) could not be read", status.unreadable.len()));
                }
            }
            Err(e) => {
                crate::applog::write("WARN", &format!("backup failed: {e}"));
                status.error = Some(e);
            }
        }
        write_status(&dir, &status);
    }

    match second {
        None => {
            if status.second_ms.is_some() || status.second_error.is_some() {
                status.second_ms = None;
                status.second_error = None;
                write_status(&dir, &status);
            }
        }
        Some(second) if force || status.second_error.is_some() || !is_today(status.second_ms, now) => {
            let target = second_dir_at(second, data_dir, root);
            match copy_to_second(&dir, second, &target, now.naive_local(), status.error.is_none() && status.unreadable.is_empty()) {
                Ok(()) => {
                    status.second_ms = Some(now.timestamp_millis());
                    status.second_error = None;
                }
                Err(e) => status.second_error = Some(e),
            }
            write_status(&dir, &status);
        }
        Some(_) => {}
    }
    status
}

fn back_up(dir: &Path, scan: Scan, now: chrono::DateTime<Local>) -> Result<Scan, String> {
    let existing = backups_in(dir);
    // Notes decide, not files: saved searches and conflict copies can outlive every note.
    if !scan.files.keys().any(|n| is_valid_note_filename(n)) {
        if scan.unreadable.iter().any(|n| is_valid_note_filename(n)) {
            return Err("unreadable".into());
        }
        // A new user has nothing to back up yet. A folder that had notes before is not "nothing to do".
        return if existing.is_empty() { Ok(scan) } else { Err("folder-empty".into()) };
    }
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;

    // Compare with the newest one that is not from the future (a clock that was wrong for a while).
    let stamp = now.naive_local().with_nanosecond(0).unwrap_or(now.naive_local());
    let newest = existing.iter().find(|at| **at <= stamp);
    let unchanged = newest.is_some_and(|at| {
        fs::read(dir.join(backup_name(*at)))
            .ok()
            .and_then(|b| unpack(&b).ok())
            .is_some_and(|packed| same_content(&packed, &scan.files))
    });
    if unchanged {
        return Ok(scan);
    }

    let bytes = pack(&scan.files)?;
    if !same_content(&unpack(&bytes)?, &scan.files) {
        return Err("the backup did not match the notes".into());
    }
    let mut at = stamp;
    while dir.join(backup_name(at)).exists() {
        at += chrono::Duration::seconds(1);
    }
    write_checked(dir, &backup_name(at), &bytes)?;
    Ok(scan)
}

/// Copies what the second folder lacks and applies the same clean-up there. Two computers may share it.
fn copy_to_second(dir: &Path, second: &Path, target: &Path, now: NaiveDateTime, clean: bool) -> Result<(), String> {
    if !second.is_dir() {
        return Err("folder-missing".into());
    }
    fs::create_dir_all(target).map_err(|e| e.to_string())?;
    let own = backups_in(dir);
    let union: BTreeSet<NaiveDateTime> = own.iter().chain(backups_in(target).iter()).copied().collect();
    let all: Vec<NaiveDateTime> = union.into_iter().rev().collect();
    let dropped: BTreeSet<NaiveDateTime> = to_drop(&all, now).into_iter().map(|(old, _)| old).collect();
    for at in own.iter().filter(|at| !dropped.contains(at)) {
        let name = backup_name(*at);
        let (from, to) = (dir.join(&name), target.join(&name));
        let size = |p: &Path| fs::metadata(p).map(|m| m.len()).ok();
        if size(&from) == size(&to) {
            continue;
        }
        let bytes = fs::read(&from).map_err(|e| e.to_string())?;
        if unpack(&bytes).is_ok() {
            write_checked(target, &name, &bytes)?;
            continue;
        }
        // Our own file got damaged: never over the good copy, but the other way round.
        crate::applog::write("WARN", &format!("backup: {name} is damaged"));
        if let Some(good) = fs::read(&to).ok().filter(|b| unpack(b).is_ok()) {
            write_checked(dir, &name, &good)?;
        }
    }
    if clean {
        clean_up(target, now);
    }
    Ok(())
}

// --- Looking into a backup, and restoring ----------------------------------

pub(super) fn list_backups_at(data_dir: &Path, root: &Path, second: Option<&Path>) -> Vec<BackupFile> {
    let own_dir = backups_dir_at(data_dir, root);
    let mut found: BTreeMap<NaiveDateTime, (PathBuf, bool)> = BTreeMap::new();
    if let Some(second) = second {
        let dir = second_dir_at(second, data_dir, root);
        found.extend(backups_in(&dir).into_iter().map(|at| (at, (dir.join(backup_name(at)), true))));
    }
    found.extend(backups_in(&own_dir).into_iter().map(|at| (at, (own_dir.join(backup_name(at)), false))));
    found
        .into_iter()
        .rev()
        .map(|(at, (path, second_only))| BackupFile {
            saved_ms: Local.from_local_datetime(&at).earliest().map_or(at.and_utc().timestamp_millis(), |t| t.timestamp_millis()),
            size_bytes: fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
            path: path.to_string_lossy().into_owned(),
            second_only,
        })
        .collect()
}

/// The notes in a backup, as text. Anything that is not text is left out: it could not be put back as a note.
fn notes_in(path: &Path) -> Result<BTreeMap<String, String>, String> {
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    Ok(unpack(&bytes)?
        .into_iter()
        .filter(|(name, bytes)| is_valid_note_filename(name) && is_readable_text(bytes))
        .filter_map(|(name, bytes)| Some((name, normalize_note_text(&String::from_utf8(bytes).ok()?).into_owned())))
        .collect())
}

fn line_count(text: &str) -> u32 {
    text.trim_end().lines().count() as u32
}

pub(super) fn compare_backup_at(root: &Path, path: &Path) -> Result<BackupComparison, String> {
    let then = notes_in(path)?;
    let now = match scan_at(root, true) {
        // The whole folder is gone: everything in the backup is missing.
        Err(e) if e == "folder-missing" => Scan::default(),
        other => other?,
    };
    let mut differences = vec![];
    for (filename, text) in &then {
        let lines_then = line_count(text);
        if now.unreadable.contains(filename) {
            differences.push(BackupDifference {
                filename: filename.clone(),
                kind: BackupDifferenceKind::Unreadable,
                lines_now: 0,
                lines_then,
            });
            continue;
        }
        let current = now.files.get(filename).and_then(|e| std::str::from_utf8(&e.bytes).ok()).map(normalize_note_text);
        let (kind, lines_now) = match &current {
            // An empty note and no note are the same to the user.
            None if text.trim().is_empty() => continue,
            None => (BackupDifferenceKind::Missing, 0),
            // A line end more or less at the end is not a difference worth a row.
            Some(c) if c.trim_end() == text.trim_end() => continue,
            Some(c) => (BackupDifferenceKind::Different, line_count(c)),
        };
        differences.push(BackupDifference { filename: filename.clone(), kind, lines_now, lines_then });
    }
    differences.reverse(); // newest day first
    let only_now = now.files.keys().chain(&now.unreadable).filter(|n| is_valid_note_filename(n) && !then.contains_key(*n));
    Ok(BackupComparison { note_count: then.len() as u32, only_now: only_now.count() as u32, differences })
}

pub(super) fn read_backup_note_at(path: &Path, filename: &str) -> Result<String, String> {
    notes_in(path)?.remove(filename).ok_or_else(|| format!("{filename} is not in this backup"))
}

pub(super) fn restore_from_backup_at(root: &Path, path: &Path, filenames: &[String]) -> Result<BackupRestoreResult, String> {
    let notes = notes_in(path)?;
    let searches = unpack(&fs::read(path).map_err(|e| e.to_string())?)?.remove(SAVED_SEARCHES_FILENAME);
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let mut result = BackupRestoreResult::default();
    for filename in filenames {
        let Some(text) = notes.get(filename) else {
            result.failed.push(filename.clone());
            continue;
        };
        match restore_note(root, filename, text) {
            Ok(()) => result.restored.push(filename.clone()),
            Err(e) => {
                crate::applog::write("WARN", &format!("restore of {filename} failed: {e}"));
                result.failed.push(filename.clone());
            }
        }
    }
    // The saved searches come along only where there are none, for instance on a new computer.
    let target = root.join(SAVED_SEARCHES_FILENAME);
    if let Some(searches) = searches.filter(|_| !target.exists()) {
        // The notes are back already; that must not be reported as a failure.
        if let Err(e) = atomic_write(&target, &searches) {
            crate::applog::write("WARN", &format!("restore of the saved searches failed: {e}"));
        }
    }
    Ok(result)
}

/// Puts one note back. The text of now becomes an earlier version first; if that can't be kept, nothing is replaced.
fn restore_note(root: &Path, filename: &str, text: &str) -> Result<(), String> {
    let _guard = NOTE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let target = resolve_workspace_path(root, Path::new(filename)).map_err(String::from)?;
    match read_patiently(&target) {
        Ok(None) => {}
        Ok(Some(entry)) if is_readable_text(&entry.bytes) => {
            let current = String::from_utf8(entry.bytes).map_err(|e| e.to_string())?;
            if !current.trim().is_empty() {
                keep_version_at(root, filename, &current)?;
            }
        }
        Ok(Some(_)) | Err(_) => {
            // Can't be kept as a version, so the file itself is set aside next to the note.
            quarantine_corrupt_file(&target);
            if target.exists() {
                return Err("the file of now can't be read or moved".into());
            }
        }
    }
    atomic_write(&target, text.as_bytes()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::versions::{list_versions_at, read_version_at};
    use tempfile::{TempDir, tempdir};

    struct Place {
        dir: TempDir,
    }

    impl Place {
        fn new() -> Self {
            let p = Place { dir: tempdir().unwrap() };
            fs::create_dir_all(p.root()).unwrap();
            fs::create_dir_all(p.data()).unwrap();
            p
        }
        fn root(&self) -> PathBuf {
            self.dir.path().join("Notes")
        }
        fn data(&self) -> PathBuf {
            self.dir.path().join("data")
        }
        fn second(&self) -> PathBuf {
            self.dir.path().join("stick")
        }
        fn backups(&self) -> PathBuf {
            backups_dir_at(&self.data(), &self.root())
        }
        fn note(&self, day: &str, text: &str) {
            fs::write(self.root().join(format!("{day}.txt")), text).unwrap();
        }
        fn run(&self, now: &str) -> BackupStatus {
            run_backup_at(&self.data(), &self.root(), None, at(now), false)
        }
        fn run_with_second(&self, now: &str) -> BackupStatus {
            run_backup_at(&self.data(), &self.root(), Some(&self.second()), at(now), false)
        }
        fn newest(&self) -> PathBuf {
            self.backups().join(backup_name(backups_in(&self.backups())[0]))
        }
    }

    fn naive(s: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M").unwrap()
    }
    fn at(s: &str) -> chrono::DateTime<Local> {
        Local.from_local_datetime(&naive(s)).earliest().unwrap()
    }

    #[test]
    fn a_backup_holds_the_notes_the_searches_and_the_conflict_copies_and_nothing_else() {
        let p = Place::new();
        p.note("2026-12-01", "één\r\ntwo");
        p.note("2026-12-02", "");
        fs::write(p.root().join(SAVED_SEARCHES_FILENAME), "a search").unwrap();
        fs::create_dir_all(p.root().join(CONFLICTS_DIRNAME)).unwrap();
        fs::write(p.root().join(CONFLICTS_DIRNAME).join("2026-12-01-101010.txt"), "mine").unwrap();
        fs::write(p.root().join("other.txt"), "not ours").unwrap();
        fs::write(p.root().join(".chrononote-session.json"), "{}").unwrap();

        let status = p.run("2026-12-22 08:14");
        assert_eq!(status.error, None);
        assert_eq!(status.note_count, 2);
        assert_eq!(status.checked_ms, Some(at("2026-12-22 08:14").timestamp_millis()));
        assert_eq!(backup_status_at(&p.data(), &p.root()), status);

        let packed = unpack(&fs::read(p.newest()).unwrap()).unwrap();
        assert_eq!(
            packed.keys().map(String::as_str).collect::<Vec<_>>(),
            [".chrononote-conflicts/2026-12-01-101010.txt", ".chrononote-searches.txt", "2026-12-01.txt", "2026-12-02.txt"]
        );
        // Byte for byte, line ends included.
        assert_eq!(packed["2026-12-01.txt"], "één\r\ntwo".as_bytes());
    }

    #[test]
    fn one_backup_a_day_and_none_for_an_unchanged_day() {
        let p = Place::new();
        p.note("2026-12-01", "one");
        p.run("2026-12-20 08:00");
        p.note("2026-12-01", "one, changed");
        p.run("2026-12-20 17:00");
        assert_eq!(backups_in(&p.backups()).len(), 1, "once a day");

        p.run("2026-12-21 08:00");
        assert_eq!(backups_in(&p.backups()).len(), 2);
        let status = p.run("2026-12-22 08:00");
        assert_eq!(backups_in(&p.backups()).len(), 2, "nothing changed, no new file");
        assert_eq!(status.checked_ms, Some(at("2026-12-22 08:00").timestamp_millis()), "but it was checked");

        p.note("2026-12-22", "now");
        run_backup_at(&p.data(), &p.root(), None, at("2026-12-22 09:00"), true);
        assert_eq!(backups_in(&p.backups()).len(), 3, "Back up now does not wait for tomorrow");
    }

    #[test]
    fn a_damaged_newest_backup_is_replaced_even_on_an_unchanged_day() {
        let p = Place::new();
        p.note("2026-12-01", &"a line of text\n".repeat(50));
        p.run("2026-12-20 08:00");
        let mut bytes = fs::read(p.newest()).unwrap();
        bytes[60] ^= 0xff;
        fs::write(p.newest(), &bytes).unwrap();
        assert!(unpack(&bytes).is_err(), "the checksum notices one wrong byte");

        p.run("2026-12-21 08:00");
        assert_eq!(backups_in(&p.backups()).len(), 2);
        assert!(unpack(&fs::read(p.newest()).unwrap()).is_ok());
    }

    #[test]
    fn a_half_written_backup_is_an_error_not_a_crash_and_leftovers_are_removed_after_a_day() {
        let p = Place::new();
        p.note("2026-12-01", "text");
        p.run("2026-12-20 08:00");
        let bytes = fs::read(p.newest()).unwrap();
        for cut in [0, 1, 21, bytes.len() / 2, bytes.len() - 1] {
            assert!(unpack(&bytes[..cut]).is_err(), "cut at {cut}");
        }
        let fresh = p.backups().join(".chrono-abc.tmp");
        let old = p.backups().join(".chrono-old.tmp");
        fs::write(&fresh, "x").unwrap();
        fs::write(&old, "x").unwrap();
        let two_days_ago = SystemTime::now() - Duration::from_secs(48 * 3600);
        fs::File::options().write(true).open(&old).unwrap().set_modified(two_days_ago).unwrap();
        p.run("2026-12-21 08:00");
        assert!(fresh.exists());
        assert!(!old.exists());
    }

    #[test]
    fn a_missing_or_emptied_notes_folder_is_reported_and_costs_no_backup() {
        let p = Place::new();
        assert_eq!(p.run("2026-12-19 08:00").error, None, "a new user has nothing to back up");
        p.note("2026-12-01", "text");
        let first = p.run("2026-12-20 08:00");

        fs::remove_file(p.root().join("2026-12-01.txt")).unwrap();
        let emptied = p.run("2026-12-21 08:00");
        assert_eq!(emptied.error.as_deref(), Some("folder-empty"));
        assert_eq!(emptied.checked_ms, first.checked_ms, "the last good backup keeps its own time");

        fs::remove_dir_all(p.root()).unwrap();
        assert_eq!(p.run("2026-12-22 08:00").error.as_deref(), Some("folder-missing"));
        assert_eq!(backups_in(&p.backups()).len(), 1);

        // Back again: the same day still gets its backup.
        fs::create_dir_all(p.root()).unwrap();
        p.note("2026-12-22", "text");
        assert_eq!(p.run("2026-12-22 09:00").error, None);
        assert_eq!(backups_in(&p.backups()).len(), 2);
    }

    #[test]
    fn a_backup_that_cannot_be_written_is_reported() {
        let p = Place::new();
        p.note("2026-12-01", "text");
        // A file where the folder should be: every write below it fails, as on a full or read-only disk.
        fs::create_dir_all(p.backups().parent().unwrap()).unwrap();
        fs::write(p.backups(), "in the way").unwrap();
        let status = p.run("2026-12-20 08:00");
        assert!(status.error.is_some());
        assert_eq!(status.checked_ms, None);
    }

    #[test]
    fn a_note_that_cannot_be_read_is_named_and_stops_the_clean_up() {
        let p = Place::new();
        p.note("2026-01-01", "text");
        p.note("2026-01-02", "will break");
        // 40 daily backups, long ago.
        for i in 0..40 {
            p.note("2026-01-01", &format!("text {i}"));
            let day = at("2026-01-10 08:00") + chrono::Duration::days(i);
            run_backup_at(&p.data(), &p.root(), None, day, false);
        }
        let before = backups_in(&p.backups()).len();
        for damaged in [&b"\xff\xfe\x00broken"[..], &[0u8; 64][..]] {
            fs::write(p.root().join("2026-01-02.txt"), damaged).unwrap();
            p.note("2026-01-01", &format!("changed {}", damaged.len()));
            let status = run_backup_at(&p.data(), &p.root(), None, at("2026-12-22 08:00"), true);
            assert_eq!(status.unreadable, ["2026-01-02.txt"]);
            assert_eq!(status.note_count, 2);
            assert!(backups_in(&p.backups()).len() > before, "nothing cleaned up");
        }
        assert_eq!(check_notes_at(&p.root()).unwrap().unreadable, ["2026-01-02.txt"]);

        p.note("2026-01-02", "whole again");
        p.run("2026-12-23 08:00");
        assert!(backups_in(&p.backups()).len() < before);
    }

    #[test]
    fn keeps_thirty_days_then_one_a_month_then_one_a_year() {
        let now = naive("2026-12-22 08:00");
        let all: Vec<NaiveDateTime> = (0..1200).map(|i| now - chrono::Duration::days(i)).collect();
        let dropped: BTreeSet<NaiveDateTime> = to_drop(&all, now).into_iter().map(|(d, _)| d).collect();
        let kept: Vec<String> =
            all.iter().filter(|d| !dropped.contains(d)).map(|d| d.format("%Y-%m-%d").to_string()).collect();
        assert_eq!(kept[..31].last().unwrap(), "2026-11-22");
        assert_eq!(
            kept[31..],
            [
                "2026-10-31", "2026-09-30", "2026-08-31", "2026-07-31", "2026-06-30", "2026-05-31", "2026-04-30",
                "2026-03-31", "2026-02-28", "2026-01-31", "2025-12-31", "2024-12-31", "2023-12-31"
            ]
        );
    }

    #[test]
    fn a_clock_far_ahead_does_not_thin_out_the_last_thirty() {
        let start = naive("2026-12-22 08:00");
        let all: Vec<NaiveDateTime> = (0..30).map(|i| start - chrono::Duration::days(i)).collect();
        assert!(to_drop(&all, naive("2031-01-01 08:00")).is_empty());
    }

    #[test]
    fn older_backups_stay_while_the_one_standing_in_for_them_is_damaged() {
        let p = Place::new();
        for i in 0..45 {
            p.note("2026-01-01", &format!("text {i}"));
            // Added to the local time, not to the instant: the clock change of 29 March must not move the names.
            let day = naive("2026-03-01 08:00") + chrono::Duration::days(i);
            run_backup_at(&p.data(), &p.root(), None, at(&day.format("%Y-%m-%d %H:%M").to_string()), false);
        }
        let keeper = p.backups().join("chrononote-2026-03-31-080000.zip");
        assert!(keeper.exists());
        fs::write(keeper, "damaged").unwrap();
        let march = |p: &Place| backups_in(&p.backups()).iter().filter(|d| d.month() == 3).count();
        let before = march(&p);
        assert!(before > 10);
        p.run("2026-08-01 08:00");
        assert_eq!(march(&p), before);
    }

    #[test]
    fn the_second_folder_catches_up_when_it_is_back() {
        let p = Place::new();
        p.note("2026-12-01", "one");
        let away = p.run_with_second("2026-12-20 08:00");
        assert_eq!(away.error, None, "the backup itself is made");
        assert_eq!(away.second_error.as_deref(), Some("folder-missing"));
        assert!(!p.second().exists(), "never creates the chosen folder: a drive letter may be another drive now");

        p.note("2026-12-01", "two");
        p.run_with_second("2026-12-21 08:00");
        fs::create_dir_all(p.second()).unwrap();
        let back = p.run_with_second("2026-12-21 09:00");
        assert_eq!(back.second_error, None);
        assert_eq!(back.second_ms, Some(at("2026-12-21 09:00").timestamp_millis()));
        let there = second_dir_at(&p.second(), &p.data(), &p.root());
        assert_eq!(backups_in(&there), backups_in(&p.backups()));

        // Cut off half-way on the stick: written again.
        let name = backup_name(backups_in(&there)[0]);
        fs::write(there.join(&name), "half").unwrap();
        run_backup_at(&p.data(), &p.root(), Some(&p.second()), at("2026-12-21 10:00"), true);
        assert_eq!(fs::read(there.join(&name)).unwrap(), fs::read(p.newest()).unwrap());

        // The computer's own copies are gone: the list still offers those of the stick.
        fs::remove_dir_all(p.backups()).unwrap();
        let listed = list_backups_at(&p.data(), &p.root(), Some(&p.second()));
        assert_eq!(listed.len(), 2);
        assert!(listed.iter().all(|b| b.second_only));
        assert!(listed[0].saved_ms > listed[1].saved_ms);
    }

    #[test]
    fn removing_the_second_folder_clears_what_was_said_about_it() {
        let p = Place::new();
        p.note("2026-12-01", "one");
        assert!(p.run_with_second("2026-12-20 08:00").second_error.is_some());
        assert_eq!(p.run("2026-12-20 09:00").second_error, None);
    }

    #[test]
    fn compare_lists_only_what_differs_and_restore_puts_back_what_was_chosen() {
        let p = Place::new();
        for (day, text) in [("2026-12-01", "same"), ("2026-12-02", "a\nb\nc"), ("2026-12-03", "then\nthen"), ("2026-12-04", " \n")] {
            p.note(day, text);
        }
        p.note("2026-12-05", "good");
        p.run("2026-12-14 08:00");
        let zip = p.newest();
        fs::remove_file(p.root().join("2026-12-02.txt")).unwrap();
        fs::remove_file(p.root().join("2026-12-04.txt")).unwrap();
        p.note("2026-12-01", "same\r\n"); // other line ends, same note
        p.note("2026-12-03", "now");
        fs::write(p.root().join("2026-12-05.txt"), [0u8; 20]).unwrap();
        p.note("2026-12-15", "newer");

        let c = compare_backup_at(&p.root(), &zip).unwrap();
        let rows: Vec<_> = c.differences.iter().map(|d| (d.filename.as_str(), d.kind, d.lines_now, d.lines_then)).collect();
        assert_eq!(
            rows,
            [
                ("2026-12-05.txt", BackupDifferenceKind::Unreadable, 0, 1),
                ("2026-12-03.txt", BackupDifferenceKind::Different, 1, 2),
                ("2026-12-02.txt", BackupDifferenceKind::Missing, 0, 3),
            ]
        );
        assert_eq!((c.note_count, c.only_now), (5, 1));
        assert_eq!(read_backup_note_at(&zip, "2026-12-03.txt").unwrap(), "then\nthen");

        let chosen: Vec<String> =
            ["2026-12-02.txt", "2026-12-03.txt", "2026-12-05.txt", "2026-12-15.txt", "../evil.txt"].map(String::from).into();
        let r = restore_from_backup_at(&p.root(), &zip, &chosen).unwrap();
        assert_eq!(r.restored, ["2026-12-02.txt", "2026-12-03.txt", "2026-12-05.txt"]);
        assert_eq!(r.failed, ["2026-12-15.txt", "../evil.txt"]);
        let read = |n: &str| fs::read_to_string(p.root().join(n)).unwrap();
        assert_eq!(read("2026-12-03.txt"), "then\nthen");
        assert_eq!(read("2026-12-05.txt"), "good");
        assert_eq!(read("2026-12-15.txt"), "newer", "a note that is not in the backup stays");
        let versions = list_versions_at(&p.root(), "2026-12-03.txt").unwrap();
        assert_eq!(read_version_at(&p.root(), "2026-12-03.txt", &versions[0].name).unwrap(), "now");
        assert!(
            fs::read_dir(p.root()).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with("2026-12-05.txt.corrupt-")),
            "the unreadable file is set aside, not thrown away"
        );
    }

    #[test]
    fn restoring_into_a_folder_that_is_gone_brings_everything_back() {
        let p = Place::new();
        p.note("2026-12-01", "one");
        fs::write(p.root().join(SAVED_SEARCHES_FILENAME), "a search").unwrap();
        p.run("2026-12-14 08:00");
        fs::remove_dir_all(p.root()).unwrap();
        let c = compare_backup_at(&p.root(), &p.newest()).unwrap();
        assert_eq!(c.differences.len(), 1);
        restore_from_backup_at(&p.root(), &p.newest(), &["2026-12-01.txt".into()]).unwrap();
        assert_eq!(fs::read_to_string(p.root().join("2026-12-01.txt")).unwrap(), "one");
        assert_eq!(fs::read_to_string(p.root().join(SAVED_SEARCHES_FILENAME)).unwrap(), "a search");
    }

    #[test]
    fn a_foreign_zip_cannot_name_paths_outside_the_notes() {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for name in ["../2026-12-01.txt", "sub/2026-12-02.txt", "C:/2026-12-03.txt", ".chrononote-conflicts/../x.txt", "2026-12-04.txt"] {
            zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(b"x").unwrap();
        }
        let bytes = zip.finish().unwrap().into_inner();
        assert_eq!(unpack(&bytes).unwrap().keys().collect::<Vec<_>>(), ["2026-12-04.txt"]);
    }

    /// What the backup in `tests/fixtures/v0.42.0-1` holds: short, empty and long notes, the long one past the 32 KB
    /// that compression looks back.
    fn fixture_files() -> BTreeMap<String, Vec<u8>> {
        let long: String = (0..4000).map(|i| format!("> Action {i} for @name{} één\r\n", i * 7919 % 101)).collect();
        [
            ("2026-12-01.txt", "# Meeting\r\n- één\r\n> do it\r\n".to_string()),
            ("2026-12-02.txt", String::new()),
            ("2026-12-03.txt", long),
            (SAVED_SEARCHES_FILENAME, "a search\n".to_string()),
            (".chrononote-conflicts/2026-12-01-101010.txt", "mine".to_string()),
        ]
        .into_iter()
        .map(|(name, text)| (name.to_string(), text.into_bytes()))
        .collect()
    }

    /// Wrote that file, with the libraries of 0.42.0-1 (flate2 1.1.11, zip 9.10.0). Never run it again for that version:
    /// a backup made today has to open in every later ChronoNote.
    #[test]
    #[ignore = "writes the fixture"]
    fn write_the_backup_fixture() {
        let files = fixture_files().into_iter().map(|(name, bytes)| (name, Entry { bytes, modified: None })).collect();
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/v0.42.0-1");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("backup.zip"), pack(&files).unwrap()).unwrap();
    }

    #[test]
    fn a_backup_from_an_earlier_version_still_opens() {
        assert_eq!(unpack(include_bytes!("../../tests/fixtures/v0.42.0-1/backup.zip")).unwrap(), fixture_files());
    }

    #[test]
    fn only_our_own_file_names_are_backups() {
        assert!(parse_backup_name("chrononote-2026-12-22-081400.zip").is_some());
        for name in ["chrononote-2026-1-2-081400.zip", "chrononote-2026-12-22-081400 (1).zip", "holiday.zip", "state.json"] {
            assert!(parse_backup_name(name).is_none(), "{name}");
        }
    }

    #[test]
    fn a_folder_that_lost_its_notes_is_no_good_backup_whatever_else_is_in_it() {
        let p = Place::new();
        p.note("2026-12-01", "text");
        fs::write(p.root().join(SAVED_SEARCHES_FILENAME), "a search").unwrap();
        p.run("2026-12-21 09:00");
        fs::remove_file(p.root().join("2026-12-01.txt")).unwrap();
        let status = p.run("2026-12-22 09:00");
        assert_eq!(status.error.as_deref(), Some("folder-empty"));
        assert_eq!(status.checked_ms, Some(at("2026-12-21 09:00").timestamp_millis()));
        assert_eq!(backups_in(&p.backups()).len(), 1);
    }

    #[test]
    fn a_backup_without_notes_never_stands_in_for_one_with_notes() {
        let p = Place::new();
        p.note("2026-01-01", "text");
        p.run("2026-01-10 09:00");
        let searches = Entry { bytes: b"a search".to_vec(), modified: None };
        let empty = pack(&BTreeMap::from([(SAVED_SEARCHES_FILENAME.to_string(), searches)])).unwrap();
        fs::write(p.backups().join(backup_name(naive("2026-01-20 09:00"))), empty).unwrap();
        for day in 0..31 {
            let name = backup_name(naive("2026-05-01 09:00") + chrono::Duration::days(day));
            fs::copy(p.backups().join(backup_name(naive("2026-01-10 09:00"))), p.backups().join(name)).unwrap();
        }
        clean_up(&p.backups(), naive("2026-06-02 09:00"));
        assert!(p.backups().join(backup_name(naive("2026-01-10 09:00"))).exists());
    }

    #[test]
    fn names_the_notes_when_not_one_can_be_read() {
        let p = Place::new();
        p.note("2026-12-01", "text");
        p.run("2026-12-21 09:00");
        fs::write(p.root().join("2026-12-01.txt"), [0u8; 9]).unwrap();
        let status = p.run("2026-12-22 09:00");
        assert_eq!(status.error.as_deref(), Some("unreadable"));
        assert_eq!(status.unreadable, vec!["2026-12-01.txt"]);
    }

    #[test]
    fn a_damaged_backup_is_mended_from_the_second_folder_not_copied_over_it() {
        let p = Place::new();
        fs::create_dir_all(p.second()).unwrap();
        p.note("2026-12-01", "text");
        p.run_with_second("2026-12-21 09:00");
        let own = p.newest();
        let good = fs::read(&own).unwrap();
        fs::write(&own, &good[..good.len() / 2]).unwrap();
        p.note("2026-12-02", "more");
        let status = p.run_with_second("2026-12-22 09:00");
        assert_eq!(status.second_error, None);
        let copy = second_dir_at(&p.second(), &p.data(), &p.root()).join(own.file_name().unwrap());
        assert_eq!(fs::read(copy).unwrap(), good);
        assert_eq!(fs::read(own).unwrap(), good);
    }
}
