use std::path::{Path, PathBuf};

use super::*;
use crate::session::test_support::{fixture, pasted_directory, Fixture, PNG};
use crate::test_support::{code_of, param_of};

fn text_of(path: &str) -> String {
    std::fs::read_to_string(path).unwrap()
}

/// A file of the session's scratch directory's `pasted` directory, named as a saved image is.
fn pasted(f: &Fixture, name: &str, content: &str) -> String {
    let directory = pasted_directory(f, &f.id);
    std::fs::create_dir_all(&directory).unwrap();
    let path = directory.join(name);
    std::fs::write(&path, content).unwrap();
    path.to_string_lossy().into_owned()
}

fn composer_pasted(f: &Fixture) -> PathBuf {
    f.state.composer_dir(&f.id).join("pasted")
}

/// An image saved for the running session is moved into the composer directory under its own
/// name: the original is gone, the bytes are the same, and the path it answers lies there.
#[tokio::test]
async fn a_saved_image_is_moved_into_the_composer_directory() {
    let f = fixture(true);
    let saved = crate::session::pasted_image::save_bytes(&f.state, &f.id, PNG).unwrap();
    let moved = take_images(&f.state, &f.id, &[saved.to_string_lossy().into_owned()]).unwrap();
    assert_eq!(moved.len(), 1);
    let moved = Path::new(&moved[0]);
    assert_eq!(moved.parent().unwrap(), composer_pasted(&f));
    assert_eq!(moved.file_name(), saved.file_name());
    assert_eq!(std::fs::read(moved).unwrap(), PNG);
    assert!(!saved.exists());
}

/// A name the composer directory holds already is not overwritten: the moved file is numbered.
#[tokio::test]
async fn a_moved_image_never_overwrites_one_already_there() {
    let f = fixture(true);
    std::fs::create_dir_all(composer_pasted(&f)).unwrap();
    let taken = composer_pasted(&f).join("paste-1-1.png");
    std::fs::write(&taken, "first").unwrap();
    let saved = pasted(&f, "paste-1-1.png", "second");
    let moved = take_images(&f.state, &f.id, &[saved]).unwrap();
    assert_ne!(Path::new(&moved[0]), taken);
    assert_eq!(text_of(&moved[0]), "second");
    assert_eq!(std::fs::read_to_string(&taken).unwrap(), "first");
}

/// An image already in the composer directory (a message edited again) answers its own path and
/// is not touched.
#[tokio::test]
async fn an_image_already_in_the_composer_directory_keeps_its_path() {
    let f = fixture(true);
    std::fs::create_dir_all(composer_pasted(&f)).unwrap();
    let kept = composer_pasted(&f).join("paste-2-1.png");
    std::fs::write(&kept, "kept").unwrap();
    let path = kept.to_string_lossy().into_owned();
    assert_eq!(
        take_images(&f.state, &f.id, std::slice::from_ref(&path)).unwrap(),
        [path.as_str()]
    );
    assert_eq!(text_of(&path), "kept");
}

/// Only an image saved for this session is one: a path anywhere else, one that climbs out of the
/// directory, one of another session's composer directory, a name a saved image never has, and
/// a file that is gone are all unreadable, `field: segments`.
#[tokio::test]
async fn a_path_that_is_no_saved_image_of_the_session_is_unreadable() {
    let f = fixture(true);
    let outside = f.run.join("paste-1-1.png");
    std::fs::write(&outside, "x").unwrap();
    let other = f.state.composer_dir("other").join("pasted");
    std::fs::create_dir_all(&other).unwrap();
    std::fs::write(other.join("paste-1-1.png"), "x").unwrap();
    let not_named_so = pasted(&f, "notes.png", "x");
    let climbing = format!("{}/../paste-1-1.png", pasted_directory(&f, &f.id).display());
    let gone = pasted_directory(&f, &f.id).join("paste-9-9.png");
    for path in [
        outside.to_string_lossy().into_owned(),
        other.join("paste-1-1.png").to_string_lossy().into_owned(),
        not_named_so.clone(),
        climbing,
        gone.to_string_lossy().into_owned(),
        "/etc/passwd".to_string(),
        "relative.png".to_string(),
    ] {
        let refused = take_images(&f.state, &f.id, std::slice::from_ref(&path)).unwrap_err();
        assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST, "{path}");
        assert_eq!(param_of(&refused, "field"), "segments", "{path}");
    }
    assert!(Path::new(&not_named_so).exists(), "and nothing is moved");
}

