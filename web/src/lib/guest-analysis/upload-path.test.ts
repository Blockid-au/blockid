// G37 F1-2 — the guest upload path rule: dir + random name + real file, no
// traversal, no symlinks. Uses a real temp directory as the upload root.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { GUEST_UPLOAD_NAME_RE, isGuestUploadPathShape, resolveGuestUploadPath } from "./upload-path";

const NAME = "1765500000000-0123456789abcdef0123456789abcdef.pdf";
let base: string;
let root: string;
let outside: string;

beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "guest-upload-test-")));
  root = path.join(base, "guest-uploads");
  outside = path.join(base, "elsewhere");
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(path.join(root, NAME), "%PDF-1.4 deck");
  writeFileSync(path.join(outside, NAME), "secret");
  writeFileSync(path.join(outside, "passwd"), "root:x:0:0");
  // A link inside the root named like an upload, pointing outside it.
  symlinkSync(path.join(outside, "passwd"), path.join(root, "1765500000001-0123456789abcdef0123456789abcdef.pdf"));
  // A symlinked root that resolves to a different directory.
  symlinkSync(outside, path.join(base, "linked-root"));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("isGuestUploadPathShape", () => {
  it("accepts the exact names the upload route mints, in the production roots", () => {
    expect(isGuestUploadPathShape(`/tmp/guest-uploads/${NAME}`)).toBe(true);
    expect(isGuestUploadPathShape(`/app/guest-uploads/${NAME.replace(".pdf", ".docx")}`)).toBe(true);
    expect(GUEST_UPLOAD_NAME_RE.test(NAME)).toBe(true);
  });

  it.each([
    ["anything else under /tmp", `/tmp/${NAME}`],
    ["another /tmp subdir", `/tmp/intake-uploads/${NAME}`],
    ["traversal out of the root", `/tmp/guest-uploads/../../etc/passwd`],
    ["traversal back into the root", `/tmp/guest-uploads/../guest-uploads/${NAME}`],
    ["a nested dir", `/tmp/guest-uploads/x/${NAME}`],
    ["double slash", `/tmp//guest-uploads/${NAME}`],
    ["relative", `tmp/guest-uploads/${NAME}`],
    ["a client-chosen name", "/tmp/guest-uploads/deck.pdf"],
    ["the wrong extension", `/tmp/guest-uploads/${NAME.replace(".pdf", ".sh")}`],
    ["a NUL byte", `/tmp/guest-uploads/${NAME}\0.pdf`],
    ["/etc/passwd", "/etc/passwd"],
    ["not a string", 42],
  ])("refuses %s", (_label, p) => {
    expect(isGuestUploadPathShape(p)).toBe(false);
  });
});

describe("resolveGuestUploadPath", () => {
  it("returns the path of a real upload in the root", async () => {
    expect(await resolveGuestUploadPath(path.join(root, NAME), [root])).toBe(path.join(root, NAME));
  });

  it("refuses a missing file", async () => {
    expect(await resolveGuestUploadPath(path.join(root, "1765500000002-0123456789abcdef0123456789abcdef.pdf"), [root])).toBeNull();
  });

  it("refuses a symlink inside the root that points outside it", async () => {
    expect(await resolveGuestUploadPath(path.join(root, "1765500000001-0123456789abcdef0123456789abcdef.pdf"), [root])).toBeNull();
  });

  it("a path under a symlink to the root is not the root (the dir must BE a configured root)", async () => {
    // linked-root → elsewhere; only `root` is configured.
    expect(await resolveGuestUploadPath(path.join(base, "linked-root", NAME), [root])).toBeNull();
  });

  it("refuses traversal even when the target exists", async () => {
    expect(await resolveGuestUploadPath(`${root}/../elsewhere/${NAME}`, [root])).toBeNull();
  });

  it("refuses a real file outside the configured roots", async () => {
    expect(await resolveGuestUploadPath(path.join(outside, NAME), [root])).toBeNull();
  });
});
