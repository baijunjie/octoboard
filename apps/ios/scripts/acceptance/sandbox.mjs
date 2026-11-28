// The macOS sandbox every daemon and command of an acceptance host runs in: it writes only below the host's own
// directory, reads nothing of the users' homes or the machine's SSH keys, reaches the network on loopback alone and
// signals only processes of its own.

const quote = (text) => JSON.stringify(text);

/** The profile for the host whose directory (its real path) is `root`. */
export function sandboxProfile(root) {
  const own = `(subpath ${quote(root)})`;
  return `(version 1)
(allow default)
(deny file-read* file-write* (subpath "/Users") (subpath "/private/etc/ssh"))
(deny file-write*)
(allow file-read* ${own})
(allow file-write* ${own} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/ptmx") (regex #"^/dev/tty"))
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*") ${own})
(deny network-bind)
(allow network-bind (local ip "localhost:*") ${own})
(deny signal)
(allow signal (target same-sandbox))
(deny appleevent-send)
(deny mach-lookup
  (global-name "com.apple.SecurityServer")
  (global-name "com.apple.securityd.xpc")
  (global-name "com.apple.pasteboard.1")
  (global-name "com.apple.coreservices.launchservicesd")
  (global-name "com.apple.lsd.modifydb"))
(deny process-exec
  (literal "/usr/bin/open")
  (literal "/usr/bin/osascript")
  (literal "/usr/bin/security")
  (literal "/bin/launchctl"))
`;
}
