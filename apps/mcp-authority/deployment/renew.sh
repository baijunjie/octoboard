#!/bin/sh
# Run on the signer host from a timer. The issuer adapter reads a public
# CSR on stdin and returns a PEM chain, leaf first, on stdout.
set -eu
umask 077
if [ "$#" -ne 4 ]; then
    echo "Usage: renew.sh PRIVATE_DIRECTORY ZONE ISSUER_ADAPTER AUTHORITY_BINARY" >&2
    exit 2
fi
directory=$1
zone=$2
issue=$3
authority=$4
case "$zone" in
    ''|*[!a-z0-9.-]*) exit 2 ;;
esac
active=$directory/wildcard.pem
status=$("$authority" renewal-status "$directory" "$zone")
case "$status" in
    current) exit 0 ;;
    due) ;;
    *) exit 1 ;;
esac

work=$(mktemp -d "$directory/.renew.XXXXXXXX")
trap 'rm -f "$work/key" "$work/request" "$work/chain" "$work/next" "$work/old"; rmdir "$work"' EXIT
openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -noenc \
    -subj '/' -addext "subjectAltName=DNS:*.$zone" \
    -keyout "$work/key" -out "$work/request"
"$issue" < "$work/request" > "$work/chain"
cat "$work/chain" "$work/key" > "$work/next"
"$authority" check "$directory" "$zone" "$work/next"
if [ -f "$active" ] && "$authority" check "$directory" "$zone" "$active"; then
    cp "$active" "$work/old"
    mv "$work/old" "$directory/previous.pem"
fi
mv "$work/next" "$active"