/// A session with no process has no scratch directory, so only images already in its composer
/// directory are its own.
#[tokio::test]
async fn a_session_with_no_process_takes_only_images_in_its_composer_directory() {
    let f = fixture(false);
    std::fs::create_dir_all(composer_pasted(&f)).unwrap();
    let kept = composer_pasted(&f).join("paste-3-1.png");
    std::fs::write(&kept, "x").unwrap();
    let path = kept.to_string_lossy().into_owned();
    assert_eq!(
        take_images(&f.state, &f.id, std::slice::from_ref(&path)).unwrap(),
        [path]
    );
    let refused = take_images(&f.state, &f.id, &["/etc/passwd".to_string()]).unwrap_err();
    assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST);
}

/// An attachment saved in the session's scratch directory is moved into the composer directory;
/// any other path is a file the user named, and is answered as given and left where it is.
#[tokio::test]
async fn an_attachment_is_moved_and_any_other_path_is_left_as_given() {
    let f = fixture(true);
    let attachments = f.run.join(&f.id).join("attachments");
    std::fs::create_dir_all(&attachments).unwrap();
    let attached = attachments.join("report.pdf");
    std::fs::write(&attached, "pdf").unwrap();
    let spool = attachments.join(".upload-1.partial");
    std::fs::write(&spool, "half").unwrap();
    let own = f.run.join("mine.txt");
    std::fs::write(&own, "mine").unwrap();

    let given = vec![
        attached.to_string_lossy().into_owned(),
        "src/main.rs".to_string(),
        own.to_string_lossy().into_owned(),
        spool.to_string_lossy().into_owned(),
    ];
    let taken = take_files(&f.state, &f.id, &given).unwrap();
    assert_eq!(
        Path::new(&taken[0]).parent().unwrap(),
        f.state.composer_dir(&f.id).join("attachments")
    );
    assert_eq!(Path::new(&taken[0]).file_name().unwrap(), "report.pdf");
    assert_eq!(text_of(&taken[0]), "pdf");
    assert!(!attached.exists());
    assert_eq!(taken[1..], given[1..]);
    assert_eq!(text_of(&given[2]), "mine");
    assert!(spool.exists(), "a spool file is no attachment");

    // Taken again from where it now is, it stays.
    assert_eq!(
        take_files(&f.state, &f.id, &taken[..1]).unwrap(),
        taken[..1]
    );
}

fn save_report(f: &Fixture, bytes: &[u8]) -> String {
    use base64::{engine::general_purpose::STANDARD, Engine};

    let uploads = attachment::AttachmentUploads::attachments(f.state.attachment_uploads.clone());
    let handle = uploads
        .create(&f.state, &f.id, "report.pdf", bytes.len() as u64)
        .unwrap();
    uploads.write(&handle, 0, &STANDARD.encode(bytes)).unwrap();
    attachment::save(&f.state, &f.id, uploads.take(&handle, &f.id).unwrap())
        .unwrap()
        .to_string_lossy()
        .into_owned()
}

fn assert_unavailable(err: anyhow::Error, path: &str) {
    assert_eq!(code_of(&err), error_code::UNREADABLE_REQUEST);
    assert_eq!(param_of(&err, "field"), "segments");
    assert!(err.to_string().contains(path), "{err}");
}

#[tokio::test]
async fn saving_the_same_name_during_a_commit_leaves_both_uploads_retryable_after_undo() {
    let f = fixture(true);
    let first = save_report(&f, b"first");
    let given = std::slice::from_ref(&first);
    let pending = plan(&f.state, &f.id, &[], given).unwrap().commit().unwrap();
    let staged = pending.paths()[0].clone();
    let second = save_report(&f, b"second");
    assert_eq!(
        Path::new(&second),
        Path::new(&first).with_file_name("report-2.pdf")
    );
    assert_eq!(text_of(&staged), "first");

    let competing = plan(&f.state, &f.id, &[], given).unwrap();
    let claim = competing.files[0].clone();
    assert_unavailable(competing.commit().err().expect("already in use"), &first);
    assert!(!Path::new(&claim).exists());
    assert_eq!(text_of(&staged), "first");

    pending.undo();
    assert!(!Path::new(&staged).exists());
    assert_eq!(text_of(&first), "first");
    assert_eq!(text_of(&second), "second");
    let files = [first, second];
    let queued = take_files(&f.state, &f.id, &files).unwrap();
    assert_eq!(text_of(&queued[0]), "first");
    assert_eq!(text_of(&queued[1]), "second");
    assert!(files.iter().all(|path| !Path::new(path).exists()));
}

