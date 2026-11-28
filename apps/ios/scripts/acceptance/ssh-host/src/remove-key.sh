umask 077
cd || exit 1
f=.ssh/authorized_keys
[ -f "$f" ] || exit 3
l=$f.octoboard-lock
trap '' HUP INT TERM PIPE
if ! mkdir "$l" 2>/dev/null; then
if ! [ -e "$l" ] && ! [ -L "$l" ] && e=$(mkdir "$l" 2>&1); then :
elif [ -e "$l" ] || [ -L "$l" ]; then printf file-locked; exit 5
else echo "$l could not be made: $e" >&2; exit 1
fi
fi
if ! mkdir "$l/$$"; then rmdir "$l"; exit 1; fi
(
umask 077
cd || exit 1
f=.ssh/authorized_keys
[ -f "$f" ] || exit 3
LC_ALL=C grep -a -qF -- '{body}' "$f"
case $? in 0) ;; 1) exit 3 ;; *) exit 1 ;; esac
if ! [ -w "$f" ]; then echo "$f cannot be written" >&2; exit 1; fi
d=$(mktemp -d "${TMPDIR:-/tmp}/octoboard-keys.XXXXXX") || exit 1
trap 'rm -rf "$d"' EXIT
cp "$f" "$d/before" || exit 1
LC_ALL=C grep -a -vF -- '{body}' "$d/before" > "$d/kept"
[ $? -le 1 ] || exit 1
if [ -n "$(tail -c 1 "$d/before")" ] && ! tail -n 1 "$d/before" | LC_ALL=C grep -a -qF -- '{body}'; then
head -c $(($(wc -c < "$d/kept") - 1)) "$d/kept" > "$d/trimmed" || exit 1
mv "$d/trimmed" "$d/kept" || exit 1
fi
cmp -s "$f" "$d/before" 2>/dev/null
c=$?
if [ $c -gt 1 ] && now=$(od -An -v -tx1 "$f") && was=$(od -An -v -tx1 "$d/before"); then
[ "$now" = "$was" ]
c=$?
fi
case $c in 0) ;;
1) echo "$f was changed by another program meanwhile: nothing was written to it" >&2; exit 1 ;;
*) echo "$f could not be compared with its copy: nothing was written to it" >&2; exit 1 ;;
esac
if ! cat "$d/kept" > "$f"; then
if cat "$d/before" > "$f"; then exit 1; fi
trap - EXIT
printf 'file-incomplete %s' "$d/before"
echo "$f may be incomplete: writing it failed, and so did putting its content back" >&2
exit 4
fi
)
s=$?
rmdir "$l/$$" && rmdir "$l"
exit "$s"
