#!/bin/bash
# Run only from the private deployment directory after inspecting the selected account.
set +x
set -euo pipefail
umask 077
[[ -t 0 && -t 1 && -f wrangler.json ]] || { echo 'Use an interactive terminal in the deployment directory.' >&2; exit 1; }
name=$(node -p 'require("./wrangler.json").name')
wrangler whoami
read -r -p "Upload both secrets to $name on the selected account? Type the Worker name: " answer
[[ -n "$name" && "$answer" == "$name" ]] || exit 1
read -r -s -p 'Absolute path to APNs signing key (.p8): ' key_path
printf '\n'
[[ "$key_path" == /* && -f "$key_path" && -r "$key_path" ]] || exit 1
unset token
read -r -s -p 'TOKEN_KEY (32 bytes as unpadded base64url): ' token
printf '\n'
printf '%s' "$token" | node deployment/secrets.mjs "$key_path" "$name"
