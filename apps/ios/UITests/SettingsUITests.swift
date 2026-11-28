import XCTest

/// Settings held by the app, written and read back.
final class SettingsUITests: UITestCase {
  @MainActor
  private func openAppearance() {
    homeTab("Settings").waitOrFail().tap()
    enterAppearance()
  }

  @MainActor
  private func enterAppearance() {
    app.navigationBars["Settings"].waitOrFail()
    if usesHomeColumns {
      expectHomeTabs()
    } else {
      XCTAssertFalse(button(startingWith: "Theme").exists)
      XCTAssertFalse(text("Accent color").exists)
      XCTAssertFalse(button(startingWith: "Markdown style").exists)
      XCTAssertFalse(app.sliders["Conversation font size"].exists)
    }
    tap("Appearance")
    app.navigationBars["Appearance"].waitOrFail()
    if usesHomeColumns { XCTAssertTrue(button("Appearance").waitOrFail().isSelected) }
  }

  /// Settings opens Appearance without a device, and the appearance values survive going back and relaunching.
  @MainActor
  func testAppHeldSettingIsKeptAcrossLaunches() {
    launch(demo: false)
    homeTab("Scheduled tasks").waitOrFail().tap()
    text("Connect a device first").waitOrFail()
    openAppearance()
    button(startingWith: "Theme").waitOrFail().tap()
    tap("Dark")
    tap("Purple")
    button(startingWith: "Markdown style").waitOrFail().tap()
    tap("GitHub")

    if usesHomeColumns {
      tap("Security")
      app.switches["app-lock"].firstMatch.waitOrFail()
    } else {
      app.navigationBars["Appearance"].buttons["Settings"].waitOrFail().tap()
    }
    enterAppearance()
    XCTAssertTrue(button("Purple").waitOrFail().isSelected)

    app.terminate()
    launch(demo: false, reset: false)
    openAppearance()
    text("Dark").waitOrFail()
    XCTAssertTrue(button("Purple").waitOrFail().isSelected)
    text("GitHub").waitOrFail()
  }

  @MainActor
  func testAppearanceSliderStepsAndPersists() throws {
    launch(demo: false)
    openAppearance()
    let slider = app.sliders["Conversation font size"].waitOrFail()
    XCTAssertEqual(slider.value as? String, "15")
    // XCTest reports its requested position before the system slider snaps to a step.
    // Sample the middle of the track to observe neighboring whole-point values.
    let positions = [0.40, 0.44, 0.48, 0.52, 0.56, 0.60, 0.64, 0.68]
    let sizes = try positions.map { position in
      slider.adjust(toNormalizedSliderPosition: position)
      return try XCTUnwrap((slider.value as? String).flatMap(Int.init))
    }
    XCTAssertTrue(zip(sizes, sizes.dropFirst()).contains { $1 == $0 + 1 }, "\(sizes)")
    let selected = try XCTUnwrap(sizes.last)
    XCTAssertGreaterThan(selected, 15)
    slider.adjust(toNormalizedSliderPosition: 0)
    XCTAssertEqual(slider.value as? String, "10")
    slider.adjust(toNormalizedSliderPosition: 1)
    XCTAssertEqual(slider.value as? String, "24")

    app.terminate()
    launch(demo: false, reset: false)
    openAppearance()
    XCTAssertEqual(app.sliders["Conversation font size"].waitOrFail().value as? String, "24")
  }

  @MainActor
  func testAccentChoicesShareTheRowAndHaveSeparateTargets() {
    launch(demo: false)
    openAppearance()
    let title = text("Accent color").waitOrFail()
    let swatches = ["Red", "Orange", "Green", "Blue", "Purple", "Black"].map { button($0).waitOrFail() }
    for swatch in swatches {
      XCTAssertGreaterThanOrEqual(swatch.frame.height, 44)
      XCTAssertEqual(swatch.frame.midY, title.frame.midY, accuracy: 2)
    }
    for (left, right) in zip(swatches, swatches.dropFirst()) {
      XCTAssertEqual(right.frame.midX - left.frame.midX, 34, accuracy: 1)
      XCTAssertLessThanOrEqual(left.frame.maxX, right.frame.minX)
    }

    let blue = button("Blue")
    let red = button("Red")
    XCTAssertTrue(blue.isSelected)
    red.tap()
    XCTAssertTrue(red.isSelected)
    XCTAssertFalse(blue.isSelected)
  }
}
