//! The table reader's process groups, over real processes.

use super::*;
use crate::test_support::{Children, PATIENCE};

/// What the table lists for `pid`, waited for up to [`PATIENCE`].
fn listed(pid: i32) -> ProcInfo {
    let deadline = std::time::Instant::now() + PATIENCE;
    loop {
        if let Some(info) = list().and_then(|all| all.into_iter().find(|info| info.pid == pid)) {
            return info;
        }
        assert!(std::time::Instant::now() < deadline, "{pid} never listed");
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

/// The group a process is listed in is the group it is in: its parent's, or the one it made
/// itself, named by the pid of its leader.
#[cfg(unix)]
#[test]
fn a_process_is_listed_with_its_process_group() {
    use std::os::unix::process::CommandExt;

    // SAFETY: `getpgrp` only reads this process's group.
    let own_group = unsafe { libc::getpgrp() };
    let mut inherits = std::process::Command::new("/bin/sleep");
    inherits.arg("300");
    let mut leads = std::process::Command::new("/bin/sleep");
    leads.arg("300").process_group(0);
    let inheriting = inherits.spawn().expect("sleep starts");
    let leading = leads.spawn().expect("sleep starts");
    let (inheriting_pid, leading_pid) = (inheriting.id() as i32, leading.id() as i32);
    let _children = Children(vec![inheriting, leading]);

    assert_eq!(listed(std::process::id() as i32).pgid, Some(own_group));
    assert_eq!(listed(inheriting_pid).pgid, Some(own_group));
    assert_eq!(listed(leading_pid).pgid, Some(leading_pid));
}

/// Windows has no process groups to list.
#[cfg(windows)]
#[test]
fn no_process_is_listed_with_a_process_group_on_windows() {
    let own = listed(std::process::id() as i32);
    assert_eq!(own.pgid, None);
}

/// A process's parent is the process that started it, read without starting anything: this
/// process is the parent of a child it starts, and has a parent itself. The child is a program
/// every host has, so each host's reader is held to it.
#[test]
fn the_parent_of_a_process_is_the_one_that_started_it() {
    let child = crate::test_support::programs::sleep(300)
        .command()
        .spawn()
        .expect("sleep starts");
    let pid = child.id() as i32;
    let _children = Children(vec![child]);
    // Listed first, so the child is there to be asked about.
    listed(pid);
    assert_eq!(parent_of(pid), Some(std::process::id() as i32));
    assert!(parent_of(std::process::id() as i32).is_some_and(|parent| parent > 0));
}

/// A pid no process has names no parent.
#[test]
fn no_process_has_no_parent() {
    assert_eq!(parent_of(i32::MAX), None);
}

/// What `test_helper::ROLE` is set to for [`a_process_that_maps_a_file_and_writes_memory`].
#[cfg(unix)]
const MAPPER: &str = "proc_table_mapper";
/// The environment variable naming the file the helper maps.
#[cfg(unix)]
const MAPPED_FILE: &str = "OCTOBOARD_TEST_PROC_MAPPED_FILE";
/// The size of the file the helper reads through a mapping, and of the memory it writes to.
#[cfg(unix)]
const FILE_BYTES: usize = 128 * 1024 * 1024;
#[cfg(unix)]
const PRIVATE_BYTES: usize = 32 * 1024 * 1024;

/// The helper of [`the_memory_of_a_process_is_its_own_memory_not_the_pages_it_shares`]: maps a
/// file read-only and reads every page of it, writes to every page of a private buffer, tells its
/// pid, and waits until its stdin closes. A no-op in an ordinary test run.
#[cfg(unix)]
#[test]
fn a_process_that_maps_a_file_and_writes_memory() {
    use crate::platform::test_helper::{write_pid, PID_FILE, ROLE};
    use std::io::Read;
    use std::os::fd::AsRawFd;

    if std::env::var(ROLE).as_deref() != Ok(MAPPER) {
        return;
    }
    let file = std::fs::File::open(std::env::var_os(MAPPED_FILE).expect("a file to map"))
        .expect("the file opens");
    // SAFETY: maps a file this process holds open, read-only and privately, and the mapping is
    // only read within the length given, while the file is not changed.
    let map = unsafe {
        libc::mmap(
            std::ptr::null_mut(),
            FILE_BYTES,
            libc::PROT_READ,
            libc::MAP_PRIVATE,
            file.as_raw_fd(),
            0,
        )
    };
    assert_ne!(map, libc::MAP_FAILED, "the file maps");
    let mapped = map.cast::<u8>();
    // SAFETY: `sysconf` only reads.
    let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) } as usize;
    let mut sum = 0u64;
    for offset in (0..FILE_BYTES).step_by(page) {
        // SAFETY: `offset` is inside the mapping.
        sum += u64::from(unsafe { mapped.add(offset).read_volatile() });
    }
    std::hint::black_box(sum);

    let mut private = vec![0u8; PRIVATE_BYTES];
    for offset in (0..PRIVATE_BYTES).step_by(page) {
        private[offset] = 1;
    }
    std::hint::black_box(&private);

    write_pid(
        std::path::Path::new(&std::env::var_os(PID_FILE).expect("a pid file")),
        std::process::id(),
    );
    let _ = std::io::stdin().read_to_end(&mut Vec::new());
}

/// A process's memory is what it takes from the system, not its resident size: a process that
/// read a large file through a mapping holds those pages resident, but they are the file's, shared
/// with whoever else reads it, and a tree's sum would count them again for each. Its memory is
/// the private buffer it wrote to, with what the helper itself starts with, and well short of the
/// file the resident size would add.
#[cfg(unix)]
#[test]
fn the_memory_of_a_process_is_its_own_memory_not_the_pages_it_shares() {
    use crate::platform::test_helper::{self, PID_FILE, ROLE};
    use crate::test_support::{wait_for_pid, ScratchDir};
    use std::io::Write;

    let scratch = ScratchDir::new("proc-table-memory");
    let mapped = scratch.join("mapped");
    let mut file = std::fs::File::create(&mapped).expect("the file is made");
    let chunk = vec![0xa5u8; 1024 * 1024];
    for _ in 0..FILE_BYTES / chunk.len() {
        file.write_all(&chunk).expect("the file is written");
    }
    drop(file);

    let pid_file = scratch.join("pid");
    let child = std::process::Command::new(test_helper::program())
        .args(test_helper::args(
            "platform::proc_table::tests::a_process_that_maps_a_file_and_writes_memory",
        ))
        .env(ROLE, MAPPER)
        .env(MAPPED_FILE, &mapped)
        .env(PID_FILE, &pid_file)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("the mapper starts");
    let _children = Children(vec![child]);
    // The pid is written once the pages are read and written to.
    let pid = wait_for_pid(&pid_file);

    let bytes = memory(pid).expect("the mapper's memory");
    assert!(
        bytes >= PRIVATE_BYTES as u64,
        "the mapper's memory is {bytes} bytes, short of the {PRIVATE_BYTES} it wrote to"
    );
    assert!(
        bytes < (PRIVATE_BYTES + FILE_BYTES / 2) as u64,
        "the mapper's memory is {bytes} bytes, counting the {FILE_BYTES} of the file it read"
    );
}

/// A pid no process has has no memory to read.
#[test]
fn no_process_has_no_memory() {
    assert_eq!(memory(i32::MAX), None);
}
