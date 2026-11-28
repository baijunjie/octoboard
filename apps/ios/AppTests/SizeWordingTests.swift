import Foundation
import OctoboardFeatures
import Testing

/// Every size the app shows is written by `Localizer.size`, as the desktop window's `formatFileSize` writes one: decimal
/// units up to gigabytes, one fraction digit at most, and bytes counted in digits.
@Suite struct SizeWordingTests {
  @Test func sizesAreInDecimalUnitsWithOneFractionDigitAtMost() {
    let l = Localizer(daemonLanguage: "en")
    #expect(l.size(0) == "0 bytes")
    #expect(l.size(999) == "999 bytes")
    #expect(l.size(1_000) == "1 kB")
    #expect(l.size(1_250) == "1.3 kB")
    #expect(l.size(412_000_000) == "412 MB")
    #expect(l.size(2_213_400_000) == "2.2 GB")
    #expect(l.size(4_800_000_000_000) == "4,800 GB")
  }

  @Test func aSizeIsWrittenInTheLanguageShown() {
    // German writes the comma and keeps the unit with the number by a no-break space.
    let size = Localizer(daemonLanguage: "de").size(2_213_400_000)
    #expect(size.split(whereSeparator: \.isWhitespace) == ["2,2", "GB"])
    #expect(!size.contains(" "))
  }
}
