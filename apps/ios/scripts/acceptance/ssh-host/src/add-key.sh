umask 077
cd || exit 1
f=.ssh/authorized_keys
mkdir -p .ssh || exit 1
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
mkdir -p .ssh || exit 1
f=.ssh/authorized_keys
if [ -f "$f" ] && LC_ALL=C grep -a -qF -- '{body}' "$f"; then exit 0; fi
if [ -s "$f" ] && [ -n "$(tail -c 1 "$f")" ]; then echo >> "$f" || exit 1; fi
printf '%s\n' '{line}' >> "$f"
)
s=$?
rmdir "$l/$$" && rmdir "$l"
exit "$s"
