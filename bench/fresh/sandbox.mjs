// The sandbox of a run, for compare.mjs and check.mjs alike, and the one the other machine lives in.
import { homedir } from "node:os";
import { DENY } from "../real/ps.mjs";
const HOME = homedir(), TOPS = ["/Users", "/Applications", "/Library", "/System", "/System/Library", "/System/Volumes", "/System/Volumes/Data", "/private", "/private/var", "/private/tmp", "/usr", "/opt", "/opt/homebrew", "/Volumes", "/bin", "/sbin", "/private/etc"].map((d) => `(literal "${d}")`).join("");
// Programs that would show the stand-ins from outside, or reach the desktop of the machine.
const MORE = `(deny process-exec ${["/usr/sbin/lsof", "/usr/sbin/netstat", "/usr/bin/nettop", "/usr/bin/osascript", "/usr/bin/open", "/usr/sbin/screencapture"].map((p) => `(literal "${p}")`).join("")})`;
export const local = ({ W, stage }) => `(version 1)(allow default)${DENY}${MORE}
(deny signal)(allow signal (target same-sandbox))
(deny network-outbound)(allow network-outbound (remote ip "localhost:*") (remote unix-socket))
(deny file-read* (subpath "${HOME}") (subpath "/private/tmp/cg") (subpath "/private/tmp/hosts"))(allow file-read-metadata)
(allow file-read* (subpath "${W}")${stage ? ` (subpath "${stage}")` : ""})
(deny file-read-data ${TOPS})
(deny file-write*)(allow file-write* (subpath "${W}") (subpath "/dev"))
`;
export const far = ({ W, R }) => `(version 1)(allow default)${DENY}${MORE}
(deny signal)(allow signal (target same-sandbox))
(deny network*)(allow network-outbound (remote unix-socket))
(deny file-read* (subpath "${HOME}") (subpath "/private/tmp"))(allow file-read-metadata)(allow file-read* (subpath "${R}"))
(allow network-outbound (literal "${W}/tools.sock"))
(deny file-read-data ${TOPS})
(deny file-write*)(allow file-write* (subpath "${R}") (subpath "/dev"))
`;
