//! Build a development bundle from the adjacent native executable.
mod icon;
mod notices;

use std::{env, fs, path::Path, process::Command};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const LICENSE: &str = include_str!("../../LICENSE");
const VERSION: &str = env!("CARGO_PKG_VERSION");

fn run(command: &mut Command) -> Result<()> {
    let status = command.status()?;
    if !status.success() {
        return Err(format!(
            "{} failed with {status}",
            command.get_program().to_string_lossy()
        )
        .into());
    }
    Ok(())
}

fn png(path: &Path, size: u32) -> Result<()> {
    image::save_buffer(path, &icon::rgba(size), size, size, image::ColorType::Rgba8)?;
    Ok(())
}

fn mac_bundle(dir: &Path) -> Result<()> {
    let app = dir.join("NoeticEngine.app/Contents");
    let resources = app.join("Resources");
    let plist = app.join("Info.plist");
    fs::write(
        &plist,
        include_str!("Info.plist.in").replace("@VERSION@", VERSION),
    )?;
    run(Command::new("plutil").arg("-lint").arg(plist))?;
    let icons = tempfile::tempdir()?;
    let set = icons.path().join("NoeticEngine.iconset");
    fs::create_dir(&set)?;
    for size in [16, 32, 128, 256, 512] {
        png(&set.join(format!("icon_{size}x{size}.png")), size)?;
        png(&set.join(format!("icon_{size}x{size}@2x.png")), 2 * size)?;
    }
    run(Command::new("iconutil")
        .args(["-c", "icns", "-o"])
        .arg(resources.join("NoeticEngine.icns"))
        .arg(set))?;
    // Sign the complete local bundle, including its resources, without a developer identity.
    let bundle = dir.join("NoeticEngine.app");
    run(Command::new("codesign")
        .args(["--force", "--sign", "-", "--timestamp=none"])
        .arg(&bundle))?;
    run(Command::new("codesign")
        .args(["--verify", "--strict", "--deep"])
        .arg(bundle))
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn finder_binds_each_native_extension_to_its_editor() -> Result<()> {
    use serde_json::{Value, json};

    let parsed = Command::new("plutil")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .args(["-convert", "json", "-o", "-", "packaging/Info.plist.in"])
        .output()?;
    assert!(parsed.status.success());
    let plist: Value = serde_json::from_slice(&parsed.stdout)?;
    let bundle = plist["CFBundleIdentifier"].as_str().unwrap();
    let types = plist["UTExportedTypeDeclarations"].as_array().unwrap();
    let handlers = plist["CFBundleDocumentTypes"].as_array().unwrap();
    for (kind, extension) in [("project", "noetic"), ("sequence", "noeticcut")] {
        let id = format!("{bundle}.{kind}");
        let declaration = types.iter().find(|t| t["UTTypeIdentifier"] == id).unwrap();
        assert_eq!(
            declaration["UTTypeTagSpecification"]["public.filename-extension"],
            json!([extension])
        );
        let parents = declaration["UTTypeConformsTo"].as_array().unwrap();
        assert!(parents.contains(&json!("public.json")));
        assert!(parents.contains(&json!("public.data")));
        assert!(
            handlers
                .iter()
                .any(|h| h["LSItemContentTypes"] == json!([id])
                    && h["CFBundleTypeRole"] == "Editor"
                    && h["LSHandlerRank"] == "Owner")
        );
    }
    Ok(())
}

fn linux_bundle(dir: &Path) -> Result<()> {
    let icon = dir.join("share/icons/hicolor/512x512/apps");
    let desktop = dir.join("share/applications");
    let mime = dir.join("share/mime/packages");
    fs::create_dir_all(&mime)?;
    fs::write(
        mime.join("noeticengine.xml"),
        include_str!("noeticengine.xml"),
    )?;
    fs::create_dir_all(&icon)?;
    fs::create_dir_all(&desktop)?;
    png(&icon.join("noeticengine.png"), 512)?;
    fs::write(
        desktop.join("noeticengine.desktop"),
        include_str!("noeticengine.desktop"),
    )?;
    let archive = fs::File::create_new(dir.join("NoeticEngine.tar.gz"))?;
    let mut tar = Command::new("tar");
    tar.current_dir(dir).arg("--format=ustar");
    if cfg!(target_os = "macos") {
        tar.env("COPYFILE_DISABLE", "1").args([
            "--uid",
            "0",
            "--gid",
            "0",
            "--uname",
            "root",
            "--gname",
            "root",
            "--no-xattrs",
            "--no-mac-metadata",
        ]);
    } else {
        tar.args([
            "--sort=name",
            "--mtime=@0",
            "--owner=0",
            "--group=0",
            "--numeric-owner",
        ]);
    }
    run(tar.args(["-czf", "-", "bin", "share"]).stdout(archive))
}

#[test]
fn desktop_launcher_recognizes_both_document_types() {
    let desktop = include_str!("noeticengine.desktop");
    let xml = include_str!("noeticengine.xml");
    let types = desktop
        .lines()
        .find_map(|line| line.strip_prefix("MimeType="))
        .unwrap();
    assert!(desktop.lines().any(|line| line == "Exec=NoeticEngine %f"));
    for (kind, extension) in [("project", "noetic"), ("sequence", "noeticcut")] {
        let name = format!("application/x-noeticengine-{kind}");
        assert!(types.split(';').any(|entry| entry == name));
        let section = xml
            .split_once(&format!("<mime-type type=\"{name}\">"))
            .unwrap()
            .1;
        let definition = section.split_once("</mime-type>").unwrap().0;
        assert!(definition.contains(&format!("<glob pattern=\"*.{extension}\"/>")));
    }
}

fn main() -> Result<()> {
    let current = env::current_exe()?;
    let profile = current
        .parent()
        .and_then(Path::parent)
        .ok_or("Missing Cargo profile directory")?;
    let rustc =
        Path::new(env!("CARGO")).with_file_name(format!("rustc{}", env::consts::EXE_SUFFIX));
    let platform = Command::new(rustc)
        .args(["--print", "host-tuple"])
        .output()?;
    if !platform.status.success() {
        return Err("Could not determine Rust host".into());
    }
    let host = std::str::from_utf8(&platform.stdout)?.trim();
    let mut args = env::args_os().skip(1).peekable();
    let requested = if args.peek().is_some_and(|arg| arg == "--target") {
        args.next();
        Some(
            args.next()
                .ok_or("Specify the Rust target triple")?
                .into_string()
                .map_err(|_| "Invalid target")?,
        )
    } else {
        None
    };
    let target = requested.as_deref().unwrap_or(host);
    let os = match target {
        "x86_64-unknown-linux-gnu" | "aarch64-unknown-linux-gnu" => "linux",
        "x86_64-pc-windows-gnullvm" | "x86_64-pc-windows-msvc" | "aarch64-pc-windows-msvc" => {
            "windows"
        }
        _ if target == host => env::consts::OS,
        _ => return Err("Unsupported cross-build target".into()),
    };
    let directory = if requested.is_some() {
        profile
            .parent()
            .ok_or("Profile directory has no parent")?
            .join(target)
            .join(profile.file_name().ok_or("Missing profile name")?)
    } else {
        profile.to_owned()
    };
    let source = directory.join(if os == "windows" {
        "noeticengine.exe"
    } else {
        "noeticengine"
    });
    if !source.is_file() {
        return Err(format!("Build the noeticengine binary for {target} first").into());
    }
    let name = format!("NoeticEngine-{VERSION}-{target}");
    let destination = args
        .next()
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| profile.join(name));
    if args.next().is_some() {
        return Err("Usage: package [--target TRIPLE] [NEW_DIRECTORY]".into());
    }
    if destination.try_exists()? {
        return Err("Destination already exists. Specify a new directory after --".into());
    }
    let parent = destination
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let stage = tempfile::tempdir_in(parent)?;
    let dir = stage.path();
    let (binary, docs) = match os {
        "macos" => (
            "NoeticEngine.app/Contents/MacOS/NoeticEngine",
            "NoeticEngine.app/Contents/Resources",
        ),
        "windows" => ("NoeticEngine.exe", "."),
        "linux" => ("bin/NoeticEngine", "share/doc/noeticengine"),
        _ => return Err("Packaging supports macOS, Windows and Linux".into()),
    };
    let executable = dir.join(binary);
    let docs = dir.join(docs);
    fs::create_dir_all(executable.parent().unwrap())?;
    fs::create_dir_all(&docs)?;
    fs::copy(source, &executable)?;
    fs::write(docs.join("LICENSE.txt"), LICENSE)?;
    fs::write(
        docs.join("THIRD-PARTY-NOTICES.txt"),
        notices::collect(target)?,
    )?;
    if target == host {
        run(Command::new(&executable).arg("--version"))?;
    } else {
        println!("Cross build for {target}. Runtime tests require a compatible system.");
    }
    match os {
        "macos" => mac_bundle(dir)?,
        "linux" => linux_bundle(dir)?,
        _ => {}
    }
    fs::rename(stage.path(), &destination)?;
    println!("Packaged {}", destination.join(binary).display());
    Ok(())
}
