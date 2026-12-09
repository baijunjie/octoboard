//! The Linux reader's reading of a `/proc/<pid>/status`.

use super::*;

/// A user process's status as the kernel writes it, around the lines the footprint is made of.
fn status(anon: &str, swap: &str) -> String {
    format!(
        "Name:\tcat\nVmPeak:\t  9000 kB\nVmRSS:\t  5000 kB\nRssAnon:\t{anon}\nRssFile:\t  2000 kB\n\
         RssShmem:\t     8 kB\nVmSwap:\t{swap}\nThreads:\t1\n"
    )
}

/// The footprint is the process's own resident memory and what it has swapped out together, in
/// bytes from the kilobytes the kernel writes.
#[test]
fn the_footprint_of_a_status_is_its_own_memory_and_its_swap() {
    assert_eq!(
        footprint_of_status(&status("   300 kB", "   100 kB")),
        400 * 1024
    );
}

/// Each line counts alone, and a missing one adds nothing.
#[test]
fn a_status_without_one_of_the_lines_counts_the_other() {
    assert_eq!(
        footprint_of_status("Name:\tcat\nRssAnon:\t   300 kB\n"),
        300 * 1024
    );
    assert_eq!(
        footprint_of_status("Name:\tcat\nVmSwap:\t   100 kB\n"),
        100 * 1024
    );
}

/// A kernel thread lists neither line, and a status that lists nothing counts as nothing.
#[test]
fn a_status_with_neither_line_is_no_memory() {
    assert_eq!(
        footprint_of_status("Name:\tkthreadd\nState:\tS (sleeping)\nThreads:\t1\n"),
        0
    );
    assert_eq!(footprint_of_status(""), 0);
}

/// The resident size and its file and shared parts are not the footprint: with neither line the
/// others add nothing, however large.
#[test]
fn the_resident_size_and_its_file_pages_are_not_counted() {
    assert_eq!(
        footprint_of_status("VmRSS:\t900000 kB\nRssFile:\t800000 kB\nRssShmem:\t7000 kB\n"),
        0
    );
}

/// A line that cannot be read adds nothing and does not spoil the other: no number, a negative
/// one, or no unit.
#[test]
fn an_unreadable_line_adds_nothing() {
    assert_eq!(
        footprint_of_status("RssAnon:\tmany kB\nVmSwap:\t   100 kB\n"),
        100 * 1024
    );
    assert_eq!(
        footprint_of_status("RssAnon:\t-5 kB\nVmSwap:\t   100 kB\n"),
        100 * 1024
    );
    assert_eq!(
        footprint_of_status("RssAnon:\t   300\nVmSwap:\t   100 kB\n"),
        100 * 1024
    );
}
