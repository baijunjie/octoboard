//! File content, host paths and bounds as seen by a report that snapshots a local image.

use base64::{engine::general_purpose::STANDARD, Engine as _};

use super::ImageSource;
use crate::test_support::ScratchDir;

/// Real small images with misleading or missing extensions are named by their bytes. The raw
/// byte ceiling admits the exact file length.
#[test]
fn detects_images_by_content_and_honors_the_byte_budget() {
    let folder = ScratchDir::new("report-image-types");
    let source = ImageSource::resolve(&folder).unwrap();
    let svg = r#"<?xml version="1.0"?><!-- logo --><s:svg xmlns:s="http://www.w3.org/2000/svg"/>"#;
    let svg_bytes = STANDARD.encode(svg);
    let images = [
        ("image/png", "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg=="),
        ("image/jpeg", "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP7//2Q=="),
        ("image/bmp", "Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAADEDgAAxA4AAAAAAAAAAAAAAAAAAA=="),
        ("image/avif", "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAFwAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAAQAAAAEAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAH21kYXQSAAoFGAAGBCAyDBQAAwwwxAAAeUzThg=="),
        ("image/gif", "R0lGODdhAQABAIEAAAAAAAAAAAAAAAAAACwAAAAAAQABAAAIBAABBAQAOw=="),
        ("image/webp", "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v02aAA="),
        ("image/x-icon", "AAABAAEAAQEAAAAAIABFAAAAFgAAAIlQTkcNChoKAAAADUlIRFIAAAABAAAAAQgCAAAAkHdT3gAAAAxJREFUeJxjYGBgAAAABAAB9hc4VQAAAABJRU5ErkJggg=="),
        ("image/svg+xml", svg_bytes.as_str()),
    ];
    let path = folder.join("résultat 100%.unknown");
    for (media, encoded) in images {
        let bytes = STANDARD.decode(encoded).unwrap();
        std::fs::write(&path, &bytes).unwrap();
        for name in ["./résultat 100%.unknown", path.to_str().unwrap()] {
            assert_eq!(
                source.read(name, bytes.len()).unwrap(),
                format!("data:{media};base64,{encoded}")
            );
        }
        let err = source
            .read(path.to_str().unwrap(), bytes.len() - 1)
            .unwrap_err();
        assert!(
            err.to_string().contains("limit") || err.to_string().contains("large"),
            "{err:#}"
        );
    }
}

/// The file extension and an SVG in a document's body are insufficient to make text an image.
#[test]
fn rejects_text_named_as_an_image() {
    let folder = ScratchDir::new("report-image-nonimage-files");
    let source = ImageSource::resolve(&folder).unwrap();
    for content in [
        "ordinary text",
        "BM report for the current quarter",
        "<html><svg xmlns='http://www.w3.org/2000/svg'/></html>",
        "<svg xmlns='urn:unrelated'/>",
    ] {
        std::fs::write(folder.join("icon.svg"), content).unwrap();
        let err = source.read("icon.svg", 1024).unwrap_err();
        assert!(err.to_string().contains("image"), "{err:#}");
    }
}

/// A path that leaves the selected scope is refused, whether it is spelled directly or names
/// a directory link. The file outside is a valid image so a type check cannot mask a scope bug.
#[test]
fn refuses_images_outside_the_project() {
    let dir = ScratchDir::new("report-image-read-scope");
    let scope = dir.join("project");
    let outside = dir.join("outside");
    std::fs::create_dir(&scope).unwrap();
    std::fs::create_dir(&outside).unwrap();
    let source = ImageSource::resolve(&scope).unwrap();
    let file = outside.join("icon.svg");
    std::fs::write(&file, "<svg xmlns='http://www.w3.org/2000/svg'/>").unwrap();
    crate::platform::fs::alias_dir(&outside, &scope.join("other")).unwrap();
    for path in ["../outside/icon.svg", file.to_str().unwrap()] {
        let err = source.read(path, 1024).unwrap_err();
        assert!(err.to_string().contains("directory"), "{path}: {err:#}");
    }
    let err = source.read("other/icon.svg", 1024).unwrap_err();
    assert!(err.to_string().contains("link"), "{err:#}");
    let linked_root = scope.join("other");
    let err = ImageSource::resolve(&linked_root)
        .and_then(|linked| linked.read("icon.svg", 1024))
        .unwrap_err();
    assert!(err.to_string().contains("link"), "{err:#}");
}
