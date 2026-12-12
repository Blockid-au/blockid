// G37 review F1-2 — the ONE rule for "is this a guest pitch-deck upload?".
//
// /api/guest-analysis/upload-pitch writes the deck to UPLOAD_DIR under a
// random server-minted name (`<ms timestamp>-<32 hex>.<pdf|docx>`) and hands
// the absolute path back to the browser, which passes it to create-order as
// `inputValue`. That value is client-controlled, so before anything opens it
// (create-order 400s, the runner / guest Full hand-off refuse) it must be:
//
//   1. absolute and already normalised (no `..`, no `//`, no trailing `/`);
//   2. directly inside one of the guest upload roots — not anywhere in /tmp;
//   3. named exactly like the upload route names files;
//   4. on disk: a regular file (not a symlink), whose realpath is still the
//      same name inside the realpath of its root (a symlinked root or a
//      swapped-in link resolves somewhere else and is refused).
//
// Checks 1–3 are pure (`isGuestUploadPathShape`); 4 touches the file system
// (`resolveGuestUploadPath`). Roots are injectable for the colocated suite.

import path from "node:path";
import { existsSync, promises as fsp } from "node:fs";

/** Where the upload route writes (the persistent volume first, when mounted). */
export const GUEST_UPLOAD_ROOTS = ["/app/guest-uploads", "/tmp/guest-uploads"] as const;

/** `<Date.now()>-<randomBytes(16) hex>.<ext from the validated MIME>`. */
export const GUEST_UPLOAD_NAME_RE = /^\d{10,16}-[0-9a-f]{32}\.(pdf|docx)$/;

/** The directory the upload route writes to on this host. */
export function guestUploadDir(): string {
  return existsSync(GUEST_UPLOAD_ROOTS[0]) ? GUEST_UPLOAD_ROOTS[0] : GUEST_UPLOAD_ROOTS[1];
}

/** Pure shape check — see the header (rules 1–3). */
export function isGuestUploadPathShape(p: unknown, roots: readonly string[] = GUEST_UPLOAD_ROOTS): p is string {
  if (typeof p !== "string" || p.length === 0 || p.length > 512) return false;
  if (!path.isAbsolute(p) || p.includes("\0")) return false;
  // A normalised path is its own resolve — `..`, `.`, `//`, a trailing `/` all differ.
  if (path.resolve(p) !== p) return false;
  const dir = path.dirname(p);
  if (!roots.some((r) => path.resolve(r) === dir)) return false;
  return GUEST_UPLOAD_NAME_RE.test(path.basename(p));
}

/**
 * The upload path, verified on disk (rule 4), or null. Never throws.
 */
export async function resolveGuestUploadPath(p: unknown, roots: readonly string[] = GUEST_UPLOAD_ROOTS): Promise<string | null> {
  if (!isGuestUploadPathShape(p, roots)) return null;
  try {
    const st = await fsp.lstat(p);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    const [realFile, realRoot] = await Promise.all([fsp.realpath(p), fsp.realpath(path.dirname(p))]);
    const realRoots = await Promise.all(roots.map((r) => fsp.realpath(r).catch(() => null)));
    if (!realRoots.includes(realRoot)) return null;
    if (realFile !== path.join(realRoot, path.basename(p))) return null;
    return p;
  } catch {
    return null;
  }
}