#[tokio::test]
async fn a_completed_move_refuses_a_second_request_and_releases_its_earlier_claims() {
    let f = fixture(true);
    let first = save_report(&f, b"one");
    let next = save_report(&f, b"two");
    let queued = take_files(&f.state, &f.id, std::slice::from_ref(&first)).unwrap();
    let image = pasted(&f, "paste-1-1.png", "image");
    let own = f.run.join("mine.txt");
    std::fs::write(&own, "mine").unwrap();
    let files = [
        own.to_string_lossy().into_owned(),
        next.clone(),
        first.clone(),
    ];
    let result = plan(&f.state, &f.id, std::slice::from_ref(&image), &files);
    assert_unavailable(result.err().expect("already moved"), &first);
    assert_eq!(std::fs::read_to_string(own).unwrap(), "mine");
    assert_eq!(text_of(&image), "image");
    assert_eq!(text_of(&next), "two");
    assert_eq!(text_of(&queued[0]), "one");
    let pasted = composer_pasted(&f);
    assert!(!pasted.exists() || std::fs::read_dir(pasted).unwrap().next().is_none());
    assert_eq!(
        std::fs::read_dir(f.state.composer_dir(&f.id).join("attachments"))
            .unwrap()
            .count(),
        1
    );
}

#[tokio::test]
async fn a_stale_plan_cannot_take_a_new_upload_at_the_same_path() {
    let f = fixture(true);
    let saved = save_report(&f, b"original");
    let given = std::slice::from_ref(&saved);
    let stale = plan(&f.state, &f.id, &[], given).unwrap();
    let claim = stale.files[0].clone();
    std::fs::rename(&saved, f.run.join("old.pdf")).unwrap();
    assert_eq!(save_report(&f, b"replacement"), saved);
    assert_unavailable(stale.commit().err().expect("replaced upload"), &saved);
    assert!(!Path::new(&claim).exists());
    assert_eq!(text_of(&saved), "replacement");
    let fresh = take_files(&f.state, &f.id, given).unwrap();
    assert_eq!(text_of(&fresh[0]), "replacement");
}

#[tokio::test]
async fn a_replaced_claim_cannot_be_overwritten_or_removed_by_a_failed_commit() {
    let f = fixture(true);
    let saved = save_report(&f, b"original");
    let planned = plan(&f.state, &f.id, &[], std::slice::from_ref(&saved)).unwrap();
    let claim = planned.files[0].clone();
    let displaced = Path::new(&claim).with_file_name("displaced.pdf");
    std::fs::rename(&claim, displaced).unwrap();
    std::fs::write(&claim, "replacement").unwrap();
    assert_unavailable(planned.commit().err().expect("replaced claim"), &claim);
    assert_eq!(text_of(&claim), "replacement");
    assert_eq!(text_of(&saved), "original");
}

/// A cancelled caller may have handed the path to the queue already.
#[tokio::test]
async fn an_unconfirmed_move_keeps_both_the_source_and_the_staged_copy() {
    let f = fixture(true);
    let saved = save_report(&f, b"original");
    let given = std::slice::from_ref(&saved);
    let pending = plan(&f.state, &f.id, &[], given).unwrap().commit().unwrap();
    let staged = pending.paths()[0].clone();
    drop(pending);
    assert_eq!(text_of(&saved), "original");
    assert_eq!(text_of(&staged), "original");
    let retry = take_files(&f.state, &f.id, given).unwrap();
    assert_ne!(retry[0], staged);
    assert_eq!(text_of(&retry[0]), "original");
    assert!(!Path::new(&saved).exists());
}

#[tokio::test]
async fn finish_removes_only_originals_whose_staged_copy_is_still_in_place() {
    let f = fixture(true);
    let files = [
        save_report(&f, b"withdrawn"),
        save_report(&f, b"displaced"),
        save_report(&f, b"accepted"),
    ];
    let pending = plan(&f.state, &f.id, &[], &files)
        .unwrap()
        .commit()
        .unwrap();
    let staged = pending.paths();
    std::fs::remove_file(&staged[0]).unwrap();
    let old = Path::new(&staged[1]).with_file_name("old.pdf");
    std::fs::rename(&staged[1], &old).unwrap();
    std::fs::remove_file(old).unwrap();
    std::fs::write(&staged[1], "replacement").unwrap();

    pending.finish_off_runtime().await;

    assert_eq!(text_of(&files[0]), "withdrawn");
    assert!(!Path::new(&staged[0]).exists());
    assert_eq!(text_of(&files[1]), "displaced");
    assert_eq!(text_of(&staged[1]), "replacement");
    assert!(!Path::new(&files[2]).exists());
    assert_eq!(text_of(&staged[2]), "accepted");
}

