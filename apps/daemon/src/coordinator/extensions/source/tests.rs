use super::*;
use crate::test_support::{code_of, host_path};

fn git_source(given: &str) -> GitSource {
    match parse(given, Forms::Package).unwrap() {
        Located::Git(git) => git,
        other => panic!("`{given}` is a git source, not {other:?}"),
    }
}

fn source(url: &str, reference: Option<&str>, subdir: Option<&str>) -> GitSource {
    GitSource {
        url: url.to_string(),
        reference: reference.map(str::to_string),
        subdir: subdir.map(PathBuf::from),
    }
}

#[test]
fn every_form_of_a_package_source_is_read() {
    let github = "https://github.com/owner/repo.git";
    let forms = [
        ("owner/repo", source(github, None, None)),
        (" owner/repo/ ", source(github, None, None)),
        (
            "owner/repo/skills/pdf",
            source(github, None, Some("skills/pdf")),
        ),
        (
            "https://github.com/owner/repo",
            source("https://github.com/owner/repo", None, None),
        ),
        (
            "https://github.com/owner/repo/tree/v2",
            source(github, Some("v2"), None),
        ),
        (
            "https://github.com/owner/repo/tree/main/skills/pdf/?tab=x",
            source(github, Some("main"), Some("skills/pdf")),
        ),
        (
            "https://example.com/a/b.git",
            source("https://example.com/a/b.git", None, None),
        ),
        (
            "ssh://git@example.com/a/b.git",
            source("ssh://git@example.com/a/b.git", None, None),
        ),
        (
            "git@example.com:a/b.git",
            source("git@example.com:a/b.git", None, None),
        ),
        ("file:///tmp/repo", source("file:///tmp/repo", None, None)),
    ];
    for (given, expected) in forms {
        assert_eq!(git_source(given), expected, "{given}");
    }
}

#[test]
fn a_local_path_is_a_folder_where_it_is_absolute_or_starts_with_a_tilde() {
    let absolute = host_path("/tmp/skills");
    assert!(matches!(
        parse(&absolute, Forms::Package).unwrap(),
        Located::Path(path) if path == Path::new(&absolute)
    ));
    assert!(matches!(
        parse("~/skills", Forms::Package).unwrap(),
        Located::Path(path) if path.is_absolute() && path.ends_with("skills")
    ));
}

#[test]
fn a_source_that_is_none_of_them_is_refused_as_not_absolute() {
    for given in [
        "http://example.com/a/b.git",
        "git://example.com/a/b.git",
        "./skills",
        "../skills",
        "skills",
        "owner/repo/../other",
        "owner/repo/./",
        "",
    ] {
        let err = parse(given, Forms::Package).unwrap_err();
        assert_eq!(code_of(&err), error_code::PATH_NOT_ABSOLUTE, "`{given}`");
    }
}

#[test]
fn a_marketplace_source_takes_no_folder_inside_a_repository() {
    assert!(matches!(
        parse("owner/repo", Forms::Marketplace).unwrap(),
        Located::Git(git) if git.url == "https://github.com/owner/repo.git"
    ));
    for given in [
        "owner/repo/plugins",
        "https://github.com/owner/repo/tree/main/plugins",
    ] {
        let parsed = parse(given, Forms::Marketplace);
        assert!(
            !matches!(&parsed, Ok(Located::Git(git)) if git.subdir.is_some() || git.reference.is_some()),
            "`{given}` names no folder or reference of a marketplace"
        );
    }
}

#[test]
fn a_package_with_no_name_of_its_own_is_named_for_its_folder_or_repository() {
    assert_eq!(
        source("https://github.com/o/repo.git", None, None)
            .fallback_name()
            .as_deref(),
        Some("repo")
    );
    assert_eq!(
        source("git@example.com:o/tools.git", None, None)
            .fallback_name()
            .as_deref(),
        Some("tools")
    );
    assert_eq!(
        source("https://github.com/o/repo.git", None, Some("skills/pdf"))
            .fallback_name()
            .as_deref(),
        Some("pdf")
    );
}

#[test]
fn only_a_source_a_marketplace_can_be_added_from_is_one() {
    let dir = crate::test_support::ScratchDir::new("source-takes-marketplace");
    let archive = dir.join("skills.zip");
    std::fs::write(&archive, "not read").unwrap();
    let takes = |given: &str| takes_marketplace(&parse(given, Forms::Package).unwrap());
    assert!(takes(&dir.to_string_lossy()), "a folder");
    assert!(!takes(&archive.to_string_lossy()), "an archive");
    assert!(takes("owner/repo"));
    assert!(takes("https://github.com/owner/repo"));
    assert!(takes("git@example.com:a/b.git"));
    assert!(!takes("owner/repo/plugins"), "a folder of a repository");
    assert!(
        !takes("https://github.com/owner/repo/tree/main"),
        "a reference"
    );
    assert!(!takes("https://github.com/owner/repo/tree/main/plugins"));
}
