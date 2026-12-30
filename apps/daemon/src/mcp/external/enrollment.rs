//! Managed provisioning runs as the daemon user, after the management CLI
//! authenticates locally. Only public data crosses the operator channel.

use std::{
    io::{self, Read, Write},
    path::Path,
};

use anyhow::{ensure, Context, Result};
use octoboard_mcp_device::{DeviceKey, Nonce, Purpose};

use super::internet::{device_key, Profile, PROFILE_LIMIT};
use crate::{
    hostfs::replace::{replace_beside, Permissions},
    platform::fs,
};

#[derive(clap::Subcommand)]
pub(crate) enum Device {
    /// Print the public key as JSON. Create an identity only in an empty, private directory.
    Prepare,
    /// Read an enrollment nonce as JSON on stdin and print the proof for the operator.
    Prove { zone: String },
    /// Read a trusted profile on stdin. This does not approve a connection.
    Install { mode: ProfileKind },
}

#[derive(Clone, Copy, clap::ValueEnum)]
pub(crate) enum ProfileKind {
    Secure,
}

fn input(reader: impl Read, limit: u64) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(limit + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 <= limit, "MCP setup input is too large");
    Ok(bytes)
}

pub(crate) fn provision(
    directory: &Path,
    command: &Device,
    reader: impl Read,
    mut out: impl Write,
) -> Result<()> {
    if matches!(command, Device::Prepare) {
        fs::create_private_dir(directory)?;
    }
    ensure!(
        directory.symlink_metadata()?.is_dir() && fs::private_credentials_dir(directory),
        "Check ownership and permissions of the MCP directory"
    );
    match command {
        Device::Prepare => {
            fs::keep_private_below(directory)?;
            // An orphaned profile or any other remnant requires explicit recovery.
            // Creation never replaces a file even if two operators race.
            if directory.read_dir()?.next().transpose()?.is_none() {
                DeviceKey::create(&directory.join("device.key"))?;
            }
            let key = device_key(directory).context("Check the existing MCP device identity")?;
            writeln!(out, "{}", serde_json::to_string(&key.public_key())?)?;
        }
        Device::Prove { zone } => {
            ensure!(
                octoboard_mcp_device::valid_zone(zone),
                "Invalid MCP enrollment zone"
            );
            let nonce: Nonce = serde_json::from_slice(&input(reader, 512)?)?;
            let proof = device_key(directory)?.prove(nonce, Purpose::Enroll { zone });
            writeln!(out, "{}", serde_json::to_string(proof.as_slice())?)?;
        }
        Device::Install {
            mode: ProfileKind::Secure,
        } => {
            let bytes = input(reader, PROFILE_LIMIT)?;
            let profile = Profile::new(directory, &bytes)
                .map_err(|_| anyhow::anyhow!("Check the MCP profile and device identity"))?;
            let path = directory.join("secure.json");
            match fs::read_managed_secret(&path, PROFILE_LIMIT) {
                Ok(Some(_)) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                _ => anyhow::bail!("Cannot replace an inaccessible MCP profile"),
            }
            fs::keep_private_below(directory)?;
            replace_beside(&path, &bytes, Permissions::Private)?;
            ensure!(
                fs::read_managed_secret(&path, PROFILE_LIMIT)?.as_ref() == Some(&bytes),
                "Check the installed MCP profile permissions"
            );
            eprintln!("MCP profile fingerprint: {}", profile.fingerprint());
            writeln!(out, "{}", profile.label())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
