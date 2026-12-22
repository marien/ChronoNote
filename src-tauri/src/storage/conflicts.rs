//! §552: the copies in `.chrononote-conflicts/` ("keep my version", §94): listed on the Health page, compared with the
//! note, and moved to the trash. Written by `write_conflict_copy_at` in `notes.rs`.
//! §554: so are the second files the OneDrive program makes in the notes folder when a note changed on two computers.

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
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

/// `2026-09-07-LAPTOP.txt` in the notes folder itself: made by the OneDrive program, with the name of the computer whose
/// version it is. Somebody's own `2026-09-07-notes.txt` is not one, so a name with lower case letters only counts when it
/// is this computer's.
pub(super) fn synced_copy_of(name: &str) -> Option<String> {
    synced_copy_from(name, &std::env::var("COMPUTERNAME").unwrap_or_default())
}

fn synced_copy_from(name: &str, this_computer: &str) -> Option<String> {
    let filename = note_of(name)?;
    let computer = name.strip_suffix(".txt")?.get(10..)?.strip_prefix('-')?;
    // A second one for the same note ends in `-2`.
    let without_number = computer.rsplit_once('-').filter(|(_, n)| n.chars().all(|c| c.is_ascii_digit())).map_or(computer, |(c, _)| c);
    let ours = [computer, without_number].iter().any(|c| c.eq_ignore_ascii_case(this_computer));
    let upper = computer.chars().any(|c| c.is_ascii_uppercase())
        && computer.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '-');
    (ours || upper).then_some(filename)
}

/// `LAPTOP-4F2K`, `DESKTOP1`: names Windows gives have a digit and are not short.
fn has_computer_name(name: &str) -> bool {
    name.get(11..name.len() - 4).is_some_and(|c| c.len() >= 6 && c.chars().any(|c| c.is_ascii_digit()))
}

/// Where a copy is: the app's own folder, or the notes folder itself.
fn path_of(root: &Path, name: &str) -> Result<PathBuf, String> {
    let path_in = |dir: &Path| resolve_workspace_path(dir, Path::new(name)).map_err(String::from);
    let kept = path_in(&root.join(CONFLICTS_DIRNAME));
    if synced_copy_of(name).is_some() && !kept.as_ref().is_ok_and(|p| p.exists()) {
        return path_in(root);
    }
    kept
}

/// Newest first.
pub(super) fn list_conflict_copies_at(root: &Path) -> Result<Vec<ConflictCopy>, String> {
    let mut copies = vec![];
    add_copies(&root.join(CONFLICTS_DIRNAME), note_of, &mut copies)?;
    // Without the day's own note, only what really looks like a computer's name: `…-TODO.txt` is somebody's own file.
    let shown = |name: &str| synced_copy_of(name).filter(|note| root.join(note).exists() || has_computer_name(name));
    add_copies(root, shown, &mut copies)?;
    copies.sort_by(|a, b| b.saved_ms.cmp(&a.saved_ms).then_with(|| b.name.cmp(&a.name)));
    Ok(copies)
}

fn add_copies(dir: &Path, copy_of: impl Fn(&str) -> Option<String>, copies: &mut Vec<ConflictCopy>) -> Result<(), String> {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
    };
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let Some(name) = entry.file_name().to_str().map(String::from) else { continue };
        let Some(filename) = copy_of(&name) else { continue };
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
    Ok(())
}

pub(super) fn read_conflict_copy_at(root: &Path, name: &str) -> Result<String, String> {
    note_of(name).ok_or_else(|| format!("Invalid conflict-copy filename: {name}"))?;
    let text = fs::read_to_string(path_of(root, name)?).map_err(|e| e.to_string())?;
    Ok(normalize_note_text(&text).into_owned())
}

/// Into the trash as a deleted version of its note, where Settings lists it for 30 days.
pub(super) fn trash_conflict_copy_at(root: &Path, name: &str) -> Result<(), String> {
    let filename = note_of(name).ok_or_else(|| format!("Invalid conflict-copy filename: {name}"))?;
    let _guard = NOTE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let source = path_of(root, name)?;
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
    fn second_files_of_the_onedrive_program_are_copies_too() {
        for (name, computer) in [
            ("2026-12-03-LAPTOP-4F2K.txt", ""),
            ("2026-12-03-LAPTOP-4F2K-2.txt", ""),
            ("2026-12-03-Office-Pc.txt", "OFFICE-PC"),
            ("2026-12-03-Office-Pc-2.txt", "OFFICE-PC"),
        ] {
            assert_eq!(synced_copy_from(name, computer).as_deref(), Some("2026-12-03.txt"), "{name}");
        }
        for name in ["2026-12-03.txt", "2026-12-03-notes.txt", "2026-12-03-101010.txt", "2026-12-03-.txt", "LAPTOP.txt"] {
            assert_eq!(synced_copy_from(name, "OFFICE-PC"), None, "{name}");
        }

        let dir = tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("2026-12-03.txt"), "phone").unwrap();
        fs::write(root.join("2026-12-03-LAPTOP.txt"), "laptop").unwrap();
        fs::write(root.join("2026-12-04-TODO.txt"), "their own file, on a day without a note").unwrap();
        let copies = list_conflict_copies_at(root).unwrap();
        assert_eq!(copies.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["2026-12-03-LAPTOP.txt"]);
        assert_eq!(read_conflict_copy_at(root, "2026-12-03-LAPTOP.txt").unwrap(), "laptop");
        trash_conflict_copy_at(root, "2026-12-03-LAPTOP.txt").unwrap();
        assert!(list_conflict_copies_at(root).unwrap().is_empty());
        fs::write(root.join("2026-12-04-LAPTOP-4F2K.txt"), "the note itself was deleted").unwrap();
        assert_eq!(list_conflict_copies_at(root).unwrap().len(), 1);
        assert_eq!(fs::read_to_string(root.join("2026-12-03.txt")).unwrap(), "phone");
        assert_eq!(list_trash_at(root).unwrap().len(), 1);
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
