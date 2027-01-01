//! Paths use the editor's notation. A lone slash denotes the scene root.
use crate::{editor::Editor, files, select_objects};
use std::{collections::BTreeMap, io::Write, path::Path};

pub(super) fn branch(value: &str) -> Result<&str, String> {
    match value {
        "/" => Ok(""),
        "" => Err("Choose a collection path or use / for the scene root".into()),
        _ => Ok(value),
    }
}

pub(super) fn edit(input: &Path, output: &Path, args: &[String]) -> Result<(), String> {
    if files::extension(output) != "noetic" {
        return Err("Choose an unused .noetic output path".into());
    }
    let mut ed = Editor::new(files::load(input)?);
    let changed = match args {
        [action, path, objects @ ..] if action == "assign" && !objects.is_empty() => {
            select_objects(&mut ed, objects)?;
            ed.assign_collection(branch(path)?)?
        }
        [action, from, to] if action == "rename" => {
            ed.move_collection(branch(from)?, branch(to)?)?
        }
        [action, path] if matches!(action.as_str(), "show" | "hide") => {
            ed.show_collection(branch(path)?, action == "show")?
        }
        _ => {
            return Err("Use assign PATH OBJECT..., rename FROM TO, show PATH or hide PATH".into());
        }
    };
    files::save(&ed.state.scene, output, false)?;
    let unit = if changed == 1 { "object" } else { "objects" };
    println!("Updated {changed} {unit}");
    Ok(())
}

#[derive(Default)]
struct Counts {
    direct: usize,
    total: usize,
    visible: usize,
}

pub(super) fn list(input: &Path) -> Result<(), String> {
    let scene = files::load(input)?;
    // Accumulate every ancestor once per object, including implicit branches
    // with no direct members. No repeated full scans of the scene.
    let mut counts = BTreeMap::from([("", Counts::default())]);
    for object in &scene.objects {
        let mut path = object.collection.as_str();
        counts.entry(path).or_default().direct += 1;
        loop {
            let entry = counts.entry(path).or_default();
            entry.total += 1;
            entry.visible += usize::from(object.visible);
            if path.is_empty() {
                break;
            }
            path = path.rsplit_once('/').map_or("", |(parent, _)| parent);
        }
    }
    let mut out = std::io::stdout().lock();
    writeln!(out, "Collection\tDirect\tTotal\tVisible").map_err(|e| e.to_string())?;
    for (path, count) in counts {
        let path = if path.is_empty() { "/" } else { path };
        writeln!(
            out,
            "{path}\t{}\t{}\t{}",
            count.direct, count.total, count.visible
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}
