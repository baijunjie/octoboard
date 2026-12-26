# Localized App Store assets

Run this from a dedicated checkout on an Apple silicon Mac with the [iOS prerequisites](../apps/ios/README.md), an iOS 26.5 simulator runtime, uv and Homebrew libraqm. The tools generate review files locally. They never authenticate with App Store Connect.

## Generate the assets

From the repository root, install the workspace dependencies, then build the Debug app. Keep 10 GiB free. Check `sysctl -n kern.memorystatus_vm_pressure_level` before building. If it reaches 4, pause and resume with two jobs after pressure clears. Each checkout has its own DerivedData.

```sh
pnpm install --frozen-lockfile
pnpm --filter @octoboard/ios build -jobs 4 -configuration Debug ONLY_ACTIVE_ARCH=YES ARCHS=arm64
cd apps/ios/store
export DYLD_FALLBACK_LIBRARY_PATH="$(brew --prefix)/lib"
out="$HOME/Documents/Octoboard-Releases/app-store"
python3 check.py
uv run --with pillow==13.0.0 --with fonttools python -m unittest
uv run --with pillow==13.0.0 --with fonttools python render.py "$out" --check
uv run --with pillow==13.0.0 python capture.py
uv run --with pillow==13.0.0 --with fonttools python render.py "$out"
```

The [language manifests](../apps/ios/store/locales/) contain six store fields, six manually broken headlines and fictional data for the Atlas workspace. Keep each headline on two lines. The [locale map](../apps/ios/store/locales.json) covers all 17 app languages. Copy the same metadata and images to each listed store locale. There are 23 destinations. English covers the US, UK, Canada and Australia. Spanish covers Spain and Mexico. French covers France and Canada. Both Portuguese locales share the Brazilian wording used by the app. Chinese uses the two script codes for Apple and the two region tags for Octoboard.

### Capture sources

Both capture and rendering default to all 17 languages. Run `capture.py` against the Debug simulator build. It creates a fresh device for each language and family. The iPad test selects Full Screen Apps in the temporary simulator’s settings. Use `--jobs 2` after memory pressure clears. The script deletes its simulators on exit. After a forced termination, shut down and delete only the UUID printed by the script.

Only Debug reads the scripted connection data from `SIMCTL_CHILD_DEMO_STORE` and `SIMCTL_CHILD_DEMO_QUESTION_CONTENT`. All names, terminal output, account details and reports are fictional. No SSH connection or private key is needed. The scenes show workspace orchestration, the terminal and composer, Git file changes, a decision card, a report and connected computers. File browsing and Git changes share a switch, so the change list shows both paths and line counts.

The Hindi demo uses Romanized Hindi in the terminal only. The native terminal separates some Devanagari combining marks across grid cells. Keep the rest of the Hindi interface and metadata in Devanagari. The Arabic terminal uses a single-line prompt so that bidirectional text does not split a box across the screen.

Originals remain under ignored `apps/ios/build/store/<language>/<family>/`. The renderer writes `<language>/metadata.json`, `<language>/{iphone,ipad}/1.png` through `6.png` and review sheets named `<language>-iphone.png` and `<language>-ipad.png`. A full render also assembles the 204 screenshots in `all.png`. Use `render.py "$out" --overview` to rebuild this sheet after individual retakes. Keep the output outside the repository. Never submit the review sheets. To retake a subset, append `--family iphone --languages zh-CN --scenes 1 5` to the capture command and `--family iphone --languages zh-CN` to the render command.

The App Store needs an iPhone set and, since the app runs on iPad, a 13-inch iPad set. Use the native portrait captures from iPhone 17 Pro Max (1320 × 2868) and iPad Pro 13-inch M5 (2064 × 2752). These cover the smaller displays through Apple’s scaling. The PNGs are opaque RGB. Each image contains one complete simulator screen. The renderer checks source dimensions, the finished frame bounds, glyph coverage, shaping support and headline fit.

## Review before publishing

Inspect **all** images in both sizes. Automated stability checks can miss an operating system banner, a loading view or a truncated label. Check the workspace names, session hierarchy, branch, selected answer, chart bars and test output. Check right-to-left navigation and Arabic letter joining, keeping file names and code in their original order. Retake any scene with stray content. Recheck translated names against the app and review feature claims when the product changes.

Confirm the **support URL** and **privacy policy URL** with the publisher. Leave both unset in the drafts until confirmed. The proposed primary language is en-US. The first version has no What’s New field, so keep `whatsNew` as a launch draft and write release-specific notes for subsequent versions. Check the name (2–30 characters), subtitle (30), promotional text (170), description and release notes (4,000 each), and keywords (100 UTF-8 bytes total, each longer than two characters). Review keywords for trademarks by hand as well. The denylist covers only common names.

