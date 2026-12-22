//! §552: the copies in `.chrononote-conflicts/` ("keep my version", §94): listed on the Health page, compared with the
//! note, and moved to the trash. Written by `write_conflict_copy_at` in `notes.rs`.

use serde::Serialize;
use std::fs;
use std::path::Path;
use ts_rs::TS;
use super::disk::{NOTE_LOCK, resolve_workspace_path};
use super::notes::{CONFLICTS_DIRNAME, is_valid_conflict_filename, is_valid_note_filename, normalize_note_text};
use super::versions::TRASH_DIRNAME;

#[derive(Serialize, Clone, PartialEq, Debug, TS)]
#[serde(rename_all = "camelCase")]
pub struct ConflictCopy {
    pub name: String,
    /// The note it is a copy of.
    pub filename: String,
    pub saved_ms: i64,
    pub first_line: String,
}

/// `2026-09-07-143022.txt` is a copy of `2026-09-07.txt`. Files with another name are not ours.
fn note_of(name: &str) -> Option<String> {
    if !is_valid_conflict_filename(name) {
        return None;
    }
    let filename = format!("{}.txt", name.get(..10)?);
    is_valid_note_filename(&filename).then_some(filename)
}

/// Newest first.
pub(super) fn list_conflict_copies_at(root: &Path) -> Result<Vec<ConflictCopy>, String> {
    let entries = match fs::read_dir(root.join(CONFLICTS_DIRNAME)) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e.to_string()),
    };
    let mut copies = vec![];
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let Some(name) = entry.file_name().to_str().map(String::from) else { continue };
        let Some(filename) = note_of(&name) else { continue };
        let text = fs::read(entry.path()).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
        copies.push(ConflictCopy {
            filename,
            saved_ms: entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as i64),
            first_line: text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("").chars().take(80).collect(),
            name,
        });
    }
    copies.sort_by(|a, b| b.saved_ms.cmp(&a.saved_ms).then_with(|| b.name.cmp(&a.name)));
    Ok(copies)
}

pub(super) fn read_conflict_copy_at(root: &Path, name: &str) -> Result<String, String> {
    note_of(name).ok_or_else(|| format!("Invalid conflict-copy filename: {name}"))?;
    let path = resolve_workspace_path(&root.join(CONFLICTS_DIRNAME), Path::new(name)).map_err(String::from)?;
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    Ok(normalize_note_text(&text).into_owned())
}

/// Into the trash as a deleted version of its note, where Settings lists it for 30 days.
pub(super) fn trash_conflict_copy_at(root: &Path, name: &str) -> Result<(), String> {
    let filename = note_of(name).ok_or_else(|| format!("Invalid conflict-copy filename: {name}"))?;
    let _guard = NOTE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let source = resolve_workspace_path(&root.join(CONFLICTS_DIRNAME), Path::new(name)).map_err(String::from)?;
    let trash = root.join(TRASH_DIRNAME);
    fs::create_dir_all(&trash).map_err(|e| e.to_string())?;
    let mut at = chrono::Utc::now();
    let target = loop {
        let target = trash.join(format!("{}_{filename}", at.format("%Y%m%d-%H%M%S")));
        if !target.exists() {
            break target;
        }
        at += chrono::Duration::seconds(1);
    };
    fs::rename(&source, &target).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::notes::write_conflict_copy_at;
    use crate::storage::versions::list_trash_at;
    use tempfile::tempdir;

    #[test]
    fn lists_reads_and_trashes_a_copy() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        assert_eq!(list_conflict_copies_at(root).unwrap(), vec![]);
        write_conflict_copy_at(root, "2026-12-03-101010.txt", "\n  v done\r\nmore").unwrap();
        write_conflict_copy_at(root, "2026-12-03-101011.txt", "other").unwrap();
        write_conflict_copy_at(root, "notes.txt", "not dated").unwrap();

        let copies = list_conflict_copies_at(root).unwrap();
        assert_eq!(copies.len(), 2);
        let copy = copies.iter().find(|c| c.name == "2026-12-03-101010.txt").unwrap();
        assert_eq!((copy.filename.as_str(), copy.first_line.as_str()), ("2026-12-03.txt", "v done"));
        assert_eq!(read_conflict_copy_at(root, &copy.name).unwrap(), "\n  v done\nmore");

        for c in &copies {
            trash_conflict_copy_at(root, &c.name).unwrap();
        }
        assert_eq!(list_conflict_copies_at(root).unwrap(), vec![]);
        let trash = list_trash_at(root).unwrap();
        assert_eq!(trash.len(), 2, "two copies of one note in the same second both survive");
        assert!(trash.iter().all(|t| t.original_filename == "2026-12-03.txt"));
    }

    #[test]
    fn refuses_names_that_are_not_copies() {
        let dir = tempdir().unwrap();
        for name in ["../2026-12-03.txt", "..\\2026-12-03.txt", "x.txt", "é026-12-03-1.txt"] {
            assert!(read_conflict_copy_at(dir.path(), name).is_err(), "{name}");
            assert!(trash_conflict_copy_at(dir.path(), name).is_err(), "{name}");
        }
    }
}