#[tokio::test]
async fn finishing_or_undoing_a_move_never_deletes_a_replacement_upload_or_the_only_copy() {
    for finish in [true, false] {
        let f = fixture(true);
        let saved = save_report(&f, b"original");
        let pending = plan(&f.state, &f.id, &[], std::slice::from_ref(&saved))
            .unwrap()
            .commit()
            .unwrap();
        let staged = pending.paths()[0].clone();
        let old = f.run.join("old.pdf");
        std::fs::rename(&saved, &old).unwrap();
        std::fs::remove_file(old).unwrap();
        assert_eq!(save_report(&f, b"replacement"), saved);
        if finish {
            pending.finish();
        } else {
            pending.undo();
        }
        assert_eq!(text_of(&saved), "replacement");
        assert_eq!(text_of(&staged), "original");
    }
}

/// Both plans claim distinct names. Once one succeeds, the other must release its claim.
#[tokio::test]
async fn two_plans_of_one_name_claim_two_names() {
    let f = fixture(true);
    let attachments = f.run.join(&f.id).join("attachments");
    std::fs::create_dir_all(&attachments).unwrap();
    let saved = attachments.join("report.pdf");
    std::fs::write(&saved, "one").unwrap();
    let given = [saved.to_string_lossy().into_owned()];
    let a = plan(&f.state, &f.id, &[], &given).unwrap();
    let b = plan(&f.state, &f.id, &[], &given).unwrap();
    assert_ne!(a.files[0], b.files[0]);
    assert_eq!(Path::new(&a.files[0]).file_name().unwrap(), "report.pdf");
    let (moved, claimed) = (a.files[0].clone(), b.files[0].clone());
    a.commit().unwrap().finish();
    assert_unavailable(b.commit().err().expect("already moved"), &given[0]);
    assert_eq!(text_of(&moved), "one");
    assert!(!Path::new(&claimed).exists());
}

/// A path named twice in one request is refused as such, in the list it repeats in, and nothing
/// is claimed or moved; across the two lists it is refused in the files.
#[tokio::test]
async fn a_path_named_twice_is_refused_and_moves_nothing() {
    let f = fixture(true);
    let saved = crate::session::pasted_image::save_bytes(&f.state, &f.id, PNG).unwrap();
    let image = saved.to_string_lossy().into_owned();
    let refused = plan(&f.state, &f.id, &[image.clone(), image.clone()], &[])
        .err()
        .expect("refused");
    assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST);
    assert_eq!(param_of(&refused, "field"), "segments");
    assert!(refused.to_string().contains("more than once"));
    let refused = plan(
        &f.state,
        &f.id,
        std::slice::from_ref(&image),
        std::slice::from_ref(&image),
    )
    .err()
    .expect("refused");
    assert_eq!(param_of(&refused, "field"), "segments");
    assert!(saved.exists());
    assert!(
        !composer_pasted(&f).exists()
            || std::fs::read_dir(composer_pasted(&f))
                .unwrap()
                .next()
                .is_none()
    );
}

/// An abandoned plan gives its claimed names back and moves nothing.
#[tokio::test]
async fn an_abandoned_plan_moves_nothing() {
    let f = fixture(true);
    let saved = crate::session::pasted_image::save_bytes(&f.state, &f.id, PNG).unwrap();
    let planned = plan(
        &f.state,
        &f.id,
        &[saved.to_string_lossy().into_owned()],
        &[],
    )
    .unwrap();
    let claimed = planned.images[0].clone();
    assert!(Path::new(&claimed).exists(), "claimed");
    planned.abandon();
    assert!(!Path::new(&claimed).exists());
    assert!(saved.exists());
}