## Artwork and fonts

The mark comes from the repository’s [Octoboard logo](../assets/branding/logo.png). The renderer places the complete iOS simulator capture in a drawn frame. Headlines use Geist for Latin and Cyrillic text, Noto Sans Arabic, Devanagari and Thai for those scripts and Noto Sans JP, KR, SC and TC for Japanese, Korean and the two Chinese scripts. Each family is under the SIL Open Font License 1.1. See each family’s OFL.txt in the [pinned Google Fonts tree](https://github.com/google/fonts/tree/23e54b51ddffbc7713c583748e3bd86f62b1fa4a/ofl). Fonts download to the ignored build directory and are checked against [SHA-256 digests](../apps/ios/store/fonts.json). No fonts are redistributed. The native UI uses the simulator’s system fonts. Pillow uses libraqm for direction, shaping and mark placement.

## Storefront coverage

The table groups all 175 storefronts by the available localizations in this release. The first column is Apple’s default where translated. Primary indicates an untranslated default. The second lists additional matching localizations for device language preferences. Availability, system settings and the primary language affect what a particular customer sees. For example, Japan defaults to Japanese with US English available, while India defaults to UK English with Hindi available. The last column uses Apple’s three-letter territory identifiers.

| Default | Additional locales | Storefronts |
| --- | --- | --- |
| Primary | en-GB | NLD, SWE |
| de-DE | en-GB, fr-FR, it | CHE |
| de-DE | en-GB | AUT, DEU |
| en-AU | en-GB | AUS, NZL |
| en-CA | fr-CA | CAN |
| en-GB | ar-SA, fr-FR | DZA, EGY, LBN, MAR, MRT, TUN |
| en-GB | ar-SA | ARE, BHR, IRQ, JOR, KWT, LBY, OMN, QAT, SAU, YEM |
| en-GB | es-MX | BLZ, URY |
| en-GB | fr-FR, de-DE | LUX |
| en-GB | fr-FR | BEL, BEN, BFA, COD, COG, GNB, GUY, KHM, LAO, MDG, MLI, MUS, NER, RWA, SEN, SYC, TCD, TTO, VUT |
| en-GB | hi | IND |
| en-GB | id | IDN |
| en-GB | ru | UKR |
| en-GB | th | THA |
| en-GB | tr | CYP, TUR |
| en-GB | vi | VNM |
| en-GB | zh-Hans | SGP |
| en-GB | — | AFG, AGO, AIA, ALB, ARM, ATG, AZE, BGR, BHS, BIH, BLR, BMU, BRB, BRN, BTN, BWA, CPV, CYM, CZE, DMA, DNK, EST, FIN, FJI, FSM, GBR, GEO, GHA, GMB, GRC, GRD, HRV, HUN, IRL, ISL, ISR, JAM, KAZ, KEN, KGZ, KNA, LBR, LCA, LKA, LTU, LVA, MDA, MDV, MKD, MLT, MMR, MNE, MNG, MOZ, MSR, MWI, MYS, NAM, NGA, NOR, NPL, NRU, PAK, PHL, PLW, PNG, POL, ROU, SLB, SLE, SRB, STP, SUR, SVK, SVN, SWZ, TCA, TJK, TKM, TON, TZA, UGA, UZB, VCT, VGB, XKS, ZAF, ZMB, ZWE |
| en-US | ar-SA, zh-Hans, zh-Hant, fr-FR, ko, pt-BR, ru, es-MX, vi | USA |
| es-ES | en-GB | ESP |
| es-MX | en-GB | ARG, BOL, CHL, COL, CRI, DOM, ECU, GTM, HND, MEX, NIC, PAN, PER, PRY, SLV, VEN |
| fr-FR | en-GB | CIV, CMR, FRA, GAB |
| it | en-GB | ITA |
| ja | en-US | JPN |
| ko | en-GB | KOR |
| pt-BR | en-GB | BRA |
| pt-PT | en-GB | PRT |
| ru | en-GB | RUS |
| zh-Hans | en-GB | CHN |
| zh-Hant | en-GB | HKG, MAC, TWN |

## Apple references

- [Screenshot specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/)
- [Storefront languages](https://developer.apple.com/help/app-store-connect/reference/app-information/app-store-localizations/) and [locale shortcodes](https://developer.apple.com/documentation/appstoreconnectapi/managing-metadata-in-your-app-by-using-locale-shortcodes)
- [App information](https://developer.apple.com/help/app-store-connect/reference/app-information/app-information/) and [platform version information](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/)
