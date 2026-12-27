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
name=$(node -p 'require("../../config/app.json").name')
archive="$dir/$name.xcarchive"
ipa="$dir/export/$name.ipa"
digest="$dir/export.sha256"

settings=$(node --input-type=module -e '
  import { releasePushConfig, validatedPushConfig } from "./scripts/push-config.mjs";
  const config = process.argv[1] === "check" ? validatedPushConfig(process.env, true) : releasePushConfig();
  console.log(config.enabled, config.environment, config.topic, config.origin);
' "$action") || fail 'Invalid push configuration.'
read -r push aps topic origin <<< "$settings"

check_app() {
  local app=$1
  local plist="$app/Info.plist"
  [[ $(plutil -extract CFBundleIdentifier raw "$plist") == "$topic" ]] || fail 'CFBundleIdentifier mismatch.'
  [[ $(plutil -extract CFBundleShortVersionString raw "$plist") == "$version" ]] || fail 'CFBundleShortVersionString mismatch.'
  [[ $(plutil -extract CFBundleVersion raw "$plist") == "$build" ]] || fail 'CFBundleVersion mismatch.'
  [[ $(plutil -extract OctoboardPushEnabled raw "$plist") == "$push" ]] || fail 'OctoboardPushEnabled mismatch.'
  [[ $(plutil -extract OctoboardPushOrigin raw "$plist") == "$origin" ]] || fail 'OctoboardPushOrigin mismatch.'
  [[ $(plutil -extract OctoboardPushEnvironment raw "$plist") == "$aps" ]] || fail 'OctoboardPushEnvironment mismatch.'
  [[ -s "$app/Acknowledgements.txt" ]] || fail 'Missing or empty Acknowledgements.txt.'
  [[ -s "$app/lucide-icons.txt" ]] || fail 'Missing or empty lucide-icons.txt.'
  [[ -s "$app/DirectLicenses.txt" ]] || fail 'Missing or empty DirectLicenses.txt.'
  plutil -lint "$app/PrivacyInfo.xcprivacy" || fail 'Missing or invalid PrivacyInfo.xcprivacy.'
  xcrun lipo "$app/$name" -verify_arch arm64 || fail 'Missing arm64 executable.'
}

require_key() {
  [[ -n ${ASC_KEY_ID:-} && -n ${ASC_ISSUER_ID:-} && -n ${ASC_KEY_PATH:-} ]] || fail 'Set ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH.'
  [[ $ASC_KEY_PATH == /* && -f "$ASC_KEY_PATH" && -r "$ASC_KEY_PATH" ]] || fail 'Check ASC_KEY_PATH.'
}

if [[ $action != upload ]]; then
  jobs=${IOS_JOBS:-4}
  [[ $jobs == 4 || $jobs == 2 ]] || fail 'Set IOS_JOBS to 4 or 2.'
  options=(-quiet -jobs "$jobs")
  if [[ $action != check ]]; then
    require_key
    options+=(-allowProvisioningUpdates -authenticationKeyPath "$ASC_KEY_PATH"
      -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
  fi
  [[ $(df -k . | awk 'END {print $4}') -ge 10485760 ]] || fail 'Less than 10 GiB free.'
  [[ $(sysctl -n kern.memorystatus_vm_pressure_level) != 4 ]] || fail 'Memory pressure is critical.'
fi

case "$action" in
  check|archive)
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
    xcodebuild "${options[@]}" -project Octoboard.xcodeproj -scheme Octoboard -configuration Release \
      -destination 'generic/platform=iOS' -derivedDataPath "$PWD/build/DerivedData" \
      -skipPackagePluginValidation -archivePath "$archive" MARKETING_VERSION="$version" \
      CURRENT_PROJECT_VERSION="$build" OCTOBOARD_PUSH_ENABLED="$push" OCTOBOARD_PUSH_ORIGIN="$origin" \
      OCTOBOARD_APS_ENVIRONMENT="$aps" CODE_SIGNING_ALLOWED="$signing" archive
    check_app "$archive/Products/Applications/$name.app"
    exit 0
    ;;
  export)
    rm -f "$digest"
    [[ ! -e $ipa ]] || fail 'Move the previous export aside before exporting again.'
    check_app "$archive/Products/Applications/$name.app"
    xcodebuild -exportArchive "${options[@]}" -archivePath "$archive" -exportPath "$dir/export" \
      -exportOptionsPlist scripts/TestFlightExport.plist
    ;;
  upload)
    [[ -s "$digest" && $(shasum -a 256 "$ipa") == "$(cat "$digest")" ]] || fail 'Export missing or changed.'
    ;;
esac

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
ditto -x -k "$ipa" "$scratch"
app="$scratch/Payload/$name.app"
check_app "$app"
codesign --verify --deep --strict "$app"
codesign -d --entitlements - --der "$app" | derq query -x > "$scratch/signed.plist"
[[ $(plutil -extract aps-environment raw "$scratch/signed.plist") == production ]] || fail 'Expected production APNs in the signed IPA.'
[[ $(plutil -extract get-task-allow raw "$scratch/signed.plist") == false ]] || fail 'Expected a distribution signature.'
if [[ $action == export ]]; then
  shasum -a 256 "$ipa" | tee "$digest"
else
  require_key
  xcrun altool --upload-package "$ipa" --api-key "$ASC_KEY_ID" --api-issuer "$ASC_ISSUER_ID" --p8-file-path "$ASC_KEY_PATH"
fi