/// A committed plan whose file another request moved first is refused, naming its field, and the
/// files it moved before are moved back: nothing is left moved, and no claim stays.
#[tokio::test]
async fn a_commit_whose_file_is_gone_moves_everything_back() {
    let f = fixture(true);
    let first = crate::session::pasted_image::save_bytes(&f.state, &f.id, PNG).unwrap();
    let attachments = f.run.join(&f.id).join("attachments");
    std::fs::create_dir_all(&attachments).unwrap();
    let gone = attachments.join("report.pdf");
    std::fs::write(&gone, "pdf").unwrap();
    let planned = plan(
        &f.state,
        &f.id,
        &[first.to_string_lossy().into_owned()],
        &[gone.to_string_lossy().into_owned()],
    )
    .unwrap();
    let claims = [planned.images[0].clone(), planned.files[0].clone()];
    std::fs::remove_file(&gone).unwrap();
    let Err(refused) = planned.commit() else {
        panic!("a commit of a file gone is refused");
    };
    assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST);
    assert_eq!(param_of(&refused, "field"), "segments");
    assert_eq!(std::fs::read(&first).unwrap(), PNG);
    for claim in claims {
        assert!(!Path::new(&claim).exists(), "{claim}");
    }
}

/// Stop between the two copies to reproduce the scratch directory disappearing
/// without racing a filesystem watcher against the second copy.
#[tokio::test]
async fn a_failed_batch_keeps_the_only_complete_copy_after_scratch_cleanup() {
    let f = fixture(true);
    let files = [save_report(&f, b"complete"), save_report(&f, b"lost")];
    let mut planned = plan(&f.state, &f.id, &[], &files).unwrap();
    let claims = planned.files.clone();
    planned.moves[0].stage().unwrap();
    for file in &files {
        std::fs::remove_file(file).unwrap();
    }
    assert_unavailable(planned.moves[1].stage().unwrap_err(), &files[1]);
    planned.abandon();
    assert_eq!(text_of(&claims[0]), "complete");
    assert!(!Path::new(&claims[1]).exists());
}

/// Until the request succeeds the original name stays occupied. Undo removes the copy.
#[tokio::test]
async fn an_undone_commit_puts_the_files_back() {
    let f = fixture(true);
    let saved = crate::session::pasted_image::save_bytes(&f.state, &f.id, PNG).unwrap();
    let moved = plan(
        &f.state,
        &f.id,
        &[saved.to_string_lossy().into_owned()],
        &[],
    )
    .unwrap()
    .commit()
    .unwrap();
    let target = moved.paths()[0].clone();
    assert!(saved.exists());
    assert!(Path::new(&target).exists());
    moved.undo();
    assert!(saved.exists());
    assert!(!Path::new(&target).exists());
}

/// A file `name` in `directory` of the composer directory of `session`.
fn in_composer(f: &Fixture, session: &str, directory: &str, name: &str, content: &str) -> String {
    let directory = f.state.composer_dir(session).join(directory);
    std::fs::create_dir_all(&directory).unwrap();
    let path = directory.join(name);
    std::fs::write(&path, content).unwrap();
    path.to_string_lossy().into_owned()
}

#[tokio::test]
async fn a_missing_or_replaced_composer_file_refuses_the_whole_plan_at_commit() {
    for (image, replace) in [(true, false), (true, true), (false, false), (false, true)] {
        let f = fixture(true);
        let saved = save_report(&f, b"new upload");
        let kept_image = in_composer(&f, &f.id, "pasted", "paste-1-1.png", "image");
        let kept_file = in_composer(&f, &f.id, "attachments", "kept.pdf", "file");
        let planned = plan(
            &f.state,
            &f.id,
            std::slice::from_ref(&kept_image),
            &[saved.clone(), kept_file.clone()],
        )
        .unwrap();
        let claim = planned.files[0].clone();
        let changed = if image { &kept_image } else { &kept_file };
        if replace {
            let old = Path::new(changed).with_file_name("displaced");
            std::fs::rename(changed, old).unwrap();
            std::fs::write(changed, "replacement").unwrap();
        } else {
            std::fs::remove_file(changed).unwrap();
        }

        assert_unavailable(
            planned.commit().err().expect("stale composer path"),
            changed,
        );
        assert!(!Path::new(&claim).exists());
        assert_eq!(text_of(&saved), "new upload");
        if replace {
            assert_eq!(text_of(changed), "replacement");
        }
        if image {
            assert_eq!(text_of(&kept_file), "file");
        } else {
            assert_eq!(text_of(&kept_image), "image");
        }
    }
}

