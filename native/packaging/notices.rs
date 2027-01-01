use serde::Deserialize;
use std::{collections::BTreeMap, fs, path::PathBuf, process::Command};

#[derive(Deserialize)]
struct Metadata {
    packages: Vec<Package>,
}

#[derive(Deserialize)]
struct Package {
    name: String,
    version: String,
    license: Option<String>,
    manifest_path: PathBuf,
    source: Option<String>,
}

fn mit_notice(id: &str) -> super::Result<String> {
    // The legacy objc2 grants have the same MIT terms as the project license.
    // Only those releases specify a copyright line. Do not infer one from authors.
    let source = match id {
        "objc-sys 0.3.5" => "objc-sys-0.3.5/LICENSE.txt",
        "objc2 0.5.3" => "objc2-0.5.3/LICENSE.txt",
        "block2 0.5.1" => "block2-0.5.1/LICENSE.txt",
        "objc2-app-kit 0.2.2"
        | "objc2-core-data 0.2.2"
        | "objc2-core-image 0.2.2"
        | "objc2-foundation 0.2.2"
        | "objc2-metal 0.2.2"
        | "objc2-quartz-core 0.2.2" => "frameworks-0.2.2/LICENSE.txt",
        "objc2 0.6.5" => "objc2-0.6.5/LICENSE.md",
        "block2 0.6.2" => "block2-0.6.2/LICENSE.md",
        "objc2-foundation 0.3.2" => "frameworks-0.3.2/LICENSE.md",
        "objc2-encode 4.1.0" => "objc2-encode-4.1.0/LICENSE.md",
        "dispatch 0.2.0" => "Cargo.toml",
        _ => return Err(format!("Review missing MIT text for {id}").into()),
    };
    let location = if source == "Cargo.toml" {
        "https://github.com/SSheldon/rust-dispatch/blob/master/Cargo.toml".to_owned()
    } else {
        format!("https://github.com/madsmtm/objc2/blob/{source}")
    };
    let copyright = if source.ends_with("LICENSE.txt") {
        "Copyright (c) Steven Sheldon\n\n"
    } else {
        ""
    };
    let (_, grant) = super::LICENSE
        .split_once("Permission is hereby")
        .ok_or("Missing MIT terms")?;
    Ok(format!(
        "{location}\n\nMIT License\n\n{copyright}Permission is hereby{grant}"
    ))
}

pub fn collect(host: &str) -> super::Result<String> {
    let metadata = Command::new(env!("CARGO"))
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .args([
            "metadata",
            "--locked",
            "--offline",
            "--format-version",
            "1",
            "--filter-platform",
            host,
        ])
        .output()?;
    if !metadata.status.success() {
        return Err(format!(
            "Cargo metadata failed: {}",
            String::from_utf8_lossy(&metadata.stderr)
        )
        .into());
    }
    let mut packages: Metadata = serde_json::from_slice(&metadata.stdout)?;
    packages
        .packages
        .sort_by(|a, b| (&a.name, &a.version).cmp(&(&b.name, &b.version)));
    let apache = packages
        .packages
        .iter()
        .find(|p| p.name == "serde")
        .ok_or("No serde Apache license available")?
        .manifest_path
        .with_file_name("LICENSE-APACHE");
    let boost = packages
        .packages
        .iter()
        .find(|p| p.name == "error-code" && p.license.as_deref() == Some("BSL-1.0"))
        .map(|p| p.manifest_path.with_file_name("LICENSE"));
    let mut notices = BTreeMap::<String, Vec<String>>::new();
    let mut text = String::from(
        "NoeticEngine third-party notices\n\nResolved Cargo packages for this platform, including build dependencies\n\n",
    );
    for package in packages.packages {
        if package.source.is_none() {
            continue;
        }
        let id = format!("{} {}", package.name, package.version);
        let license = package.license.as_deref().unwrap_or("See included license");
        text.push_str(&format!("{id}   {license}\n"));
        if package.name == "boolmesh" {
            text.push_str(&format!(
                "Unmodified source under MPL-2.0 is available from https://crates.io/api/v1/crates/boolmesh/{}/download\n",
                package.version
            ));
        }
        let dir = package
            .manifest_path
            .parent()
            .ok_or("Missing package directory")?;
        let mut files = Vec::new();
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().to_ascii_uppercase();
            if entry.file_type()?.is_file()
                && [
                    "LICENSE",
                    "LICENCE",
                    "COPYING",
                    "COPYRIGHT",
                    "UNLICENSE",
                    "NOTICE",
                    "PATENTS",
                ]
                .iter()
                .any(|prefix| name.starts_with(prefix))
            {
                files.push(entry.path());
            }
        }
        if files.is_empty() {
            // Some workspace crates publish only the SPDX expression, without the root grant.
            if (license.contains("Apache-2.0") && !license.contains(" AND "))
                || package.name == "epaint_default_fonts"
            {
                files.push(apache.clone());
            } else if id == "clipboard-win 5.5.1" && license == "BSL-1.0" {
                files.push(boost.clone().ok_or("Missing Boost 1.0 terms")?);
            } else if license == "MIT" {
                notices
                    .entry(mit_notice(&id)?)
                    .or_default()
                    .push(id.clone());
            } else {
                return Err(format!("Review missing license text for {id}").into());
            }
        }
        if package.name == "epaint_default_fonts" {
            for file in [
                "Hack-Regular.txt",
                "OFL.txt",
                "UFL.txt",
                "emoji-icon-font-mit-license.txt",
            ] {
                files.push(dir.join("fonts").join(file));
            }
        }
        for path in files {
            let body = fs::read_to_string(path)?;
            if body.trim().is_empty() {
                return Err(format!("Empty license for {id}").into());
            }
            notices.entry(body).or_default().push(id.clone());
        }
    }
    for (body, mut ids) in notices {
        ids.dedup();
        text.push_str(&format!(
            "\n----\n{}\n\n{}\n",
            ids.join(", "),
            body.trim_end()
        ));
    }
    Ok(text)
}
