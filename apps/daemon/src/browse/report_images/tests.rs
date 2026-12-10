//! Which bytes a report keeps as an image, and the data URL it makes of them.

use base64::{engine::general_purpose::STANDARD, Engine as _};

use super::data_url;

/// Real small images are named by their bytes, whatever the file they came from was called.
#[test]
fn detects_images_by_content() {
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
    for (media, encoded) in images {
        let bytes = STANDARD.decode(encoded).unwrap();
        assert_eq!(
            data_url(&bytes).unwrap(),
            format!("data:{media};base64,{encoded}")
        );
    }
}

/// An SVG in a document's body, or text starting with a BMP signature, is not an image.
#[test]
fn rejects_text_that_is_not_an_image() {
    for content in [
        "ordinary text",
        "BM report for the current quarter",
        "<html><svg xmlns='http://www.w3.org/2000/svg'/></html>",
        "<svg xmlns='urn:unrelated'/>",
    ] {
        let err = data_url(content.as_bytes()).unwrap_err();
        assert!(err.to_string().contains("image"), "{err:#}");
    }
}