/// Images and files in the source's composer directory are copied into the same kind of
/// subdirectory of the target's, with their contents, the originals left where they are; the
/// copies' paths are those the message names, and `paths` lists them.
#[tokio::test]
async fn files_in_the_composer_directory_are_copied_into_the_targets_by_kind() {
    let f = fixture(false);
    let image = in_composer(&f, &f.id, "pasted", "paste-1-1.png", "png");
    let file = in_composer(&f, &f.id, "attachments", "report.pdf", "pdf");
    let copied = copy_between(
        &f.state,
        &f.id,
        "target",
        std::slice::from_ref(&image),
        std::slice::from_ref(&file),
    )
    .unwrap();
    let target = f.state.composer_dir("target");
    assert_eq!(
        Path::new(&copied.images[0]).parent().unwrap(),
        target.join("pasted")
    );
    assert_eq!(
        Path::new(&copied.files[0]).parent().unwrap(),
        target.join("attachments")
    );
    assert_eq!(text_of(&copied.images[0]), "png");
    assert_eq!(text_of(&copied.files[0]), "pdf");
    assert_eq!(text_of(&image), "png");
    assert_eq!(text_of(&file), "pdf");
    let mut paths = copied.paths();
    paths.sort();
    let mut expected = vec![copied.images[0].clone(), copied.files[0].clone()];
    expected.sort();
    assert_eq!(paths, expected);
}

/// A name the target's directory holds already is not overwritten: the copy is numbered.
#[tokio::test]
async fn a_copy_never_overwrites_a_file_the_target_has() {
    let f = fixture(false);
    let image = in_composer(&f, &f.id, "pasted", "paste-1-1.png", "new");
    let taken = in_composer(&f, "target", "pasted", "paste-1-1.png", "old");
    let copied = copy_between(&f.state, &f.id, "target", &[image], &[]).unwrap();
    assert_ne!(copied.images[0], taken);
    assert_eq!(text_of(&copied.images[0]), "new");
    assert_eq!(text_of(&taken), "old");
}

/// A path outside the source's composer directory (or one climbing out of it) is a file the user
/// named: kept as given, not copied, and not among the copies the message owns.
#[tokio::test]
async fn a_path_outside_the_composer_directory_is_kept_and_not_owned() {
    let f = fixture(false);
    let own = f.run.join("mine.txt");
    std::fs::write(&own, "mine").unwrap();
    let own = own.to_string_lossy().into_owned();
    let other = in_composer(&f, "another", "attachments", "theirs.txt", "theirs");
    let climbing = f
        .state
        .composer_dir(&f.id)
        .join("..")
        .join("another")
        .join("attachments")
        .join("theirs.txt")
        .to_string_lossy()
        .into_owned();
    let given = vec![own, "src/main.rs".to_string(), other, climbing];
    let copied = copy_between(&f.state, &f.id, "target", &[], &given).unwrap();
    assert_eq!(copied.files, given);
    assert!(copied.paths().is_empty());
    assert!(
        !f.state.composer_dir("target").join("attachments").exists()
            || std::fs::read_dir(f.state.composer_dir("target").join("attachments"))
                .unwrap()
                .next()
                .is_none()
    );
}

/// A file gone meanwhile is refused as unreadable naming its field, and the copies made before it
/// are removed: nothing is left in the target's directory.
#[tokio::test]
async fn a_file_gone_meanwhile_refuses_the_copy_and_leaves_nothing() {
    let f = fixture(false);
    let image = in_composer(&f, &f.id, "pasted", "paste-1-1.png", "png");
    let gone = f
        .state
        .composer_dir(&f.id)
        .join("attachments")
        .join("gone.pdf");
    std::fs::create_dir_all(gone.parent().unwrap()).unwrap();
    std::fs::write(&gone, "pdf").unwrap();
    let gone_path = gone.to_string_lossy().into_owned();
    std::fs::remove_file(&gone).unwrap();
    let Err(refused) = copy_between(&f.state, &f.id, "target", &[image], &[gone_path]) else {
        panic!("a copy of a file gone is refused");
    };
    assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST);
    assert_eq!(param_of(&refused, "field"), "segments");
    let target = f.state.composer_dir("target");
    for directory in ["pasted", "attachments"] {
        let directory = target.join(directory);
        assert!(
            !directory.exists() || std::fs::read_dir(&directory).unwrap().next().is_none(),
            "{directory:?}"
        );
    }
}

/// Discarding the copies removes them and only them.
#[tokio::test]
async fn discarding_removes_the_copies_and_not_the_originals() {
    let f = fixture(false);
    let image = in_composer(&f, &f.id, "pasted", "paste-1-1.png", "png");
    let copied =
        copy_between(&f.state, &f.id, "target", std::slice::from_ref(&image), &[]).unwrap();
    let copy = copied.images[0].clone();
    assert!(Path::new(&copy).is_file());
    copied.discard();
    assert!(!Path::new(&copy).exists());
    assert!(Path::new(&image).is_file());
}
