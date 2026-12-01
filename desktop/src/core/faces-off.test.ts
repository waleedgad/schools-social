import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openDb } from "./db";
import { Engine } from "./engine";

// B-145 (0.20): when AuraFace finished downloading, the app read every
// photo's faces again (rescanAll) even with face recognition switched off.
// That re-read replaced faces that were waiting for a teacher's answer.
// Switched off: nothing is queued, the photos stay "not read yet" and are
// queued as soon as it is switched on.
test("B-145: no face reading while face recognition is off, queued when it is switched on", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "hub-faces-off-"));
  mkdirSync(path.join(dir, "Photos"));
  const db = openDb(path.join(dir, "library.db"));
  let on = false;
  const engine = new Engine({ db, library: path.join(dir, "Photos"), cache: path.join(dir, "cache"), models: dir, faces: () => on, paused: () => true, onChange: () => {} });
  db.prepare("insert into photos (path, name, ext, size, mtime, added_at, width, height, thumb, faces_scanned) values ('/x/a.jpg', 'a.jpg', '.jpg', 1, 1, 1, 100, 100, 1, 1)").run();
  const queue = () => (engine as unknown as { faceWork: number[] }).faceWork.length;

  engine.rescanAll();
  assert.equal(queue(), 0, "nothing read while switched off");
  assert.equal((db.prepare("select faces_scanned from photos").get() as { faces_scanned: number }).faces_scanned, 0, "still marked to read later");

  on = true;
  engine.queueFaceScan();
  assert.equal(queue(), 1, "queued once switched on");
  db.close();
});
