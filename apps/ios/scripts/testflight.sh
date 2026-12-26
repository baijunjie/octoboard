#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "$*" >&2; exit 2; }
action=${1:-}
case "$action" in
  check|archive|export) ;;
  upload) [[ ${2:-} == --confirm-upload ]] || fail 'Pass --confirm-upload to send this IPA to Apple.' ;;
  *) fail 'Expected check, archive, export or upload --confirm-upload.' ;;
esac

version=${IOS_VERSION:?Set IOS_VERSION, for example 0.3.0}
build=${IOS_BUILD:?Set IOS_BUILD to a new positive integer}
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $build =~ ^[1-9][0-9]{0,3}$ ]] || fail 'Invalid version or build number.'
dir="$PWD/build/testflight/$version-$build"
archive="$dir/Octoboard.xcarchive"
ipa="$dir/export/Octoboard.ipa"
digest="$dir/export.sha256"

# A generic Release check can omit push. Every distribution step must agree with the approved deployment.
push=${OCTOBOARD_PUSH_ENABLED-NO}
origin=${OCTOBOARD_PUSH_ORIGIN-}
aps=${OCTOBOARD_APS_ENVIRONMENT-production}
if [[ $action != check || $push != NO || -n $origin ]]; then
  [[ $push == YES && $aps == production ]] || fail 'Distribution requires push enabled and production APNs.'
  [[ -n $origin && $origin == "${IOS_PRODUCTION_PUSH_ORIGIN:-}" ]] || fail 'Missing or unapproved production push origin.'
  node -e '
    const origin = process.argv[1];
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.origin !== origin || url.port === "0" ||
        url.hostname.length > 253 || !url.hostname.includes(".") ||
        !url.hostname.split(".").every(label => label.length <= 63 && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label)) ||
        /(^|[.-])(localhost|sandbox|staging|test|development|invalid|local)([.-]|$)/.test(url.hostname) ||
        (process.argv[2] !== "check" && /(^|\.)example\.(org|net|com)$/.test(url.hostname)) ||
        /^\d+$/.test(url.hostname.split(".").at(-1))) process.exit(1);
  ' "$origin" "$action" || fail 'Expected a canonical production HTTPS origin.'
fi

check_app() {
  local app=$1
  local plist="$app/Info.plist"
  [[ $(plutil -extract CFBundleIdentifier raw "$plist") == dev.octoboard.ios ]]
  [[ $(plutil -extract CFBundleShortVersionString raw "$plist") == "$version" ]]
  [[ $(plutil -extract CFBundleVersion raw "$plist") == "$build" ]]
  [[ $(plutil -extract OctoboardPushEnabled raw "$plist") == "$push" ]]
  [[ $(plutil -extract OctoboardPushOrigin raw "$plist") == "$origin" ]]
  [[ $(plutil -extract OctoboardPushEnvironment raw "$plist") == "$aps" ]]
  [[ -s "$app/Acknowledgements.txt" && -s "$app/lucide-icons.txt" ]]
  plutil -lint "$app/PrivacyInfo.xcprivacy"
}

case "$action" in
  check|archive)
    jobs=${IOS_JOBS:-4}
    [[ $jobs == 4 || $jobs == 2 ]] || fail 'Set IOS_JOBS to 4 or 2.'
    [[ $(df -k . | awk 'END {print $4}') -ge 10485760 ]] || fail 'Less than 10 GiB free.'
    [[ $(sysctl -n kern.memorystatus_vm_pressure_level) != 4 ]] || fail 'Memory pressure is critical.'
    mkdir -p "$dir"
    signing=YES
    if [[ $action == check ]]; then
      archive="$dir/Unsigned.xcarchive"
      signing=NO
    else
      rm -f "$digest"
      [[ ! -e $archive ]] || fail 'Archive already exists. Move it aside or increment IOS_BUILD.'
    fi
    node scripts/generate.mjs
    xcodebuild -project Octoboard.xcodeproj -scheme Octoboard -configuration Release \
      -destination 'generic/platform=iOS' -jobs "$jobs" -derivedDataPath "$PWD/build/DerivedData" \
      -skipPackagePluginValidation -archivePath "$archive" MARKETING_VERSION="$version" \
      CURRENT_PROJECT_VERSION="$build" OCTOBOARD_PUSH_ENABLED="$push" OCTOBOARD_PUSH_ORIGIN="$origin" \
      OCTOBOARD_APS_ENVIRONMENT="$aps" CODE_SIGNING_ALLOWED="$signing" archive
    check_app "$archive/Products/Applications/Octoboard.app"
    exit 0
    ;;
  export)
    rm -f "$digest"
    [[ ! -e $ipa ]] || fail 'Move the previous export aside before exporting again.'
    check_app "$archive/Products/Applications/Octoboard.app"
    xcodebuild -exportArchive -archivePath "$archive" -exportPath "$dir/export" \
      -exportOptionsPlist scripts/TestFlightExport.plist
    ;;
  upload)
    [[ -s "$digest" && $(shasum -a 256 "$ipa") == "$(cat "$digest")" ]] || fail 'Export missing or changed.'
    ;;
esac

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
ditto -x -k "$ipa" "$scratch"
app="$scratch/Payload/Octoboard.app"
check_app "$app"
codesign --verify --deep --strict "$app"
codesign -d --entitlements - "$app" > "$scratch/signed.plist"
[[ $(plutil -extract aps-environment raw "$scratch/signed.plist") == production ]] || fail 'Expected production APNs in the signed IPA.'
[[ $(plutil -extract get-task-allow raw "$scratch/signed.plist") == false ]] || fail 'Expected a distribution signature.'
if [[ $action == export ]]; then
  shasum -a 256 "$ipa" | tee "$digest"
else
  : "${ASC_KEY_ID:?}" "${ASC_ISSUER_ID:?}" "${ASC_KEY_PATH:?}"
  [[ $ASC_KEY_PATH == /* && -f "$ASC_KEY_PATH" ]] || fail 'Check ASC_KEY_PATH.'
  xcrun altool --upload-package "$ipa" --api-key "$ASC_KEY_ID" --api-issuer "$ASC_ISSUER_ID" --p8-file-path "$ASC_KEY_PATH"
fi
