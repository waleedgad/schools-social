import { existsSync, readFileSync, rmSync, statSync as statNow, statfsSync, writeFileSync } from "node:fs";
import { copyVerified } from "./core/importer";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { watchTree, type TreeWatcher } from "./core/tree-watch";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, protocol, safeStorage, session, shell, Tray } from "electron";
import { autoUpdater } from "electron-updater";
import { canSelfUpdate, macSigner } from "./core/self-update";
import { busy, watchStalls } from "./core/busy";
import { backupLibrary, checkpointInBackground, closeDbFully, encryptLibrary, isPlainLibrary, keyOfDb, LibraryLockedError, openDb, sealCopy, tx, type Db } from "./core/db";
import { allowed, appState, CHECK_EVERY_MS, fromServer, isTestBuild, keyOf, LicenceStore, merge, testLicence, type AppState, type Licence } from "./core/licence";
import { badPhotos, emptyFolders, exactCopies, folderSize, nearIdentical, oldRejected, otherSizes, protectedIds, removeEmptyFolders } from "./core/cleanup";
import { Engine, importPhotos, listFiles } from "./core/engine";
import { likelihood, SHOW_FROM, SURE } from "./core/faces";
import { groupMoves, planFiling } from "./core/filing";
import { eventFolder, isLibraryFile, placeFromPath, safeName, setTermDates, type TermDates } from "./core/library";
import type { Ctx } from "./features/ctx";
import { nameMatches } from "./core/names";
import { binTimer, cleanTimer, manageApi } from "./features/manage";
import { libraryApi, PHOTO_COLUMNS } from "./features/library";
import { importsApi } from "./features/imports";
import { webSync } from "./features/websync";
import { todayApi } from "./features/today";
import { facesApi } from "./features/faces";
import { studentsApi } from "./features/students";
import { coverageApi } from "./features/coverage";
import { booksApi } from "./features/books";
import { postsApi } from "./features/posts";
import { UploadQueue } from "./core/queue";
import { JsonStore } from "./core/store";
import { compareList, parseRows, readSheet, type Known, type StudentRow } from "./core/students";
import { LibrarySync } from "./core/sync";
import { AuraDownload } from "./core/models";
import { visionFaces } from "./core/vision";
import { downloadPhoto, finishCheck, goneWebCopies, pushStudents, reblurWebCopy, removeWebCopies, setOptedOut, summary, waitingPhotos } from "./core/web";
import { exclusive } from "./core/lock";
import { noPostFace, noPostPhoto, noPostWebPhoto, photosOfPeople, webCheck, withCopies } from "./core/privacy";
import { editorPicker, isInside, isOutside } from "./core/paths";

type Watched = { path: string; label: string };
type Settings = {
  server: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  library: string | null;
  backup: string | null;
  email: string | null;
  userId: string | null;
  schoolId: string | null;
  schoolName: string | null;
  role: string | null;
  openAtLogin: boolean;
  language: "ar" | "en";
  // What goes to the website: every new photo, or only picks and post photos.
  sendMode: "picked" | "all";
  faces: boolean;
  paused: boolean;
  watched: Watched[];
  editor: string | null;
  textSize: "normal" | "large";
  theme: "system" | "light" | "dark";
  accent: string;
  quietFrom: string;
  quietTo: string;
  alerts: boolean;
  setupDone: boolean;
  lastBackup: number | null;
  cleanStrict: "gentle" | "normal" | "strict";
  tourDone: boolean;
  rejectMonths: number;
  selfFiling: boolean;
  // 0.4
  autoName: boolean;
  faceVision: boolean;
  motion: "full" | "less";
  contrast: "normal" | "high";
  fileAsk: boolean;
  rawFolders: boolean;
  finderTags: boolean;
  lockOriginals: boolean;
  archive: string | null;
  binAuto: boolean;
  cleanReminder: boolean;
  importPhotographer: string;
  importCategory: string;
  importJunk: boolean;
  importSkipDup: boolean;
  splitGap: number;
  importAutoOpen: boolean;
  importEject: boolean;
  importErase: boolean;
  blurNoPost: boolean;
  teamImportAlert: boolean;
  terms: TermDates[];
  todayLayout: unknown;
  wizard: Record<string, boolean>;
  lastCleanReminder: number;
  calendar: { name: string; start: string; end: string }[];
  // How many missing originals the person said are on a drive they'll plug
  // back in; the Library notice stays hidden until more go missing.
  missingAck: number;
};

const SETTABLE: (keyof Settings)[] = [
  "language", "sendMode", "faces", "paused", "openAtLogin", "textSize", "theme", "accent", "quietFrom", "quietTo", "alerts", "setupDone", "tourDone", "cleanStrict", "rejectMonths", "selfFiling",
  "autoName", "faceVision", "motion", "contrast", "fileAsk", "rawFolders", "finderTags", "lockOriginals", "binAuto", "cleanReminder", "importPhotographer", "importCategory", "importJunk",
  "importSkipDup", "splitGap", "importAutoOpen", "importEject", "importErase", "blurNoPost", "teamImportAlert", "todayLayout", "wizard", "lastCleanReminder", "calendar",
];

// The app connects to this address by itself. A school using its own copy
// of the web app can still type another address if this one fails.
const DEFAULT_SERVER = "https://schoolsocialhub.seen-marketing.net";
// Earlier versions saved this address; it still works, but links and the
// connection now use the school-facing one above.
const OLD_DEFAULT_SERVER = "https://schools-social.vercel.app";

protocol.registerSchemesAsPrivileged([{ scheme: "hub", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

const data = (name: string) => path.join(app.getPath("userData"), name);
const models = () => (app.isPackaged ? path.join(process.resourcesPath, "models") : path.join(__dirname, "..", "models"));
let settings: JsonStore<Settings>;
let queue: UploadQueue;
let db: Db;
let engine: Engine | null = null;
let webChecks: JsonStore<{ pending: Record<string, string> }>;
let supabase: SupabaseClient | null = null;
let sync: LibrarySync | null = null;
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let lastMessage = "";
let watchers: TreeWatcher[] = [];
let pushTimer: NodeJS.Timeout | null = null;
let changed = new Set<string>();
let timers: NodeJS.Timeout[] = [];
let aura: AuraDownload | null = null;
let features: Record<string, (...args: never[]) => unknown> = {};
// Imports running in the background (Import tab and sidebar progress).
let importJobs: () => unknown[] = () => [];
let stopImports = () => {};
let kickImports = () => {};

// The sign-in session is encrypted with the operating system's key store.
const sessionFile = () => data("session.bin");
function readSession(): Record<string, string> {
  try {
    const raw = readFileSync(sessionFile());
    return JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString("utf8"));
  } catch {
    return {};
  }
}
function writeSession(value: Record<string, string>) {
  const text = JSON.stringify(value);
  writeFileSync(sessionFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : Buffer.from(text));
}
const authStorage = {
  getItem: (key: string) => readSession()[key] ?? null,
  setItem: (key: string, value: string) => writeSession({ ...readSession(), [key]: value }),
  removeItem: (key: string) => {
    const s = readSession();
    delete s[key];
    writeSession(s);
  },
};

// The licence (0.13): the school's state and the key of the encrypted
// library. Always on in the installed app; a developer's copy (and the
// older robot tests) keeps a plain library unless HUB_LICENCE=on.
const licenceOn = () => app.isPackaged || process.env.HUB_LICENCE === "on";
let licences: LicenceStore | null = null;
let licence: Licence | null = null;
let libraryLocked = false;
let licenceError: string | null = null;
function licenceStore() {
  licences ??= new LicenceStore(data("licence.bin"), {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (t) => safeStorage.encryptString(t),
    decrypt: (b) => safeStorage.decryptString(b),
  });
  return licences;
}
function libState(): AppState {
  return licenceOn() ? appState(licence).state : "active";
}
const libraryKey = () => (licenceOn() ? keyOf(licence) : null);

// The library opens with the school's key. A plain library from before
// 0.13 is encrypted once (after a backup). With no key yet (not signed in,
// or a blocked school) nothing on disk is opened: an empty library in
// memory stands in, and the window shows the sign-in or renew notice.
function openLibrary() {
  const file = data("library.db");
  libraryLocked = false;
  if (!licenceOn()) {
    db = openDb(file);
    checkpointInBackground(db, file);
    return;
  }
  const key = libraryKey();
  if (key && libState() !== "blocked" && libState() !== "none") {
    try {
      if (isPlainLibrary(file) && encryptLibrary(file, key, data(path.join("backups", `${new Date().toISOString().slice(0, 10)}-before-encryption`))))
        log("library encrypted with the school's key");
      db = openDb(file, key);
      checkpointInBackground(db, file);
      return;
    } catch (e) {
      // Another school's library on this computer, or a damaged file: never
      // overwrite it, just don't open it.
      log(`library not opened: ${e instanceof LibraryLockedError ? "the key does not open it" : e}`);
    }
  }
  libraryLocked = true;
  db = openDb(":memory:");
}

let licenceChecking: Promise<void> | null = null;
// Asks the server for the licence (at start, every 6 hours, after signing
// in). Offline, the last answer counts until it runs out.
function checkLicence(): Promise<void> {
  licenceChecking ??= (async () => {
    const s = settings.get();
    const sb = client();
    if (!licenceOn() || !sb || !s.userId || !s.schoolId) return;
    let device = (s as unknown as { deviceId?: string }).deviceId;
    if (!device) {
      device = (await import("node:crypto")).randomUUID();
      settings.set({ deviceId: device } as never);
    }
    const { hostname } = await import("node:os");
    const reg = await sb.rpc("register_computer", { p_school: s.schoolId, p_device: device, p_name: hostname().slice(0, 80), p_platform: process.platform });
    if (reg.error) {
      licenceError = "offline";
      return;
    }
    const regErr = (reg.data as { error?: string } | null)?.error ?? null;
    const r = await sb.rpc("licence", { p_school: s.schoolId, p_device: device });
    if (r.error || !r.data) {
      licenceError = "offline";
      return;
    }
    const next = fromServer(s.schoolId, r.data as Record<string, unknown>);
    if ("error" in next) {
      // Not registered: the plan is full, or the school isn't active.
      licenceError = regErr ?? next.error;
      if (next.error === "not-registered" || next.error === "role") {
        licence = null;
        licenceStore().clear();
        await reopenLibrary();
      }
      return;
    }
    licenceError = null;
    const before = { state: libState(), key: licence?.key ?? null };
    licence = merge(licence, next);
    licenceStore().write(licence);
    if (licence.key !== before.key || (libraryLocked && libState() !== "blocked")) await reopenLibrary();
    else if (libState() !== before.state) await restart();
    push();
  })()
    .catch((e) => {
      licenceError = "offline";
      log(`licence: ${e instanceof Error ? e.message : e}`);
    })
    .finally(() => (licenceChecking = null));
  return licenceChecking;
}

async function reopenLibrary() {
  await sync?.stop();
  await engine?.stop();
  sync = null;
  engine = null;
  await closeDbFully(db);
  openLibrary();
  await restart();
  push("all");
}

function client() {
  const s = settings.get();
  if (!s.supabaseUrl || !s.supabaseAnonKey) return null;
  supabase ??= createClient(s.supabaseUrl, s.supabaseAnonKey, {
    auth: { storage: authStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });
  return supabase;
}

const one = <T = Record<string, unknown>>(sql: string, ...args: unknown[]) => db.prepare(sql).get(...(args as never[])) as T | undefined;
const all = <T = Record<string, unknown>>(sql: string, ...args: unknown[]) => db.prepare(sql).all(...(args as never[])) as T[];
const marks = (n: number) => Array(n).fill("?").join(",");

// A small log on this computer, for "Report a problem" and for finding
// out why a picture didn't show. Kept under 2 MB.
function log(m: string) {
  try {
    const file = data("app.log");
    const { appendFileSync, statSync, renameSync } = require("node:fs") as typeof import("node:fs");
    if (existsSync(file) && statSync(file).size > 2_000_000) renameSync(file, data("app.old.log"));
    appendFileSync(file, `${new Date().toISOString()} ${m}\n`);
  } catch {
    // never let logging stop the app
  }
}

// Automatic error reports: an error in the app is sent to the builder (the
// website's report_error), so it gets fixed without anyone describing it.
// Kept on this computer until the app is connected, at most 30, each kind once
// per run. Only the error text and where it happened: no photos, no names.
const reported = new Set<string>();
function reportError(source: "mac" | "mac-window", message: string, stack?: string | null, place?: string) {
  if (!message || reported.has(message) || reported.size >= 50) return;
  reported.add(message);
  log(`error (${source}): ${message}`);
  try {
    const file = data("errors.json");
    const list = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as unknown[]) : [];
    list.push({ source, message: message.slice(0, 1000), stack: (stack ?? "").slice(0, 4000), place: (place ?? "").slice(0, 300), version: app.getVersion() });
    writeFileSync(file, JSON.stringify(list.slice(-30)));
  } catch {
    // never let reporting stop the app
  }
  void sendErrors();
}
async function sendErrors() {
  const sb = client();
  const file = data("errors.json");
  if (!sb || !existsSync(file)) return;
  try {
    const list = JSON.parse(readFileSync(file, "utf8")) as { source: string; message: string; stack: string; place: string; version: string }[];
    writeFileSync(file, "[]");
    for (const e of list) await sb.rpc("report_error", { p_source: e.source, p_version: e.version, p_message: e.message, p_stack: e.stack, p_place: e.place });
  } catch {
    // tried again next time
  }
}
process.on("uncaughtException", (e) => reportError("mac", e?.message ?? String(e), e?.stack));
process.on("unhandledRejection", (r) => reportError("mac", r instanceof Error ? r.message : String(r), r instanceof Error ? r.stack : null));

// Safe updates: before a new version first opens the library, the library
// database and settings are copied aside. "Go back" in Settings restores
// them. The last five copies are kept.
function backupBeforeUpdate() {
  const version = app.getVersion();
  const mark = data("last-version.txt");
  const last = existsSync(mark) ? readFileSync(mark, "utf8").trim() : null;
  if (last === version || !existsSync(data("library.db"))) {
    writeFileSync(mark, version);
    return;
  }
  const dir = data(path.join("backups", `${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}-from-${last ?? "old"}`));
  const fs = require("node:fs") as typeof import("node:fs");
  fs.mkdirSync(dir, { recursive: true });
  // Encrypted like the library itself (0.13).
  backupLibrary(data("library.db"), libraryKey(), path.join(dir, "library.db"));
  for (const f of ["settings.json", "queue.json", "events.json", "web-checks.json"]) if (existsSync(data(f))) fs.copyFileSync(data(f), path.join(dir, f));
  writeFileSync(path.join(dir, "version.txt"), last ?? "");
  const all = fs.readdirSync(data("backups")).sort();
  for (const old of all.slice(0, Math.max(0, all.length - 5))) fs.rmSync(data(path.join("backups", old)), { recursive: true, force: true });
  writeFileSync(mark, version);
  log(`backed up library before ${version} (was ${last})`);
}

function updateBackups() {
  const fs = require("node:fs") as typeof import("node:fs");
  if (!existsSync(data("backups"))) return [];
  return fs
    .readdirSync(data("backups"))
    .sort()
    .reverse()
    .map((name) => ({ name, version: existsSync(data(path.join("backups", name, "version.txt"))) ? readFileSync(data(path.join("backups", name, "version.txt")), "utf8") : "" }));
}

// Puts a backup back. The app restarts on the restored library.
async function restoreBackup(name: string) {
  const fs = require("node:fs") as typeof import("node:fs");
  const dir = data(path.join("backups", path.basename(name)));
  if (!existsSync(path.join(dir, "library.db"))) throw new Error("no-backup");
  await engine?.stop();
  await sync?.stop();
  // The background write-back thread must let go of the file first.
  await closeDbFully(db);
  for (const f of ["library.db-wal", "library.db-shm"]) fs.rmSync(data(f), { force: true });
  fs.copyFileSync(path.join(dir, "library.db"), data("library.db"));
  for (const f of ["settings.json", "queue.json", "events.json", "web-checks.json"]) if (existsSync(path.join(dir, f))) fs.copyFileSync(path.join(dir, f), data(f));
  log(`restored backup ${name}`);
  app.relaunch();
  quitting = true;
  app.exit(0);
}

function disk(dir: string | null) {
  if (!dir || !existsSync(dir)) return null;
  try {
    const s = statfsSync(dir);
    return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
  } catch {
    return null;
  }
}

function licenceInfo() {
  const a = appState(licence);
  return {
    on: licenceOn(),
    state: licenceOn() ? (libraryLocked && a.state !== "none" && a.state !== "blocked" ? "blocked" : a.state) : "active",
    offline: a.offline,
    locked: libraryLocked,
    wrongLibrary: licenceOn() && libraryLocked && !!licence?.key && a.state !== "blocked" && a.state !== "none",
    error: licenceError,
    paidUntil: licence?.paidUntil ?? null,
    readOnlyLeft: licence?.readOnlyLeft ?? 0,
    daysLeft: licence?.daysLeft ?? 0,
    validUntil: licence?.validUntil ?? null,
    checkedAt: licence?.checkedAt ?? null,
    contact: licence?.contact ?? "",
    plan: licence?.plan ?? null,
  };
}

function state() {
  const s = settings.get();
  const counts = one<Record<string, number>>(
    `select
      (select count(*) from photos where missing = 0 and pair_of is null and dup_of is null) photos,
      (select count(*) from photos where missing = 0 and added_at > ?) newPhotos,
      (select count(*) from faces f join photos p on p.id = f.photo_id where f.status = 'suggested' and p.missing = 0) suggested,
      (select count(*) from faces f join photos p on p.id = f.photo_id where f.status = 'unknown' and coalesce(f.why, '') != 'far' and p.missing = 0) unknown,
      (select count(*) from faces where status in ('confirmed', 'manual')) tagged,
      (select count(*) from students) students,
      (select count(*) from students where portrait is not null) portraits,
      (select count(*) from photos where missing = 0 and dup_of is not null) duplicates,
      (select count(*) from photos where flag = 1 and missing = 0) picks`,
    Date.now() - 7 * 86400_000,
  )!;
  return {
    server: s.server,
    connected: !!s.supabaseUrl,
    signedIn: !!s.userId,
    email: s.email,
    schoolName: s.schoolName,
    role: s.role,
    library: s.library,
    libraryMissing: !!s.library && !existsSync(s.library),
    backup: s.backup,
    lastBackup: s.lastBackup,
    openAtLogin: s.openAtLogin,
    language: s.language,
    sendMode: s.sendMode,
    faces: s.faces,
    paused: s.paused,
    watched: s.watched,
    editor: s.editor,
    textSize: s.textSize,
    theme: s.theme,
    accent: s.accent,
    quietFrom: s.quietFrom,
    quietTo: s.quietTo,
    alerts: s.alerts,
    setupDone: s.setupDone,
    tourDone: s.tourDone,
    licence: licenceInfo(),
    cleanStrict: s.cleanStrict,
    rejectMonths: s.rejectMonths,
    selfFiling: s.selfFiling,
    autoName: s.autoName,
    faceVision: s.faceVision,
    motion: s.motion,
    contrast: s.contrast ?? "normal",
    fileAsk: s.fileAsk,
    rawFolders: s.rawFolders,
    finderTags: s.finderTags,
    lockOriginals: s.lockOriginals,
    archive: s.archive,
    archiveDisk: disk(s.archive),
    binAuto: s.binAuto,
    cleanReminder: s.cleanReminder,
    lastCleanReminder: s.lastCleanReminder,
    importPhotographer: s.importPhotographer,
    importCategory: s.importCategory,
    importJunk: s.importJunk,
    importSkipDup: s.importSkipDup,
    splitGap: s.splitGap,
    importAutoOpen: s.importAutoOpen,
    importEject: s.importEject,
    importErase: s.importErase,
    blurNoPost: s.blurNoPost,
    teamImportAlert: s.teamImportAlert,
    terms: s.terms,
    todayLayout: s.todayLayout,
    wizard: s.wizard,
    imports: importJobs(),
    binCount: one<{ n: number }>("select count(*) n from bin")?.n ?? 0,
    platform: process.platform,
    faceModel: aura?.status ?? null,
    webChecking: Object.keys(webChecks.get().pending).length,
    queue: queue.stats(),
    uploading: sync?.current.map((f) => path.basename(f)) ?? [],
    engine: engine?.status ?? null,
    counts,
    disk: disk(s.library),
    backupDisk: disk(s.backup),
    message: lastMessage,
    version: app.getVersion(),
    update,
    folders: all("select * from folders"),
  };
}

// The window gets one update at most every half second, saying what changed.
function push(what = "status") {
  changed.add(what);
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    // The window may be gone while the app is quitting.
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    const list = [...changed];
    changed = new Set();
    win.webContents.send("state", state(), list);
    const q = queue.stats();
    tray?.setToolTip(`School Social Hub · ${engine?.status.processing ?? 0} to read · ${q.pending} to send`);
  }, 500);
}

function remember(action: string, detail: string, undo: unknown, photos?: number[]) {
  db.prepare("insert into history (at, action, detail, undo, who, photos) values (?, ?, ?, ?, ?, ?)").run(
    Date.now(), action, detail, undo ? JSON.stringify(undo) : null, settings.get().email ?? null, photos?.length ? JSON.stringify(photos.slice(0, 2000)) : null,
  );
  db.prepare("delete from history where id < (select max(id) - 500 from history)").run();
}

async function restart() {
  await sync?.stop();
  await engine?.stop();
  watchers.forEach((w) => w.close());
  watchers = [];
  sync = null;
  engine = null;
  const s = settings.get();
  if (s.library && existsSync(s.library) && !libraryLocked) {
    engine = new Engine({
      db,
      library: s.library,
      cache: data("cache"),
      models: models(),
      // Read-only: small pictures are still made (to look at the library), faces aren't read or matched.
      faces: () => settings.get().faces && libState() === "active",
      paused: () => settings.get().paused,
      aura: () => (aura?.ready() ? aura.file : null),
      vision: process.platform === "darwin" ? (jpeg) => (settings.get().faceVision ? visionFaces(jpeg) : Promise.resolve(null)) : undefined,
      autoName: () => settings.get().autoName && libState() === "active",
      onChange: push,
      onPhotoReady: photoReady,
      onNamed: (ids) => syncOptedOut(ids),
      log: (m) => {
        lastMessage = m;
        log(m);
      },
    });
    engine.start().catch((e) => (lastMessage = String(e)));
    for (const w of s.watched) startWatched(w);
  }
  const sb = client();
  if (sb && s.userId && s.schoolId && s.library && existsSync(s.library) && libState() === "active") {
    sync = new LibrarySync({
      supabase: sb,
      queue,
      eventsFile: data("events.json"),
      schoolId: s.schoolId,
      userId: s.userId,
      library: s.library,
      backup: null,
      watch: false,
      paused: () => settings.get().paused,
      onChange: () => push("queue"),
      // The file of a photo already on the website changed (B-89): its web
      // copy is replaced. If it showed someone who can't appear, it stays
      // blocked until its faces are looked at again.
      replaces: (file) => {
        const p = one<{ id: number; remote_id: string | null; opted: number }>(`select p.id, p.remote_id, ${noPostPhoto("p")} opted from photos p where p.path = ?`, file);
        if (!p?.remote_id) return null;
        db.prepare("update photos set web_blur = null where id = ?").run(p.id);
        return { remoteId: p.remote_id, block: !!p.opted };
      },
      onUploaded: (file, hash, id) => {
        if (!id) return;
        db.prepare("update photos set remote_id = ? where path = ? or hash = ?").run(id, file, hash);
        const p = one<{ id: number }>("select id from photos where path = ?", file);
        if (p) syncOptedOut([p.id]);
      },
      log: (m) => {
        lastMessage = m;
      },
    });
    sync.start();
  }
  push("all");
}

// A photo has been read: back it up, and send it when the school sends everything.
async function photoReady(id: number) {
  const s = settings.get();
  const p = one<{ path: string; hash: string; dup_of: number | null; pair_of: number | null; is_raw: number; remote_id: string | null; flag: number }>(
    "select path, hash, dup_of, pair_of, is_raw, remote_id, flag from photos where id = ?",
    id,
  );
  if (!p) return;
  if (s.selfFiling && s.library && !placeFromPath(s.library, p.path).year) fileSoon(id);
  const fromWeb = webChecks.get().pending[p.path];
  if (fromWeb) queue.markSent(p.hash, fromWeb);
  const known = queue.photoId(p.hash);
  if (known && !p.remote_id) db.prepare("update photos set remote_id = ? where id = ?").run(known, id);
  if (s.backup && s.library && existsSync(s.backup)) {
    const target = path.join(s.backup, path.relative(s.library, p.path));
    await mkdir(path.dirname(target), { recursive: true }).catch(() => {});
    await copyFile(p.path, target, constants.COPYFILE_EXCL)
      .then(() => settings.set({ lastBackup: Date.now() }))
      .catch(() => {});
  }
  // (a photo already on the website whose file changed goes again, to replace its copy: B-89)
  if (!p.dup_of && !p.pair_of && !known && (s.sendMode === "all" || p.flag === 1 || p.remote_id) && !isArchived(p.path)) await sync?.enqueue(p.path);
}

// ---------- Backup copy ----------
// Every original also lives on the backup drive, at the same place inside
// it. The Storage page shows how many have their copy; the rest is copied
// when the drive is there, and missing photos can be put back from it.

function libraryPhotos() {
  const s = settings.get();
  if (!s.library) return [];
  return all<{ id: number; path: string; size: number }>("select id, path, size from photos where missing = 0 and path not like ':%'").filter((r) => !isOutside(s.library!, r.path));
}
const backupOf = (file: string) => path.join(settings.get().backup!, path.relative(settings.get().library!, file));
const hasBackup = (r: { path: string; size: number }) => statNow(backupOf(r.path), { throwIfNoEntry: false })?.size === r.size;

function backupHealth() {
  const s = settings.get();
  if (!s.backup || !s.library) return null;
  const connected = existsSync(s.backup);
  const photos = libraryPhotos();
  const without = connected ? photos.filter((r) => !hasBackup(r)) : [];
  const missing = missingOriginals().filter((r) => !isOutside(s.library!, r.path));
  return {
    connected,
    total: photos.length,
    copied: connected ? photos.length - without.length : null,
    toCopy: without.reduce((n, r) => n + r.size, 0),
    canPutBack: connected ? missing.filter((r) => existsSync(backupOf(r.path))).length : 0,
    last: s.lastBackup,
    running: backingUp,
  };
}

let backingUp = false;
async function backupNow() {
  const s = settings.get();
  if (backingUp || !s.backup || !s.library || !existsSync(s.backup) || !existsSync(s.library)) return { copied: 0, problem: null as string | null };
  backingUp = true;
  let copied = 0;
  let problem: string | null = null;
  try {
    for (const r of libraryPhotos()) {
      if (!existsSync(s.backup) || !existsSync(r.path) || hasBackup(r)) continue;
      try {
        await mkdir(path.dirname(backupOf(r.path)), { recursive: true });
        await rm(backupOf(r.path), { force: true });
        await copyVerified(r.path, backupOf(r.path));
        copied++;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ENOSPC" || code === "EROFS" || code === "EACCES" || code === "EPERM" || !existsSync(s.backup)) {
          problem = code === "ENOSPC" ? "backup-full" : existsSync(s.backup) ? "backup-read-only" : "backup-missing";
          break;
        }
        log(`backup ${r.path}: ${e}`);
      }
    }
    if (copied) settings.set({ lastBackup: Date.now() });
  } finally {
    backingUp = false;
    push();
  }
  return { copied, problem };
}

// Photos whose original went missing in the library (deleted, drive
// replaced) are copied back from the backup to where they were.
async function putBackFromBackup() {
  const s = settings.get();
  if (!s.backup || !s.library || !existsSync(s.backup) || !existsSync(s.library)) return 0;
  let n = 0;
  for (const r of missingOriginals()) {
    if (isOutside(s.library, r.path) || existsSync(r.path) || !existsSync(backupOf(r.path))) continue;
    await mkdir(path.dirname(r.path), { recursive: true });
    await copyVerified(backupOf(r.path), r.path);
    n++;
  }
  if (n) await engine?.scan();
  push("photos");
  return n;
}

function isArchived(file: string) {
  return all<{ path: string }>("select path from folders where archive = 1").some((f) => isInside(f.path, file));
}

// Photos dropped into a watched folder (a cloud drive, Lightroom exports)
// are copied into the library under "From <folder>".
function startWatched(w: Watched) {
  if (!existsSync(w.path)) return;
  const watcher = watchTree(w.path, { depth: 6, settle: 3000 });
  watcher.on("add", async (file) => {
    const s = settings.get();
    if (!s.library || !isLibraryFile(file)) return;
    const r = await importPhotos({ db, library: s.library, files: [file], title: `From ${w.label}`, date: null, className: null, byDay: true, skipDuplicates: true, onProgress: () => {} });
    if (r.copied) {
      lastMessage = `watched:${w.label}`;
      push("photos");
    }
  });
  watchers.push(watcher);
}

async function connect(server: string) {
  const base = server.trim().replace(/\/+$/, "");
  const url = /^https?:\/\//.test(base) ? base : `https://${base}`;
  const body = await fetch(`${url}/api/desktop-config`, { signal: AbortSignal.timeout(15_000) })
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null);
  if (body?.app !== "school-social-hub") throw new Error("not-hub");
  supabase = null;
  settings.set({ server: url, supabaseUrl: body.supabaseUrl, supabaseAnonKey: body.supabaseAnonKey });
}

async function signIn(email: string, password: string) {
  const sb = client();
  if (!sb) throw new Error("not-connected");
  const { data: auth, error } = await sb.auth.signInWithPassword({ email, password });
  if (error || !auth.user) throw new Error("bad-login");
  const { data: m } = await sb
    .from("memberships")
    .select("school_id, role, school:schools(name)")
    .eq("user_id", auth.user.id)
    .order("created_at")
    .limit(1)
    .maybeSingle();
  if (!m) {
    await sb.auth.signOut();
    throw new Error("no-school");
  }
  settings.set({
    email,
    userId: auth.user.id,
    schoolId: m.school_id,
    schoolName: (m.school as unknown as { name: string } | null)?.name ?? "",
    role: m.role,
  });
  // Another school's licence never carries over.
  if (licence && licence.schoolId !== m.school_id) {
    licence = null;
    licenceStore().clear();
  }
  await restart();
  await checkLicence();
}

async function chooseFolder(title: string) {
  const r = await dialog.showOpenDialog(win!, { title, properties: ["openDirectory", "createDirectory"] });
  return r.canceled ? null : r.filePaths[0];
}

// AuraFace arrives in the background; then every face is described again
// with it (names carry over) and matching restarts.
function startAura() {
  aura ??= new AuraDownload(data("models"), () => push("status"));
  if (aura.ready()) return;
  aura
    .start(async (file) => {
      const ort = require("onnxruntime-node") as typeof import("onnxruntime-node");
      const session = await ort.InferenceSession.create(file);
      const out = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", new Float32Array(3 * 112 * 112), [1, 3, 112, 112]) });
      const n = (out[session.outputNames[0]].data as Float32Array).length;
      if (n !== 512) throw new Error(`unexpected model (${n})`);
    })
    .then(async () => {
      if (!aura?.ready() || !engine) return;
      log("AuraFace ready: describing faces again");
      await engine.reembedPortraits();
      engine.rescanAll();
      push("faces");
    })
    .catch((e) => log(`AuraFace: ${e}`));
}

// Photos whose original went missing (a folder moved or renamed outside
// the app): look in a folder for the same photos and link them back.
async function findMissing(dir: string) {
  const { fileHash } = await import("./core/photo");
  const lost = all<{ id: number; name: string; hash: string | null; size: number }>("select id, name, hash, size from photos where missing = 1 and path not like ':%' and hash is not null");
  if (!lost.length) return { found: 0, looked: 0 };
  const byName = new Map<string, typeof lost>();
  for (const l of lost) byName.set(l.name.toLowerCase(), [...(byName.get(l.name.toLowerCase()) ?? []), l]);
  const files = await listFiles(dir);
  let found = 0;
  const lib = settings.get().library;
  for (const f of files) {
    const cands = byName.get(path.basename(f).toLowerCase());
    if (!cands) continue;
    const h = await fileHash(f).catch(() => null);
    const hit = cands.find((c) => c.hash === h);
    if (!hit) continue;
    // Inside the library: link in place. Outside: copy it back into the library.
    let target = f;
    if (lib && !isInside(path.resolve(lib), path.resolve(f))) {
      const old = one<{ path: string }>("select path from photos where id = ?", hit.id)!;
      await mkdir(path.dirname(old.path), { recursive: true });
      target = old.path;
      await copyFile(f, target, constants.COPYFILE_EXCL).catch(() => {});
    }
    db.prepare("update photos set path = ?, missing = 0 where id = ?").run(target, hit.id);
    found++;
  }
  push("photos");
  return { found, looked: files.length };
}

// Originals gone from the disk (folders deleted or moved in Finder), not
// already in the Bin and not in a skipped folder. The Library shows a
// notice for them until they're found, forgotten or said to be on a drive.
function missingOriginals() {
  return all<{ id: number; path: string }>(
    `select p.id, p.path from photos p where p.missing = 1 and p.path not like ':%'
       and not exists (select 1 from bin b where b.photo_id = p.id)
       and not exists (select 1 from folders fo where fo.skip = 1 and p.path like fo.path || '%')`,
  );
}

function missingSummary() {
  // The library drive isn't plugged in: nothing is missing, it's all away.
  const lib = settings.get().library;
  const rows = lib && !existsSync(lib) ? [] : missingOriginals();
  // Some came back (drive plugged in, or found): ask again if more go.
  if (rows.length < settings.get().missingAck) settings.set({ missingAck: rows.length });
  const byFolder = new Map<string, number>();
  for (const r of rows) byFolder.set(path.dirname(r.path), (byFolder.get(path.dirname(r.path)) ?? 0) + 1);
  const folders = [...byFolder].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([dir, n]) => ({ name: path.basename(dir), dir, n }));
  return { n: rows.length, ack: settings.get().missingAck, folders, more: Math.max(0, byFolder.size - 5) };
}

// Archives the whole library (photos list, names, faces, settings) and
// starts the app again with an empty one. Originals on disk are untouched.
// ---------- Update check ----------
// The app isn't signed by Apple yet, so it can't replace itself. It asks the
// website which version is newest and, when there is a newer one, shows
// "Version x is ready" with a safety copy of the library and the steps.
let update: { version: string; url: string | null; notes: string; ready?: boolean } | null = null;

function newer(a: string, b: string) {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
}

async function checkUpdate() {
  // Updating itself: the notice comes once the new version is downloaded.
  if (selfUpdating) return update;
  const server = settings.get().server || DEFAULT_SERVER;
  const body = await fetch(`${server}/api/desktop-config`, { signal: AbortSignal.timeout(15_000) })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  const l = body?.latest;
  // No link = the new version is in the school's Versions folder; the steps say so.
  const url = typeof l?.url === "string" && l.url.startsWith("https://") ? l.url : null;
  const next = l && typeof l.version === "string" && newer(l.version, app.getVersion()) ? { version: l.version, url, notes: String(l.notes ?? "") } : null;
  if (JSON.stringify(next) !== JSON.stringify(update)) {
    update = next;
    push();
  }
  return update;
}

// The app updates itself where the system allows it: on Windows always, on a
// Mac once it is signed with Apple's Developer ID (core/self-update.ts).
// The new version downloads in the background and goes in when the app is
// next closed (or at once with "Restart now"). A safety copy of the library
// list, names and faces is made first. Elsewhere the "new version ready"
// steps (Versions folder) stay.
// HUB_UPDATE_FEED points it at a test server (the update robot test).
let selfUpdating = false;
function startAutoUpdate() {
  selfUpdating = canSelfUpdate(process.platform, app.isPackaged, () => macSigner(path.resolve(process.execPath, "../../..")));
  if (!selfUpdating) return;
  const feed = process.env.HUB_UPDATE_FEED;
  if (feed) autoUpdater.setFeedURL({ provider: "generic", url: feed });
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("update-downloaded", (info) => {
    try {
      safetyCopy(info.version);
    } catch (e) {
      log(`safety copy failed: ${String(e)}`);
    }
    log(`update ${info.version} downloaded; goes in when the app closes`);
    update = { version: info.version, url: null, notes: typeof info.releaseNotes === "string" ? info.releaseNotes.replace(/<[^>]+>/g, "").slice(0, 500) : "", ready: true };
    push();
    if (process.env.HUB_UPDATE_TEST) autoUpdater.quitAndInstall(true, false);
  });
  autoUpdater.on("error", (e) => log(`update: ${String(e).slice(0, 300)}`));
  const check = () => autoUpdater.checkForUpdates().catch(() => null);
  void check();
  timers.push(setInterval(check, 6 * 3600_000));
}

// A copy of the library list, names, faces and settings before updating.
function safetyCopy(version = update?.version) {
  const fs = require("node:fs") as typeof import("node:fs");
  const dir = data(path.join("backups", `before-${version ?? "update"}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}`));
  fs.mkdirSync(dir, { recursive: true });
  db.exec(`vacuum into '${path.join(dir, "library.db").replace(/'/g, "''")}'`);
  sealCopy(path.join(dir, "library.db"), keyOfDb(db));
  for (const f of ["settings.json", "queue.json", "events.json", "web-checks.json"]) if (existsSync(data(f))) fs.copyFileSync(data(f), path.join(dir, f));
  log(`safety copy before update: ${dir}`);
  return dir;
}

async function startNewLibrary() {
  const fs = require("node:fs") as typeof import("node:fs");
  const dir = data(path.join("archived-libraries", new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")));
  fs.mkdirSync(dir, { recursive: true });
  db.exec(`vacuum into '${path.join(dir, "library.db").replace(/'/g, "''")}'`);
  sealCopy(path.join(dir, "library.db"), keyOfDb(db));
  for (const f of ["settings.json", "queue.json", "events.json", "web-checks.json"]) if (existsSync(data(f))) fs.copyFileSync(data(f), path.join(dir, f));
  settings.set({ library: null, watched: [], missingAck: 0, setupDone: false });
  writeFileSync(data("start-new-library"), dir);
  log(`library archived to ${dir}; starting a new one`);
  quitting = true;
  // Robot tests start the app again themselves.
  if (!process.env.HUB_TEST) app.relaunch();
  app.exit(0);
  return dir;
}

// ---------- Library queries ----------

function photo(id: number) {
  const p = one(`select p.*, ${PHOTO_COLUMNS.replace(/p\.id, /, "")} from photos p where p.id = ?`, id);
  if (!p) return null;
  const faces = all(
    `select f.id, f.x, f.y, f.w, f.h, f.status, f.why, f.student_id, f.suggest_id, f.suggest_score,
       s.name_en, s.name_ar, s.class_name, s.can_post, g.name_en as suggest_en, g.name_ar as suggest_ar, g.class_name as suggest_class
     from faces f left join students s on s.id = f.student_id left join students g on g.id = f.suggest_id
     where f.photo_id = ? and f.status != 'rejected' order by f.x`,
    id,
  ).map((f) => ({ ...f, likely: f.status === "suggested" ? likelihood(f.suggest_score as number) : null }));
  const edits = all("select id, name, path from photos where edited_of = ? and missing = 0", id);
  const original = p.edited_of ? one("select id, name from photos where id = ?", p.edited_of) : null;
  const raw = all("select id, name, path from photos where pair_of = ?", id);
  return { ...p, faces, edits, original, raw };
}

// ---------- Students and faces ----------

function classes() {
  return all<{ stage: string | null; grade: string | null; class_name: string | null; n: number }>(
    `select stage, grade, class_name, count(*) n from students group by stage, grade, class_name
     order by case stage when 'KG' then 0 when 'Primary' then 1 when 'Prep' then 2 when 'Secondary' then 3 else 4 end,
       case when grade like 'KG%' then 0 else 1 end, cast(replace(replace(grade, 'Grade ', ''), 'KG', '') as integer), class_name`,
  );
}

function students(f: { className?: string; search?: string; year?: string; term?: string; event?: string }) {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.className) {
    where.push("s.class_name = ?");
    args.push(f.className);
  }
  // Search by spelling too: "Mohamed" finds Muhammad (names.ts).
  const spelled = f.search ? all<{ id: string; name_en: string | null; name_ar: string | null }>("select id, name_en, name_ar from students").filter((s) => nameMatches(f.search!, s.name_en, s.name_ar)).map((s) => s.id).slice(0, 400) : [];
  if (f.search) {
    where.push(`(s.name_en like ? or s.name_ar like ? or s.id like ? or s.class_name like ?${spelled.length ? ` or s.id in (${marks(spelled.length)})` : ""})`);
    args.push(...Array(4).fill(`%${f.search}%`), ...spelled);
  }
  const period: string[] = [];
  const pargs: unknown[] = [];
  if (f.year) {
    period.push("p.year = ?");
    pargs.push(f.year);
  }
  if (f.term) {
    period.push("p.term = ?");
    pargs.push(f.term);
  }
  if (f.event) {
    period.push("p.event_key = ?");
    pargs.push(f.event);
  }
  const inPeriod = period.length ? "and " + period.join(" and ") : "";
  return all(
    `select s.*, (select count(distinct f.photo_id) from faces f join photos p on p.id = f.photo_id
        where f.student_id = s.id and f.status in ('confirmed', 'manual') and p.missing = 0 ${inPeriod}) as photos,
      (select max(coalesce(p.taken_at, p.event_date)) from faces f join photos p on p.id = f.photo_id
        where f.student_id = s.id and f.status in ('confirmed', 'manual') and p.missing = 0) as last_seen,
      (select count(*) from faces f where f.suggest_id = s.id and f.status = 'suggested') as suggested
     from students s ${where.length ? "where " + where.join(" and ") : ""} order by s.class_name, coalesce(s.name_en, s.name_ar) limit 3000`,
    ...pargs,
    ...args,
  );
}

// Undo puts every part of a face back, including who named it: a name the
// app gave by itself must not come back as a name a person gave, or it
// would be learned from as if someone had checked it (B-79).
function faceRowsFor(ids: number[]) {
  return all<{ id: number; student_id: string | null; status: string; suggest_id: string | null; suggest_score: number | null; rejected: string; photo_id: number; auto?: number; named_by?: string | null; why?: string | null }>(
    `select id, student_id, status, suggest_id, suggest_score, rejected, photo_id, auto, named_by, why from faces where id in (${marks(ids.length)})`,
    ...ids,
  );
}

function restoreFaces(rows: ReturnType<typeof faceRowsFor>, inserted: number[] = []) {
  tx(db, () => {
    const up = db.prepare("update faces set student_id = ?, status = ?, suggest_id = ?, suggest_score = ?, rejected = ? where id = ?");
    // (steps saved by 0.10 and before have no auto / named_by / why)
    const who = db.prepare("update faces set auto = ?, named_by = ?, why = ? where id = ?");
    for (const r of rows) {
      up.run(r.student_id, r.status, r.suggest_id, r.suggest_score, r.rejected, r.id);
      if (r.auto !== undefined) who.run(r.auto, r.named_by ?? null, r.why ?? null, r.id);
    }
    if (inserted.length) db.prepare(`delete from faces where id in (${marks(inserted.length)})`).run(...inserted);
  });
  syncOptedOut([...new Set(rows.map((r) => r.photo_id))]);
}

// Who can't appear right now, to see what a change (a class list, an undo)
// changed: their photos are checked again and the website's list follows.
function consentNow() {
  return new Map(all<{ id: string; can_post: number }>("select id, can_post from students").map((r) => [r.id, r.can_post]));
}
function consentChanged(before: Map<string, number>, pushWeb = true) {
  const now = consentNow();
  const changed = [...new Set([...before.keys(), ...now.keys()])].filter((id) => (before.get(id) ?? 1) !== (now.get(id) ?? 1));
  if (!changed.length) return;
  syncOptedOut(photosOfPeople(db, changed));
  const sb = client();
  const s = settings.get();
  if (pushWeb && sb && s.schoolId)
    for (const id of changed.filter((id) => now.has(id)))
      sb.from("students").update({ consent_social: now.get(id) ? "yes" : "no" }).eq("school_id", s.schoolId).eq("student_code", id).then(() => {});
}

// The website blocks a post with a photo of a student who can't appear.
// Web copies with a blur change asked for and not yet done: photo id -> boxes (B-141).
const blurAsked = new Map<number, string>();
function syncOptedOut(photoIds: number[]) {
  const sb = client();
  if (!sb || !settings.get().userId || !photoIds.length) return;
  // Exact copies of these photos (website uploads already in the library)
  // follow their main photo's faces (B-111).
  photoIds = withCopies(db, photoIds);
  const rows = all<{ id: number; faces_of: number; path: string; remote_id: string; opted: number; web_blur: string | null; missing: number }>(
    `select p.id, coalesce(p.dup_of, p.id) faces_of, p.path, p.remote_id, p.web_blur, p.missing, ${noPostWebPhoto("p")} opted
     from photos p where p.id in (${marks(photoIds.length)}) and p.remote_id is not null`,
    ...photoIds,
  );
  if (!rows.length) return;
  // With "blur faces of people who can't appear" on, the web copy gets those
  // faces blurred and the photo can be used; otherwise it is blocked.
  const blur = settings.get().blurNoPost !== false;
  const blurred = (r: { id: number; web_blur: string | null }) => !!r.web_blur || blurAsked.has(r.id);
  const flags = rows.filter((r) => !blur || r.missing || !(r.opted || blurred(r)));
  if (flags.length) setOptedOut(sb, flags.map((r) => ({ remoteId: r.remote_id, optedOut: !!r.opted }))).catch((e) => (lastMessage = String(e)));
  for (const r of rows.filter((r) => blur && !r.missing && (r.opted || blurred(r)))) {
    const boxes = r.opted
      ? all<{ x: number; y: number; w: number; h: number }>(
          `select f.x, f.y, f.w, f.h from faces f where f.photo_id = ? and f.w > 0 and ${noPostFace("f")}`,
          r.faces_of,
        ).map((b) => [b.x, b.y, b.w, b.h] as [number, number, number, number])
      : [];
    const key = JSON.stringify(boxes.map((b) => b.map((v) => +v.toFixed(3))));
    // Compared with the last change asked for, not only the last one done:
    // "can appear" switched off again while the plain copy was still being
    // sent used to be skipped, so the web copy stayed unblurred (B-141).
    if ((blurAsked.get(r.id) ?? r.web_blur ?? "[]") === key) continue;
    blurAsked.set(r.id, key);
    const done = () => {
      if (blurAsked.get(r.id) === key) blurAsked.delete(r.id);
    };
    // A send that fails once (the network, a busy server) is tried again
    // while it is still the last choice; before, one failure left the photo
    // blocked on the website until the next change (B-144).
    const attempt = (n: number): Promise<void> =>
      exclusive(() => reblurWebCopy(sb, r.remote_id, r.path, boxes))
        .then(() => {
          db.prepare("update photos set web_blur = ? where id = ?").run(boxes.length ? key : null, r.id);
        })
        .catch(async (e) => {
          log(`blur ${r.id} (try ${n + 1}): ${e}`);
          if (n < 2 && blurAsked.get(r.id) === key) {
            await new Promise((ok) => setTimeout(ok, 2000 * (n + 1)));
            if (blurAsked.get(r.id) === key) return attempt(n + 1);
            return;
          }
          throw e;
        });
    attempt(0)
      .then(done)
      .catch(() => {
        done();
        setOptedOut(sb, [{ remoteId: r.remote_id, optedOut: !!r.opted }]).catch(() => {});
      });
  }
}

function confirmFaces(faceIds: number[], studentId: string) {
  // A person appears once per photo: one face per photo is kept, the best.
  const rows = faceRowsFor(faceIds);
  const perPhoto = new Map<number, number>();
  for (const r of rows.sort((a, b) => (b.suggest_score ?? 0) - (a.suggest_score ?? 0))) if (!perPhoto.has(r.photo_id)) perPhoto.set(r.photo_id, r.id);
  faceIds = [...perPhoto.values()];
  const photoIds = [...perPhoto.keys()];
  const others = photoIds.length
    ? all<{ id: number }>(`select id from faces where photo_id in (${marks(photoIds.length)}) and id not in (${marks(faceIds.length)}) and (student_id = ? or suggest_id = ?) and status in ('confirmed', 'suggested') and w > 0`, ...photoIds, ...faceIds, studentId, studentId).map((r) => r.id)
    : [];
  const before = faceRowsFor([...faceIds, ...others]);
  const who = settings.get().email ?? "me";
  db.prepare(`update faces set student_id = ?, status = 'confirmed', suggest_id = null, suggest_score = null, auto = 0, named_by = ? where id in (${marks(faceIds.length)})`).run(studentId, who, ...faceIds);
  // Anyone else in those photos named or suggested as this person (even
  // named by hand earlier) isn't them: one face per person per photo (B-83).
  if (others.length)
    db.prepare(
      `update faces set status = 'unknown', student_id = null, suggest_id = null, suggest_score = null, auto = 0, named_by = null,
         rejected = case when rejected = '' then ? when instr(',' || rejected || ',', ',' || ? || ',') > 0 then rejected else rejected || ',' || ? end
       where id in (${marks(others.length)})`,
    ).run(studentId, studentId, studentId, ...others);
  remember("tag", `${faceIds.length}:${studentId}`, { kind: "faces", rows: before });
  syncOptedOut([...new Set(before.map((r) => r.photo_id))]);
  engine?.rematchSoon();
  push("faces");
}

function rejectFaces(faceIds: number[]) {
  const before = faceRowsFor(faceIds);
  tx(db, () => {
    for (const r of before) {
      const rejected = [...new Set([...(r.rejected ? r.rejected.split(",") : []), r.suggest_id, r.student_id].filter(Boolean))].join(",");
      db.prepare("update faces set status = 'unknown', student_id = null, suggest_id = null, suggest_score = null, rejected = ? where id = ?").run(rejected, r.id);
    }
  });
  remember("untag", `${faceIds.length}`, { kind: "faces", rows: before });
  syncOptedOut([...new Set(before.map((r) => r.photo_id))]);
  push("faces");
}

// "Not a face" (a poster, a statue): hide it for good.
function hideFaces(faceIds: number[]) {
  const before = faceRowsFor(faceIds);
  db.prepare(`update faces set status = 'rejected', student_id = null where id in (${marks(faceIds.length)})`).run(...faceIds);
  remember("hide", `${faceIds.length}`, { kind: "faces", rows: before });
  push("faces");
}

// Tag a student in photos where no face was found (from behind, in costume).
function tagPhotos(photoIds: number[], studentId: string) {
  const inserted: number[] = [];
  tx(db, () => {
    for (const id of photoIds) {
      if (one("select 1 from faces where photo_id = ? and student_id = ? and status in ('confirmed', 'manual')", id, studentId)) continue;
      inserted.push(Number(db.prepare("insert into faces (photo_id, x, y, w, h, student_id, status) values (?, 0, 0, 0, 0, ?, 'manual')").run(id, studentId).lastInsertRowid));
    }
  });
  remember("tag", `${photoIds.length}:${studentId}`, { kind: "faces", rows: [], inserted });
  syncOptedOut(photoIds);
  push("faces");
}

function setPhotos(ids: number[], field: "rating" | "flag" | "label", value: number | string | null) {
  const before = all<{ id: number; rating: number; flag: number; label: string | null }>(`select id, rating, flag, label from photos where id in (${marks(ids.length)})`, ...ids);
  db.prepare(`update photos set ${field} = ? where id in (${marks(ids.length)})`).run(value as never, ...ids);
  remember(field, `${ids.length}:${value}`, { kind: "photos", rows: before });
  if (field === "flag" && value === 1 && settings.get().sendMode === "picked") {
    for (const p of all<{ path: string; remote_id: string | null }>(`select path, remote_id from photos where id in (${marks(ids.length)})`, ...ids)) {
      if (!p.remote_id && !isArchived(p.path)) sync?.enqueue(p.path);
    }
  }
  // A pick cleared (or rejected) before it was sent: it no longer goes.
  if (field === "flag" && value !== 1 && settings.get().sendMode === "picked") {
    const files = all<{ path: string }>(`select path from photos where id in (${marks(ids.length)}) and remote_id is null and posts = 0`, ...ids).map((p) => p.path);
    if (files.length && queue.cancel(files)) push("queue");
  }
  push("photos");
}

async function undo() {
  const h = one<{ id: number; action: string; undo: string | null }>("select id, action, undo from history where undo is not null order by id desc limit 1");
  if (!h) return null;
  const u = JSON.parse(h.undo!);
  const consent = consentNow();
  if (u.kind === "photos") {
    const up = db.prepare("update photos set rating = ?, flag = ?, label = ? where id = ?");
    tx(db, () => u.rows.forEach((r: { id: number; rating: number; flag: number; label: string | null }) => up.run(r.rating, r.flag, r.label, r.id)));
  } else if (u.kind === "faces") restoreFaces(u.rows, u.inserted);
  else if (u.kind === "move") await engine?.moveBack(u.items);
  else if (u.kind === "canPost") db.prepare("update students set can_post = ? where id = ?").run(u.value, u.id);
  else if (u.kind === "bin") await (features.restoreBin as (ids: number[]) => Promise<number>)(u.ids);
  else if (u.kind === "student") db.prepare(`update students set ${u.field} = ? where id = ?`).run(u.value, u.id);
  else if (u.kind === "import") await (features.undoImport as (id: number) => Promise<unknown>)(u.id);
  else if (u.kind === "sql") for (const [sql, args] of u.steps as [string, unknown[]][]) db.prepare(sql).run(...(args as never[]));
  db.prepare("update history set undo = null where id = ?").run(h.id);
  // An undo that changes who can't appear (a "can appear" switch, a class
  // list) reaches the website like the change itself did (B-110).
  consentChanged(consent);
  push("all");
  return h.action;
}

// ---------- Class list import ----------

let pendingList: { file: string; students: StudentRow[] } | null = null;

async function previewStudents(file?: string) {
  if (!file) {
    const r = await dialog.showOpenDialog(win!, { title: "Class list", properties: ["openFile"], filters: [{ name: "Excel or CSV", extensions: ["xlsx", "csv"] }] });
    if (r.canceled) return null;
    file = r.filePaths[0];
  }
  const parsed = parseRows(await readSheet(file));
  pendingList = { file, students: parsed.students };
  const existing = new Set(all<{ id: string }>("select id from students").map((s) => s.id));
  const byClass = new Map<string, number>();
  for (const s of parsed.students) byClass.set(s.class_name ?? "—", (byClass.get(s.class_name ?? "—") ?? 0) + 1);
  return {
    file: path.basename(file),
    format: parsed.format,
    count: parsed.students.length,
    skipped: parsed.skipped,
    isNew: parsed.students.filter((s) => !existing.has(s.id)).length,
    classes: [...byClass.entries()].map(([name, n]) => ({ name, n })),
    sample: parsed.students.slice(0, 8),
    columns: parsed.columns,
    portraits: parsed.students.filter((s) => s.portrait).length,
    changes: compareList(all<Known>("select id, name_en, name_ar, class_name, kind, left_on from students"), parsed.students),
  };
}

// The school sees what changes first (new, moved class, renamed, no longer
// on the list, back again) and chooses whether those no longer on the list
// are marked as left. Undo puts every student back as they were.
async function commitStudents(portraitFolder: string | null, opts: { markLeft?: boolean; skip?: string[] } = {}) {
  if (!pendingList) throw new Error("no-list");
  const skip = new Set(opts.skip ?? []);
  const list = pendingList.students.filter((s) => !skip.has(s.id));
  const changes = compareList(all<Known>("select id, name_en, name_ar, class_name, kind, left_on from students"), list);
  const cols = "id, name_en, name_ar, gender, stage, grade, class_name, can_post, birthday, joined, left_on, left_why, kind";
  const before = all<Record<string, unknown>>(`select ${cols} from students where id in (select value from json_each(?))`, JSON.stringify([...list.map((s) => s.id), ...changes.left.map((l) => l.id)]));
  const added = changes.added.map((s) => s.id);
  const today = new Date().toISOString().slice(0, 10);
  // Students added after the first list joined today (unless the file says when).
  const later = (one<{ n: number }>("select count(*) n from students where kind = 'student'")?.n ?? 0) > 0;
  const up = db.prepare(
    `insert into students (id, name_en, name_ar, gender, stage, grade, class_name, can_post, birthday, joined, added_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     on conflict (id) do update set name_en = coalesce(excluded.name_en, name_en), name_ar = coalesce(excluded.name_ar, name_ar), gender = coalesce(excluded.gender, gender), stage = excluded.stage,
       grade = excluded.grade, class_name = excluded.class_name, can_post = excluded.can_post, birthday = coalesce(excluded.birthday, birthday), joined = coalesce(joined, excluded.joined),
       left_on = null, left_why = null`,
  );
  const consent = consentNow();
  tx(db, () => {
    list.forEach((s) => up.run(s.id, s.name_en, s.name_ar, s.gender, s.stage, s.grade, s.class_name, s.can_post ? 1 : 0, s.birthday ?? null, s.joined ?? (later && added.includes(s.id) ? today : null), Date.now()));
    if (opts.markLeft) for (const l of changes.left) db.prepare("update students set left_on = ?, left_why = 'left' where id = ? and left_on is null").run(today, l.id);
  });
  remember("students", `list:${list.length}`, {
    kind: "sql",
    steps: [
      ...(added.length ? [[`delete from students where id in (${marks(added.length)})`, added]] : []),
      ...before.map((r) => [`update students set ${cols.split(", ").slice(1).map((k) => `${k} = ?`).join(", ")} where id = ?`, [...cols.split(", ").slice(1).map((k) => r[k] ?? null), r.id]]),
    ],
  });
  pendingList = null;
  // A new list that changes who can't appear blocks or blurs their photos
  // on the website, the same as the switch on a student (B-110).
  consentChanged(consent, false);
  push("students");
  let web: number | string = 0;
  const sb = client();
  const s = settings.get();
  if (sb && s.schoolId) web = await pushStudents(sb, s.schoolId, list).catch((e) => `error:${e instanceof Error ? e.message : e}`);
  let portraits = 0;
  if (portraitFolder && engine) {
    lastMessage = "portraits";
    push();
    portraits = await engine.addPortraits(portraitFolder, list);
  }
  push("students");
  return { saved: list.length, web, portraits, added: added.length, moved: changes.moved.length, left: opts.markLeft ? changes.left.length : 0 };
}

// ---------- People (faces like Apple Photos) ----------

// Each student's main face: the one chosen, else the biggest clear face
// someone confirmed (never an auto-named one).
const MAIN_FACE = `coalesce((select m.id from faces m where m.id = s.main_face and m.student_id = s.id), (select f.id from faces f join photos p on p.id = f.photo_id where f.student_id = s.id and f.status in ('confirmed', 'manual', 'portrait') and p.missing = 0 order by f.auto, f.status = 'portrait' desc, f.w * f.score desc limit 1))`;

function people(f: { className?: string; kind?: string; left?: boolean }) {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.className) (where.push("s.class_name = ?"), args.push(f.className));
  if (f.kind) (where.push("coalesce(s.kind, 'student') = ?"), args.push(f.kind));
  if (!f.left) where.push("s.left_on is null");
  return all(
    `select s.id, s.name_en, s.name_ar, s.class_name, s.stage, s.grade, s.can_post, s.portrait, s.kind, s.left_on, ${MAIN_FACE} as face,
       (select count(distinct f.photo_id) from faces f join photos p on p.id = f.photo_id where f.student_id = s.id and f.status in ('confirmed', 'manual') and p.missing = 0) as photos,
       (select count(*) from faces f join photos p on p.id = f.photo_id where f.suggest_id = s.id and f.status = 'suggested' and f.suggest_score >= ? and p.missing = 0) as review,
       (select count(*) from faces f where f.student_id = s.id and f.auto = 1 and f.status = 'confirmed') as auto
     from students s ${where.length ? `where ${where.join(" and ")}` : ""} order by photos desc, coalesce(s.name_en, s.name_ar) limit 3000`,
    SHOW_FROM,
    ...args,
  );
}

function person(id: string) {
  const s = one(`select s.*, ${MAIN_FACE} as face from students s where s.id = ?`, id);
  if (!s) return null;
  const photoIds = all<{ id: number }>(
    "select distinct p.id from faces f join photos p on p.id = f.photo_id where f.student_id = ? and f.status in ('confirmed', 'manual') and p.missing = 0 order by p.taken_at desc limit 2000",
    id,
  ).map((r) => r.id);
  const review = all<{ id: number; photo_id: number; suggest_score: number }>(
    "select f.id, f.photo_id, f.suggest_score from faces f join photos p on p.id = f.photo_id where f.suggest_id = ? and f.status = 'suggested' and f.suggest_score >= ? and p.missing = 0 order by f.suggest_score desc limit 240",
    id,
    SHOW_FROM,
  ).map((f) => ({ ...f, sure: f.suggest_score >= SURE - 0.04 }));
  const auto = all("select f.id, f.photo_id, f.suggest_score from faces f join photos p on p.id = f.photo_id where f.student_id = ? and f.auto = 1 and f.status = 'confirmed' and p.missing = 0 order by f.suggest_score limit 120", id);
  const examples = all("select f.id from faces f where f.student_id = ? and f.status in ('confirmed', 'manual', 'portrait') and f.auto = 0 order by f.w * f.score desc limit 24", id);
  const events = all(
    `select p.event_key, p.event_title, p.event_date, count(distinct p.id) n from faces f join photos p on p.id = f.photo_id
     where f.student_id = ? and f.status in ('confirmed', 'manual') and p.missing = 0 group by p.event_key order by p.event_date desc limit 40`,
    id,
  );
  return { student: s, photoIds, review, auto, examples, events };
}

// "Is this Youssef?": one face at a time, the strongest first.
function isThisQueue(studentIds?: string[]) {
  const only = studentIds?.length ? `and f.suggest_id in (${marks(studentIds.length)})` : "";
  return all(
    `select f.id, f.photo_id, f.suggest_score, s.id as student_id, s.name_en, s.name_ar, s.class_name, ${MAIN_FACE} as main
     from faces f join photos p on p.id = f.photo_id join students s on s.id = f.suggest_id
     where f.status = 'suggested' and f.suggest_score >= ? and p.missing = 0 ${only} order by f.suggest_score desc limit 400`,
    SHOW_FROM,
    ...(studentIds ?? []),
  ).map((f) => ({ ...f, likely: likelihood((f as { suggest_score: number }).suggest_score) }));
}

// ---------- Website uploads and deletes ----------

// Photos uploaded on the website come down into the library, get the same
// face check as the school's own photos, and only then can go into posts.
let checking = false;
async function checkWebUploads() {
  const sb = client();
  const s = settings.get();
  if (checking || !sb || !s.userId || !s.schoolId || !s.library || !existsSync(s.library) || s.paused) return;
  if (!["admin", "comms_lead", "comms"].includes(s.role ?? "")) return;
  checking = true;
  try {
    const pending = { ...webChecks.get().pending };
    const waiting = Object.values(pending);
    for (const w of await waitingPhotos(sb, s.schoolId, 10)) {
      if (waiting.includes(w.id)) continue;
      const bytes = await downloadPhoto(sb, w.storage_path);
      const date = new Date(w.event?.event_date ?? w.taken_at ?? w.created_at);
      const folder = eventFolder(s.library, date, w.event?.title ?? "Website uploads");
      await mkdir(folder, { recursive: true });
      const base = safeName(path.basename(w.original_name ?? w.id, path.extname(w.original_name ?? ""))) || w.id;
      for (let n = 1; n < 1000; n++) {
        const file = path.join(folder, n === 1 ? `${base}.jpg` : `${base} (${n}).jpg`);
        const ok = await writeFile(file, bytes, { flag: "wx" }).then(() => true, (e) => (e.code === "EEXIST" ? false : Promise.reject(e)));
        if (ok) {
          pending[file] = w.id;
          // Written down at once: if a later download fails (or the app
          // closes), this photo was otherwise fetched again as "name (2)",
          // and the first copy was treated as the school's own photo.
          webChecks.set({ pending: { ...webChecks.get().pending, [file]: w.id } });
          break;
        }
      }
    }
    // Finish the ones the Mac has read and scanned for faces.
    for (const [file, remoteId] of Object.entries(pending)) {
      const p = one<{ id: number; hash: string | null; faces_scanned: number; missing: number }>("select id, hash, faces_scanned, missing from photos where path = ?", file);
      if (!p) {
        if (!existsSync(file)) delete pending[file];
        continue;
      }
      if (!p.hash) continue;
      // Suggested matches count too: a likely match with a student who can't
      // appear blocks the photo until someone looks (see webCheck, B-91).
      const check = webCheck(db, p.id, !!s.faces);
      if (!check.ready) continue;
      await finishCheck(sb, remoteId, check.optedOut);
      db.prepare("update photos set remote_id = ? where id = ?").run(remoteId, p.id);
      queue.markSent(p.hash, remoteId);
      delete pending[file];
    }
    webChecks.set({ pending });
    push("photos");
  } catch (e) {
    lastMessage = `web check: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    checking = false;
  }
}

// Before photos go into a post: website copies that are gone there (the
// 6-month clean-up, or deleted on the website) are forgotten, so the photo
// is sent again instead of the post failing.
async function forgetGoneWebCopies(ids: number[]) {
  const sb = client();
  if (!sb || !ids.length) return 0;
  const rows = all<{ id: number; hash: string | null; path: string; remote_id: string }>(
    `select id, hash, path, remote_id from photos where id in (${marks(ids.length)}) and remote_id is not null`,
    ...ids,
  );
  if (!rows.length) return 0;
  const gone = new Set(await goneWebCopies(sb, rows.map((r) => r.remote_id)).catch(() => [] as string[]));
  for (const r of rows.filter((x) => gone.has(x.remote_id))) {
    db.prepare("update photos set remote_id = null where id = ?").run(r.id);
    queue.unmark(r.hash ?? "", [r.path]);
  }
  return gone.size;
}

// Deleting on the Mac removes the web copy too (kept when it was posted).
function removeWebCopiesOf(rows: { id: number; hash: string | null; remote_id: string | null }[]) {
  const sb = client();
  const sent = rows.filter((r) => r.remote_id);
  if (!sb || !sent.length) return;
  removeWebCopies(sb, sent.map((r) => r.remote_id!))
    .then((gone) => {
      for (const r of sent.filter((x) => gone.includes(x.remote_id!))) {
        db.prepare("update photos set remote_id = null where id = ?").run(r.id);
        const file = one<{ path: string }>("select path from photos where id = ?", r.id)?.path;
        queue.unmark(r.hash ?? "", file ? [file] : []);
      }
    })
    .catch((e) => (lastMessage = String(e)));
}

// ---------- Self-filing ----------

async function applyFiling(onlyIds?: number[]) {
  const lib = settings.get().library;
  if (!engine || !lib) return { moved: 0, unsure: 0 };
  const { moves, unsure } = planFiling(db, lib, onlyIds);
  const undo: { id: number; from: string }[] = [];
  for (const g of groupMoves(moves)) undo.push(...(await engine.moveTo(g.ids, g)));
  if (undo.length) remember("move", `${undo.length}:filed`, { kind: "move", items: undo });
  push("photos");
  return { moved: undo.length, unsure: unsure.length };
}

// New photos that land outside the filed folders are filed after a short
// wait, or, with "Ask me first", the school is asked (B-61). Switched off in
// the meantime: nothing is moved (B-60).
let toFile = new Set<number>();
let askToFile = new Set<number>();
let fileTimer: NodeJS.Timeout | null = null;
function fileSoon(id: number) {
  toFile.add(id);
  if (fileTimer) return;
  fileTimer = setTimeout(() => {
    fileTimer = null;
    const ids = [...toFile];
    toFile = new Set();
    const s = settings.get();
    if (!s.selfFiling) return;
    if (s.fileAsk) {
      ids.forEach((id) => askToFile.add(id));
      const n = planFiling(db, s.library!, [...askToFile]).moves.length;
      if (n) sendWin("fileAsk", { n });
      return;
    }
    applyFiling(ids).catch((e) => (lastMessage = String(e)));
  }, Number(process.env.HUB_TEST && process.env.HUB_FILE_WAIT) || 20_000);
}
async function fileWaiting() {
  const ids = [...askToFile];
  askToFile = new Set();
  return settings.get().selfFiling && ids.length ? applyFiling(ids) : { moved: 0, unsure: 0 };
}

// ---------- Albums ----------

// A smart album is a set of rules; every rule must match.
// ---------- Clean up ----------

// The Bin is the Mac's Trash: nothing is deleted outright, and the web copy
// goes too (see removeWebCopiesOf).
function binPhotos(ids: number[]) {
  return (features.bin as (ids: number[]) => Promise<number>)(ids);
}


async function cleanupReport() {
  const s = settings.get();
  const pack = (groups: { extra: number[]; size: number }[]) => ({ count: groups.reduce((n, g) => n + g.extra.length, 0), size: groups.reduce((n, g) => n + g.size, 0) });
  const prot = protectedIds(db);
  const bad = badPhotos(db, s.cleanStrict, prot);
  const rejected = oldRejected(db, s.rejectMonths, prot);
  const empty = s.library && existsSync(s.library) ? await emptyFolders(s.library) : [];
  return {
    exact: pack(exactCopies(db, prot)),
    sizes: pack(otherSizes(db, prot)),
    bursts: pack(nearIdentical(db, prot)),
    bad: { count: bad.length, size: bad.reduce((n, p) => n + p.size, 0) },
    rejected: { count: rejected.length, size: rejected.reduce((n, p) => n + p.size, 0), months: s.rejectMonths },
    empty: empty.length,
    cache: await folderSize(path.join(data("cache"), "previews")),
    strict: s.cleanStrict,
  };
}

function cleanupList(kind: string) {
  const s = settings.get();
  if (kind === "exact") return { groups: exactCopies(db) };
  if (kind === "sizes") return { groups: otherSizes(db) };
  if (kind === "bursts") return { groups: nearIdentical(db).slice(0, 300) };
  if (kind === "bad") return { photos: badPhotos(db, s.cleanStrict).slice(0, 600) };
  if (kind === "rejected") return { photos: oldRejected(db, s.rejectMonths).slice(0, 600) };
  return {};
}

// ---------- Posts ----------

let postCancelled = false;
async function newPost(ids: number[]) {
  const sb = client();
  const s = settings.get();
  if (!sb || !s.userId || !s.schoolId || !sync) throw new Error("not-signed-in");
  await forgetGoneWebCopies(ids.slice(0, 80));
  const rows = all<{ id: number; path: string; remote_id: string | null; taken_at: string | null }>(
    `select id, path, remote_id, taken_at from photos where id in (${marks(ids.length)}) order by taken_at`,
    ...ids,
  ).slice(0, 80);
  // The post's photos go first, straight away, even while sending is paused.
  postCancelled = false;
  let done = rows.filter((r) => r.remote_id).length;
  const report = () => {
    lastMessage = `sending:${done}/${rows.length}`;
    push();
  };
  report();
  const waiting = rows.filter((r) => !r.remote_id);
  for (let i = 0; i < waiting.length; i += 3) {
    if (postCancelled) throw new Error("cancelled");
    await Promise.all(waiting.slice(i, i + 3).map((r) => sync!.sendNow(r.path).then(() => (done++, report()))));
  }
  const sent = all<{ remote_id: string | null }>(`select remote_id from photos where id in (${marks(rows.length)})`, ...rows.map((r) => r.id));
  if (!sent.every((x) => x.remote_id)) {
    lastMessage = "";
    throw new Error("upload-failed");
  }
  const fresh = all<{ id: number; path: string; remote_id: string; taken_at: string | null }>(
    `select id, path, remote_id, taken_at from photos where id in (${marks(rows.length)}) order by taken_at`,
    ...rows.map((r) => r.id),
  );
  const eventId = await sync.eventFor(fresh[0].path, fresh[0].taken_at ? new Date(fresh[0].taken_at) : null).catch(() => null);
  const made = await appApi("create", { event: eventId, photos: fresh.map((r) => r.remote_id) });
  const postId = String(made.id ?? "");
  if (!postId) throw new Error(String(made.error ?? "post"));
  lastMessage = "";
  db.prepare(`update photos set posts = posts + 1 where id in (${marks(rows.length)})`).run(...rows.map((r) => r.id));
  remember("post", postId, null, rows.map((r) => r.id));
  push("photos");
  return postId;
}

// The website's posting rules, called with this person's own sign-in, so
// the Mac's Posts and Calendar follow the same approvals and checks.
async function appApi(action: string, payload: Record<string, unknown> = {}) {
  const sb = client();
  const s = settings.get();
  if (!sb || !s.userId) throw new Error("not-signed-in");
  const { data } = await sb.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("not-signed-in");
  const res = await net.fetch(`${s.server || DEFAULT_SERVER}/api/app`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...payload, action, locale: s.language, school: s.schoolId }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 401) throw new Error("not-signed-in");
  if (!res.ok) throw new Error(String(body.message ?? body.error ?? `server ${res.status}`));
  return body;
}

// ---------- Search (⌘K) ----------

function search(q: string) {
  const like = `%${q}%`;
  return {
    students: (() => {
      const direct = all<{ id: string }>("select id, name_en, name_ar, class_name, kind from students where name_en like ? or name_ar like ? or id like ? order by name_en limit 8", like, like, like);
      if (direct.length >= 8) return direct;
      const more = all<{ id: string; name_en: string | null; name_ar: string | null }>("select id, name_en, name_ar, class_name, kind from students").filter((s) => !direct.some((d) => d.id === s.id) && nameMatches(q, s.name_en, s.name_ar));
      return [...direct, ...more].slice(0, 8);
    })(),
    events: all(
      "select event_key, event_title, max(event_date) event_date, count(*) n from photos where missing = 0 and event_title like ? group by event_key order by event_date desc limit 8",
      like,
    ),
    classes: all("select class_name, count(*) n from students where class_name like ? group by class_name limit 6", like),
  };
}

// ---------- Window ----------

// The see-through sidebar on Mac (and Windows) takes its light or dark look
// from the system. Follow the app's own Light/Dark choice instead, so light
// text never sits on a light sidebar.
function syncTheme() {
  nativeTheme.themeSource = settings.get().theme ?? "system";
}

// The window's look before it has asked for anything: language, light or
// dark, text size. Without it the first frames were drawn light and
// left-to-right, then switched (a white flash at start in dark mode, B-76).
function firstLook() {
  const s = settings.get();
  const dark = s.theme === "dark" || (s.theme !== "light" && nativeTheme.shouldUseDarkColors);
  return { language: s.language === "en" ? "en" : "ar", dark, textSize: s.textSize ?? "normal", motion: s.motion ?? "full", contrast: s.contrast === "high" ? "high" : "normal", accent: /^#[0-9a-f]{3,8}$/i.test(s.accent ?? "") ? s.accent : "#2f6fdf", platform: process.platform };
}

function createWindow() {
  syncTheme();
  const look = firstLook();
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 640,
    title: "School Social Hub",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
    trafficLightPosition: { x: 18, y: 20 },
    // See-through sidebar: the Mac's own sidebar material, Mica on Windows 11.
    ...(process.platform === "darwin"
      ? { vibrancy: "sidebar" as const, visualEffectState: "followWindow" as const, backgroundColor: "#00000000" }
      : process.platform === "win32"
        ? { backgroundMaterial: "mica" as const, titleBarOverlay: { color: "#00000000", symbolColor: "#6b7180", height: 40 } }
        : { backgroundColor: look.dark ? "#1b1d22" : "#eef0f3" }),
    icon: path.join(__dirname, "renderer", "icon.png"),
    webPreferences: { additionalArguments: [`--hub-look=${encodeURIComponent(JSON.stringify(look))}`], preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, webviewTag: false },
  });
  win.loadFile(path.join(__dirname, "renderer", "index.html"));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
  // The app window never leaves the app's own pages (a dropped link or file
  // can't take it over); web links open in the browser instead.
  win.webContents.on("render-process-gone", (_e, d) => {
    if (d.reason !== "clean-exit") reportError("mac-window", `window stopped: ${d.reason}`, null, `exit code ${d.exitCode}`);
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (url.startsWith("file://")) return;
    e.preventDefault();
    if (url.startsWith("https://")) shell.openExternal(url);
  });
  // Windows has no menu bar to own these: Ctrl+Q quits, Ctrl+W closes the
  // window (the app keeps running by the clock), F11 is full screen.
  if (process.platform !== "darwin")
    win.webContents.on("before-input-event", (e, input) => {
      if (input.type !== "keyDown" || input.alt || input.shift) return;
      const k = input.key.toLowerCase();
      const code = input.code;
      if (input.control && (k === "q" || code === "KeyQ")) { e.preventDefault(); quitting = true; app.quit(); }
      else if (input.control && (k === "w" || code === "KeyW")) { e.preventDefault(); win?.close(); }
      else if (!input.control && k === "f11") { e.preventDefault(); win?.setFullScreen(!win.isFullScreen()); }
    });
  // Closing the window keeps the library up to date from the menu bar.
  win.on("close", (e) => {
    if (!quitting) {
      e.preventDefault();
      win?.hide();
    }
  });
}

// Right-click menus are the system's own: the window sends the items, the
// chosen item's id comes back (null when the menu was closed).
type MenuSpec = { id?: string; type?: "separator"; label?: string; key?: string | null; enabled?: boolean; checked?: boolean; sub?: MenuSpec[] };
// The window writes Mac keys (⌘N, ⌘⌫); the menu wants CmdOrCtrl+N, and
// Windows uses Delete for "move to Bin".
function menuKey(key: string) {
  if (key === "⌘⌫" || key === "⌘ ⌫") return process.platform === "darwin" ? "Cmd+Backspace" : "Delete";
  return key.replace(/^⌘\s?/, "CmdOrCtrl+");
}

function popupMenu(items: MenuSpec[]) {
  return new Promise<string | null>((resolve) => {
    let picked: string | null = null;
    const build = (list: MenuSpec[]): Electron.MenuItemConstructorOptions[] =>
      list.map((it) =>
        it.type === "separator"
          ? { type: "separator" }
          : {
              label: it.label ?? "",
              enabled: it.enabled !== false,
              ...(it.checked !== undefined && it.checked !== null ? { type: "checkbox" as const, checked: !!it.checked } : {}),
              ...(it.key ? { accelerator: menuKey(it.key), registerAccelerator: false } : {}),
              ...(it.sub ? { submenu: build(it.sub) } : {}),
              click: () => {
                picked = it.id ?? null;
                resolve(picked);
              },
            },
      );
    if (!win || win.isDestroyed()) return resolve(null);
    Menu.buildFromTemplate(build(items)).popup({ window: win, callback: () => setTimeout(() => resolve(picked), 80) });
  });
}

function send(command: string) {
  win?.show();
  sendWin("command", command);
}

function sendWin(channel: string, ...args: unknown[]) {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, ...args);
}

function createMenu() {
  const en = settings.get().language === "en";
  const L = (a: string, b: string) => (en ? a : b);
  // Windows and Linux show no menu bar (the title bar is hidden), so the
  // window handles Ctrl+I, Ctrl+N and the rest itself (core.js pcMenuKey);
  // the menu keeps them only as labels so a key never runs twice.
  // On the Mac too, the window handles the keys in WINDOW_KEYS itself (so they
  // follow the key, not the letter, with the Arabic keyboard on); the menu
  // only shows them. ⌘Z, ⌘A, ⌘Q, copy and paste stay the menu's, because a
  // text box needs them from the menu on the Mac.
  const pc = process.platform !== "darwin";
  const windowKey = (acc: unknown) => typeof acc === "string" && /^CmdOrCtrl\+(Shift\+|Alt\+)?([1-9]|,|I|N|K|D|A|\[|\]|\/)$/.test(acc) && acc !== "CmdOrCtrl+A";
  const keys = (list: Electron.MenuItemConstructorOptions[]): Electron.MenuItemConstructorOptions[] =>
    list.map((it) => ({ ...((pc && it.accelerator) || windowKey(it.accelerator) ? { ...it, registerAccelerator: false } : it), ...(Array.isArray(it.submenu) ? { submenu: keys(it.submenu) } : {}) }));
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(keys([
      {
        label: "School Social Hub",
        submenu: [
          { role: "about", label: L("About School Social Hub", "عن School Social Hub") },
          { type: "separator" },
          { label: L("Settings…", "الإعدادات…"), accelerator: "CmdOrCtrl+,", click: () => send("go:settings") },
          { type: "separator" },
          { role: "hide", label: L("Hide", "إخفاء") },
          { role: "hideOthers" },
          { type: "separator" },
          { label: L("Quit", "إنهاء"), accelerator: "CmdOrCtrl+Q", click: () => { quitting = true; app.quit(); } },
        ],
      },
      {
        label: L("File", "ملف"),
        submenu: [
          { label: L("Import photos…", "استيراد صور…"), accelerator: "CmdOrCtrl+Shift+I", click: () => send("go:import") },
          { label: L("Import class list…", "استيراد قائمة الفصول…"), click: () => send("go:students-import") },
          { label: L("New post from selection", "منشور جديد من المحدد"), accelerator: "CmdOrCtrl+N", click: () => send("post") },
          { type: "separator" },
          { label: L("Close window", "إغلاق النافذة"), accelerator: "CmdOrCtrl+W", click: () => win?.close() },
        ],
      },
      {
        label: L("Edit", "تحرير"),
        submenu: [
          { label: L("Undo", "تراجع"), accelerator: "CmdOrCtrl+Z", click: () => send("undo") },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { label: L("Select all", "تحديد الكل"), accelerator: "CmdOrCtrl+A", click: () => send("selectAll") },
          { label: L("Select none", "إلغاء التحديد"), accelerator: "CmdOrCtrl+D", click: () => send("selectNone") },
          { label: L("Invert selection", "عكس التحديد"), accelerator: "CmdOrCtrl+Alt+A", click: () => send("invertSelection") },
          { label: L("Search…", "بحث…"), accelerator: "CmdOrCtrl+K", click: () => send("search") },
        ],
      },
      {
        label: L("View", "عرض"),
        submenu: [
          { label: L("Today", "اليوم"), accelerator: "CmdOrCtrl+1", click: () => send("go:today") },
          { label: L("Library", "المكتبة"), accelerator: "CmdOrCtrl+2", click: () => send("go:library") },
          { label: L("Faces", "الوجوه"), accelerator: "CmdOrCtrl+3", click: () => send("go:faces") },
          { label: L("Students", "الطلاب"), accelerator: "CmdOrCtrl+4", click: () => send("go:students") },
          { label: L("Posts", "المنشورات"), accelerator: "CmdOrCtrl+5", click: () => send("go:posts") },
          { label: L("Calendar", "التقويم"), accelerator: "CmdOrCtrl+6", click: () => send("go:calendar") },
          { label: L("Yearbooks", "الكتب السنوية"), accelerator: "CmdOrCtrl+7", click: () => send("go:books") },
          { label: L("Coverage", "التغطية"), accelerator: "CmdOrCtrl+8", click: () => send("go:coverage") },
          { label: L("Clean up", "تنظيف"), accelerator: "CmdOrCtrl+9", click: () => send("go:cleanup") },
          { type: "separator" },
          { label: L("Show info", "إظهار المعلومات"), accelerator: "CmdOrCtrl+I", click: () => send("info") },
          { type: "separator" },
          { label: L("Back", "رجوع"), accelerator: "CmdOrCtrl+[", click: () => send("back") },
          { label: L("Forward", "تقدّم"), accelerator: "CmdOrCtrl+]", click: () => send("forward") },
          { type: "separator" },
          { role: "togglefullscreen" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          { role: "resetZoom" },
          ...(app.isPackaged ? [] : [{ role: "toggleDevTools" as const, accelerator: "F12" }]),
        ],
      },
      { role: "windowMenu" },
      { label: L("Help", "مساعدة"), submenu: [
        { label: L("School Social Hub help", "مساعدة School Social Hub"), accelerator: pc ? "F1" : undefined, click: () => send("go:help") },
        { label: L("Keyboard shortcuts", "اختصارات لوحة المفاتيح"), accelerator: "CmdOrCtrl+/", click: () => send("shortcuts") },
      ] },
    ])),
  );
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, "renderer", "icon.png")).resize({ width: 16, height: 16 }));
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open", click: () => win?.show() },
      { label: "Pause / resume", click: () => { settings.set({ paused: !settings.get().paused }); if (!settings.get().paused) kickImports(); push(); } },
      { label: "Quit", click: () => { quitting = true; app.quit(); } },
    ]),
  );
  tray.on("click", () => win?.show());
}

// One copy of the app per library. On Windows a double click on the shortcut
// while the app is starting opens a second copy: it stops at once (app.quit
// would still let it start up and open the library next to the first copy),
// and the first copy's window comes to the front, even when minimised.
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on("second-instance", () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});
app.on("activate", () => win?.show());

// Electron's security guidelines, for every window or frame the app ever
// makes: no new windows (web links open in the browser), no leaving the
// app's own pages, and only the permissions the app uses.
app.on("web-contents-created", (_e, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (e, url) => {
    if (!url.startsWith("file://")) e.preventDefault();
  });
  contents.on("will-attach-webview", (e) => e.preventDefault());
});
const ALLOWED_PERMISSIONS = new Set(["clipboard-sanitized-write", "notifications", "fullscreen"]);

app.whenReady().then(async () => {
  log(`started ${app.getVersion()} on ${process.platform} ${process.arch}`);
  watchStalls(log);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(ALLOWED_PERMISSIONS.has(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
  settings = new JsonStore<Settings>(data("settings.json"), {
    server: DEFAULT_SERVER,
    supabaseUrl: "",
    supabaseAnonKey: "",
    library: null,
    backup: null,
    email: null,
    userId: null,
    schoolId: null,
    schoolName: null,
    role: null,
    openAtLogin: true,
    language: "ar",
    sendMode: "picked",
    faces: true,
    paused: false,
    watched: [],
    editor: null,
    textSize: "normal",
    theme: "system",
    accent: "#2f6fdf",
    quietFrom: "21:00",
    quietTo: "07:00",
    alerts: true,
    setupDone: false,
    lastBackup: null,
    tourDone: false,
    cleanStrict: "normal",
    rejectMonths: 6,
    selfFiling: false,
    autoName: true,
    faceVision: true,
    motion: "full",
    contrast: "normal",
    fileAsk: false,
    rawFolders: true,
    finderTags: false,
    lockOriginals: false,
    archive: null,
    binAuto: true,
    cleanReminder: true,
    importPhotographer: "",
    importCategory: "",
    importJunk: true,
    importSkipDup: true,
    splitGap: 2,
    importAutoOpen: true,
    importEject: true,
    importErase: false,
    blurNoPost: true,
    teamImportAlert: true,
    terms: [],
    todayLayout: null,
    wizard: {},
    lastCleanReminder: 0,
    calendar: [],
    missingAck: 0,
  });
  if (settings.get().server === OLD_DEFAULT_SERVER) settings.set({ server: DEFAULT_SERVER });
  setTermDates(settings.get().terms);
  licence = licenceOn() ? licenceStore().read() : null;
  // Robot test of the installed app only: a licence given to it at start.
  // A school's app (not a robot-test build) ignores it (L-36).
  if (licenceOn() && !licence) {
    let pkg = "";
    try {
      pkg = readFileSync(path.join(app.getAppPath(), "package.json"), "utf8");
    } catch {
      /* no package.json: not a test build */
    }
    licence = testLicence(process.env, { packaged: app.isPackaged, testBuild: isTestBuild(pkg) });
    if (process.env.HUB_TEST_LICENCE && !licence) log("test licence ignored: not a robot-test build");
  }
  try {
    backupBeforeUpdate();
  } catch (e) {
    log(`backup before update failed: ${e instanceof Error ? e.message : e}`);
  }
  queue = new UploadQueue(data("queue.json"));
  webChecks = new JsonStore(data("web-checks.json"), { pending: {} as Record<string, string> });
  // "Start a new library" archived the old one and asked for a fresh start.
  if (existsSync(data("start-new-library"))) {
    for (const f of ["library.db", "library.db-wal", "library.db-shm", "queue.json", "events.json"]) rmSync(data(f), { force: true });
    rmSync(data("start-new-library"), { force: true });
  }
  openLibrary();

  // hub://thumb/12, hub://preview/12, hub://face/40, hub://portrait/S24001
  protocol.handle("hub", async (req) => {
    const url = new URL(req.url);
    const id = decodeURIComponent(url.pathname.slice(1));
    try {
      let file: string | null = null;
      if (url.host === "thumb") file = await engine!.thumb(Number(id));
      else if (url.host === "preview") file = await engine!.preview(Number(id));
      else if (url.host === "face") file = await engine!.faceCrop(Number(id));
      else if (url.host === "ithumb" && /^[0-9a-f]{16}$/.test(id)) file = data(path.join("cache", "import", `${id}.jpg`));
      else if (url.host === "portrait") file = one<{ portrait: string }>("select portrait from students where id = ?", id)?.portrait ?? null;
      if (!file) return new Response("", { status: 404 });
      const res = await net.fetch(pathToFileURL(file).toString());
      // Never keep an old picture: a moved or re-made photo must show fresh.
      return new Response(res.body, { status: res.status, headers: { "content-type": "image/jpeg", "cache-control": "no-store" } });
    } catch (e) {
      log(`hub ${url.host}/${id}: ${e instanceof Error ? e.message : e}`);
      return new Response("", { status: 404 });
    }
  });

  const ctx: Ctx = {
    db: () => db,
    settings: () => settings as never,
    engine: () => engine,
    win: () => win,
    client: () => client(),
    push,
    remember,
    log,
    data,
    chooseFolder,
    removeWebCopiesOf,
    sendWin,
    appApi: (action, payload) => appApi(action, payload ?? {}),
    message: (m) => {
      lastMessage = m;
      push();
    },
    call: async (name, ...args) => api[name](...(args as never[])),
  };
  const imports = importsApi(ctx);
  importJobs = imports.jobs;
  features = { ...manageApi(ctx), ...libraryApi(ctx), ...imports.api, ...todayApi(ctx), ...facesApi(ctx), ...studentsApi(ctx), ...coverageApi(ctx), ...booksApi(ctx), ...postsApi(ctx) };
  imports.startWatching();
  const web = webSync(ctx);
  web.start();
  features.webSyncNow = () => web.now();
  stopImports = imports.stopWatching;
  kickImports = imports.kick;
  timers.push(binTimer(ctx, features), cleanTimer(ctx));

  const api: Record<string, (...args: never[]) => unknown> = {
    reportError: (message: string, stack: string | null, place: string) => reportError("mac-window", String(message ?? ""), stack ? String(stack) : null, String(place ?? "")),
    state: () => state(),
    contextMenu: (items: MenuSpec[], _at: unknown) => popupMenu(items),
    connect: (server: string) => connect(server),
    signIn: (email: string, password: string) => signIn(email, password),
    checkLicence: () => checkLicence().then(() => state().licence),
    signOut: async () => {
      await sync?.stop();
      sync = null;
      await client()?.auth.signOut().catch(() => {});
      settings.set({ userId: null, schoolId: null, schoolName: null, role: null });
      if (licenceOn()) {
        licence = null;
        licenceStore().clear();
        await reopenLibrary();
      } else await restart();
    },
    chooseLibrary: async () => {
      const dir = await chooseFolder("Photo library folder");
      if (dir) {
        settings.set({ library: dir });
        await restart();
      }
      return dir;
    },
    chooseBackup: async () => {
      const dir = await chooseFolder("Backup folder (another drive)");
      if (dir) {
        settings.set({ backup: dir });
        void backupNow().catch((e) => log(`backup: ${e}`));
      }
      return dir;
    },
    clearBackup: () => settings.set({ backup: null }),
    backupHealth: () => backupHealth(),
    backupNow: () => backupNow(),
    putBackFromBackup: () => putBackFromBackup(),
    set: (key: keyof Settings, value: never) => {
      if (!SETTABLE.includes(key)) throw new Error("bad-setting");
      settings.set({ [key]: value } as Partial<Settings>);
      if (key === "openAtLogin") app.setLoginItemSettings({ openAtLogin: !!value, args: ["--hidden"] });
      if (key === "language") createMenu();
      if (key === "theme") syncTheme();
      if (key === "faces" && value) engine?.queueFaceScan();
      if (key === "paused" && !value) kickImports();
      push();
    },
    addWatched: async () => {
      const dir = await chooseFolder("Folder to watch (for example Google Drive or Lightroom exports)");
      if (!dir) return;
      settings.set({ watched: [...settings.get().watched.filter((w) => w.path !== dir), { path: dir, label: path.basename(dir) }] });
      await restart();
    },
    removeWatched: async (dir: string) => {
      settings.set({ watched: settings.get().watched.filter((w) => w.path !== dir) });
      await restart();
    },
    folderFlag: async (dir: string, field: "skip" | "archive", value: boolean) => {
      db.prepare(`insert into folders (path, ${field}) values (?, ?) on conflict (path) do update set ${field} = excluded.${field}`).run(dir, value ? 1 : 0);
      db.prepare("delete from folders where skip = 0 and archive = 0").run();
      if (field === "skip" && value) db.prepare("update photos set missing = 1 where path like ?").run(`${dir}${path.sep}%`);
      if (field === "skip" && !value) await engine?.scan();
      push("photos");
    },
    chooseFolderToFlag: () => chooseFolder("Choose a folder"),
    eventFolderPath: (key: string) => (settings.get().library ? path.join(settings.get().library!, ...key.split("/")) : null),
    openWeb: (sub = "") => shell.openExternal(`${settings.get().server}/${settings.get().language}${sub}`),
    openUrl: (url: string) => { if (/^https:\/\//.test(url)) return shell.openExternal(url); },
    webBase: () => `${settings.get().server}/${settings.get().language}`,
    rescan: () => engine?.scan(),
    findMissing: async () => {
      const dir = await chooseFolder("Where are the missing photos now?");
      return dir ? findMissing(dir) : null;
    },
    missingCount: () => one<{ n: number }>("select count(*) n from photos where missing = 1 and path not like ':%'")?.n ?? 0,
    missingSummary: () => missingSummary(),
    missingOnDrive: () => settings.set({ missingAck: missingOriginals().length }),
    forgetMissing: () => binPhotos(missingOriginals().map((r) => r.id)),
    startNewLibrary: () => startNewLibrary(),
    checkUpdate: () => checkUpdate(),
    safetyCopy: () => safetyCopy(),
    openUpdate: () => { if (update?.url) return shell.openExternal(update.url); },
    installUpdate: () => {
      if (!selfUpdating || !update?.ready) return false;
      quitting = true;
      setTimeout(() => autoUpdater.quitAndInstall(false, true), 200);
      return true;
    },
    originalThere: (id: number) => engine?.originalThere(id) ?? false,
    retryAura: () => startAura(),
    retryFailed: () => queue.retryFailed(),

    photo: (id: number) => photo(id),
    rate: (ids: number[], n: number) => setPhotos(ids, "rating", n),
    flag: (ids: number[], n: number) => setPhotos(ids, "flag", n),
    label: (ids: number[], l: string | null) => setPhotos(ids, "label", l),
    best: (ids: number[], count: number) => engine?.bestPhotos(ids, count) ?? [],
    similar: (ids: number[]) => engine?.similarGroups(ids) ?? [],
    moveTo: async (ids: number[], target: { title: string; date: string; className?: string | null }) => {
      const items = (await engine?.moveTo(ids, target)) ?? [];
      remember("move", `${items.length}:${target.title}`, { kind: "move", items });
    },
    renameEvent: (key: string, title: string, date: string) => engine?.renameEvent(key, title, date),
    reveal: (id: number) => {
      const p = one<{ path: string }>("select path from photos where id = ?", id);
      if (p) shell.showItemInFolder(p.path);
    },
    openEditor: async (ids: number[]) => {
      const files = all<{ path: string }>(`select path from photos where id in (${marks(ids.length)})`, ...ids).map((p) => p.path);
      const editor = settings.get().editor;
      const { execFile, spawn } = await import("node:child_process");
      if (editor && process.platform === "darwin") execFile("/usr/bin/open", ["-a", editor, ...files]);
      // Windows and Linux: the chosen program is started with the photos (0.12: on Windows
      // only Mac ".app" files could be chosen and the choice was never used).
      else if (editor && existsSync(editor)) spawn(editor, files, { detached: true, stdio: "ignore" }).on("error", (e) => log(`editor: ${e}`)).unref();
      else for (const f of files) await shell.openPath(f);
    },
    chooseEditor: async () => {
      const r = await dialog.showOpenDialog(win!, editorPicker(process.platform, process.env));
      if (!r.canceled) settings.set({ editor: r.filePaths[0] });
      push();
    },
    clearEditor: () => settings.set({ editor: null }),
    duplicates: () => engine?.duplicates() ?? [],
    cleanup: () => cleanupReport(),
    newAlbum: (name: string, rule: Record<string, unknown> | null, ids: number[] = []) => {
      const r = db.prepare("insert into albums (name, rule, added_at) values (?, ?, ?)").run(name.slice(0, 80), rule ? JSON.stringify(rule) : null, Date.now());
      const id = Number(r.lastInsertRowid);
      const add = db.prepare("insert or ignore into album_photos (album_id, photo_id) values (?, ?)");
      tx(db, () => ids.forEach((p) => add.run(id, p)));
      push("photos");
      return id;
    },
    addToAlbum: (albumId: number, ids: number[]) => {
      const add = db.prepare("insert or ignore into album_photos (album_id, photo_id) values (?, ?)");
      tx(db, () => ids.forEach((p) => add.run(albumId, p)));
      push("photos");
    },
    removeFromAlbum: (albumId: number, ids: number[]) => {
      db.prepare(`delete from album_photos where album_id = ? and photo_id in (${marks(ids.length)})`).run(albumId, ...ids);
      push("photos");
    },
    renameAlbum: (albumId: number, name: string) => db.prepare("update albums set name = ? where id = ?").run(name.slice(0, 80), albumId),
    deleteAlbum: (albumId: number) => {
      db.prepare("delete from albums where id = ?").run(albumId);
      push("photos");
    },
    filingPlan: () => {
      const lib = settings.get().library;
      if (!lib) return null;
      const { moves, unsure } = planFiling(db, lib);
      return { count: moves.length, unsure: unsure.length, groups: groupMoves(moves).slice(0, 200).map((g) => ({ title: g.title, date: g.date, className: g.className, n: g.ids.length })) };
    },
    applyFiling: () => applyFiling(),
    fileWaiting: () => fileWaiting(),
    cleanupList: (kind: string) => cleanupList(kind),
    cleanSafe: async () => {
      const r = await cleanupReport();
      const ids = exactCopies(db).flatMap((g) => g.extra);
      if (ids.length) await binPhotos(ids);
      const s = settings.get();
      const folders = s.library ? await removeEmptyFolders(await emptyFolders(s.library)) : 0;
      await rm(path.join(data("cache"), "previews"), { recursive: true, force: true });
      push("photos");
      return { copies: ids.length, folders, freed: r.exact.size + r.cache };
    },
    // The Clean up tab's "Bin the ticked": checked again here, so a list on
    // screen that's out of date can never bin the last copy of a photo or a
    // posted, picked or named one.
    cleanBin: async (groups: { keep: number | null; ids: number[] }[]) => {
      const prot = protectedIds(db);
      const ids: number[] = [];
      for (const g of groups) {
        if (g.keep != null && (g.ids.includes(g.keep) || !one("select id from photos where id = ? and missing = 0", g.keep))) continue;
        ids.push(...g.ids.filter((id) => !prot.has(id)));
      }
      return ids.length ? binPhotos([...new Set(ids)]) : 0;
    },
    removeEmptyFolders: async () => {
      const s = settings.get();
      return s.library ? removeEmptyFolders(await emptyFolders(s.library)) : 0;
    },
    clearPreviews: () => rm(path.join(data("cache"), "previews"), { recursive: true, force: true }),
    openBin: () => send("go:cleanup-bin"),

    previewStudents: (file?: string) => previewStudents(file),
    pickPortraits: () => chooseFolder("Folder of student portraits (named by student ID)"),
    commitStudents: (folder: string | null, opts?: { markLeft?: boolean; skip?: string[] }) => commitStudents(folder, opts),
    classes: () => classes(),
    students: (f: { className?: string; search?: string; year?: string; term?: string; event?: string }) => students(f),
    student: (id: string) => one("select * from students where id = ?", id),
    setCanPost: (id: string, value: boolean) => {
      const before = one<{ can_post: number }>("select can_post from students where id = ?", id);
      db.prepare("update students set can_post = ? where id = ?").run(value ? 1 : 0, id);
      remember("canPost", id, { kind: "canPost", id, value: before?.can_post ?? 1 });
      // Every photo the privacy rule could look at for them, likely matches
      // and far faces too, and the copies of those photos (B-110).
      syncOptedOut(photosOfPeople(db, [id]));
      const sb = client();
      const s = settings.get();
      if (sb && s.schoolId) sb.from("students").update({ consent_social: value ? "yes" : "no" }).eq("school_id", s.schoolId).eq("student_code", id).then(() => {});
      push("students");
    },
    addStudent: (s: { id: string; name_en: string; name_ar: string; class_name: string; kind?: string; linkTo?: string }) => {
      const kind = ["student", "teacher", "staff", "parent", "visitor"].includes(s.kind ?? "") ? s.kind! : "student";
      const id = s.id?.trim() || `${kind === "student" ? "X" : kind[0].toUpperCase()}${Date.now().toString(36)}`;
      db.prepare("insert into students (id, name_en, name_ar, class_name, stage, grade, can_post, kind, added_at) values (?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
        id, s.name_en || null, s.name_ar || null, kind === "student" ? s.class_name || null : null, null, null, kind, Date.now(),
      );
      // A parent is linked to their student.
      if (s.linkTo) db.prepare("insert or ignore into links (a, b, kind) values (?, ?, 'parent')").run(id, s.linkTo);
      push("students");
      return id;
    },
    // Their faces become unnamed faces again; nothing is left suggesting
    // or linking someone who isn't in the list, and photos the website
    // blocked because of them are checked again (B-82).
    removeStudent: (id: string) => {
      const photoIds = all<{ photo_id: number }>("select distinct photo_id from faces where (student_id = ? or suggest_id = ?) and portrait = 0", id, id).map((r) => r.photo_id);
      tx(db, () => {
        db.prepare("delete from faces where student_id = ? and status = 'portrait'").run(id);
        db.prepare("delete from faces where student_id = ? and w = 0 and status = 'manual'").run(id);
        db.prepare("update faces set student_id = null, status = 'unknown', auto = 0, named_by = null, suggest_id = null, suggest_score = null where student_id = ?").run(id);
        db.prepare("update faces set status = case when status = 'suggested' then 'unknown' else status end, suggest_id = null, suggest_score = null where suggest_id = ?").run(id);
        db.prepare("delete from students where id = ?").run(id);
      });
      syncOptedOut(photoIds);
      engine?.rematchSoon();
      push("students");
      push("faces");
    },

    suggestions: (limit = 40) => {
      const groups = all<{ suggest_id: string; n: number; best: number }>(
        `select f.suggest_id, count(*) n, max(f.suggest_score) best from faces f join photos p on p.id = f.photo_id
         where f.status = 'suggested' and f.suggest_score >= ${SHOW_FROM} and p.missing = 0 group by f.suggest_id order by n desc limit ?`,
        limit,
      );
      return groups.map((g) => ({
        student: one("select * from students where id = ?", g.suggest_id),
        faces: all(`select f.id, f.photo_id, f.suggest_score from faces f join photos p on p.id = f.photo_id where f.status = 'suggested' and f.suggest_score >= ${SHOW_FROM} and f.suggest_id = ? and p.missing = 0 order by f.suggest_score desc limit 60`, g.suggest_id),
        n: g.n,
      }));
    },
    people: (f: { className?: string; kind?: string; left?: boolean } = {}) => people(f),
    person: (id: string) => person(id),
    setMainFace: (studentId: string, faceId: number | null) => db.prepare("update students set main_face = ? where id = ?").run(faceId, studentId),
    isThis: (studentIds?: string[]) => isThisQueue(studentIds),
    unknownGroups: () => (engine?.unknownGroups() ?? []).map((ids) => ({ ids, photos: [...new Set(faceRowsFor(ids).map((f) => f.photo_id))].length })),
    confirmFaces: (ids: number[], studentId: string) => confirmFaces(ids, studentId),
    faceGuesses: (faceId: number) =>
      (engine?.guesses(faceId) ?? []).map((g) => ({ ...g, student: one("select id, name_en, name_ar, class_name, kind, portrait, can_post from students where id = ?", g.studentId) })).filter((g) => g.student),
    rejectFaces: (ids: number[]) => rejectFaces(ids),
    hideFaces: (ids: number[]) => hideFaces(ids),
    tagPhotos: (ids: number[], studentId: string) => tagPhotos(ids, studentId),
    untagPhotos: (ids: number[], studentId: string) => {
      const faces = all<{ id: number }>(`select id from faces where photo_id in (${marks(ids.length)}) and student_id = ? and status in ('confirmed', 'manual', 'suggested')`, ...ids, studentId).map((f) => f.id);
      if (faces.length) rejectFaces(faces);
    },
    rescanFaces: () => {
      db.prepare("update photos set faces_scanned = 0 where faces_scanned = -1").run();
      engine?.queueFaceScan();
      engine?.rematch();
    },
    periods: () => all("select distinct year, term from photos where year is not null and missing = 0 order by year desc, term desc"),

    newPost: (ids: number[]) => newPost(ids),
    sendNow: async (file: string) => { if (!sync) throw new Error("not-signed-in"); await sync.sendNow(file); },
    forgetGoneWebCopies: (ids: number[]) => forgetGoneWebCopies(ids),
    cancelPost: () => {
      postCancelled = true;
      lastMessage = "";
      push();
    },
    app: (action: string, payload?: Record<string, unknown>) => appApi(action, payload ?? {}),
    serverSummary: async () => {
      const sb = client();
      const s = settings.get();
      if (!sb || !s.schoolId) return null;
      return summary(sb, s.schoolId).catch(() => null);
    },
    undo: () => undo(),
    updateBackups: () => updateBackups(),
    restoreBackup: (name: string) => restoreBackup(name),
    history: () => all("select id, at, action, detail, undo is not null as can_undo from history order by id desc limit 200"),
    search: (q: string) => search(q),
    showFile: (file: string) => shell.showItemInFolder(file),
    ...features,
  };

  // Answers that are long lists of plain rows (numbers, text, nothing else).
  const TEXT_ANSWERS = new Set(["photos"]);
  ipcMain.handle("call", async (_e, name: string, ...args: unknown[]) => {
    // Only the app's own functions: never anything inherited, like "constructor".
    const fn = typeof name === "string" && Object.hasOwn(api, name) ? api[name] : null;
    if (typeof fn !== "function") return { ok: false, error: "unknown" };
    // Read-only and blocked (0.13): the main side refuses, whatever the window shows.
    const now = libraryLocked && libState() !== "none" && libState() !== "blocked" ? "blocked" : libState();
    if (!allowed(name, now)) return { ok: false, error: now === "read_only" ? "read-only" : "locked" };
    // Let answers already worked out go back to the window first: most
    // questions are answered in one go on this thread, so without this
    // pause a quick answer (the photos) waits behind slower questions asked
    // just after it (the albums) before the window sees it.
    await new Promise((r) => setImmediate(r));
    try {
      busy.set(`window asked: ${name}`);
      const value = await busy.time(() => `window asked: ${name}`, () => fn(...(args as never[])));
      // A long list of photos goes to the window as one piece of text: 8,000
      // rows as separate objects took ten times longer to pass across.
      if (TEXT_ANSWERS.has(name) && Array.isArray(value) && value.length > 200) return { ok: true, text: JSON.stringify(value) };
      return { ok: true, value };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "error" };
    }
  });

  app.setLoginItemSettings({ openAtLogin: settings.get().openAtLogin, args: ["--hidden"] });
  if (!settings.get().supabaseUrl) await connect(settings.get().server || DEFAULT_SERVER).catch(() => {});
  createMenu();
  createWindow();
  createTray();
  if (process.argv.includes("--hidden")) win?.hide();
  await restart();
  startAura();
  setTimeout(() => void checkLicence(), 3000);
  timers.push(setInterval(() => void checkLicence(), CHECK_EVERY_MS));
  timers.push(setInterval(() => push(), 3000));
  timers.push(setInterval(() => checkWebUploads(), 60_000));
  timers.push(setInterval(() => void sendErrors(), 10 * 60_000));
  // The library drive unplugged and plugged back in: start reading it again,
  // so its photos are back and new ones are noticed (B-63).
  let libThere = !!settings.get().library && existsSync(settings.get().library!);
  timers.push(
    setInterval(() => {
      const there = !!settings.get().library && existsSync(settings.get().library!);
      if (there === libThere) return;
      libThere = there;
      log(`library drive ${there ? "back" : "gone"}`);
      void restart().then(() => push("all"));
    }, 4000),
  );
  // Photos without their backup copy (the drive was away, or it was just
  // chosen) are copied when it's there.
  timers.push(setInterval(() => void backupNow().catch((e) => log(`backup: ${e}`)), 15 * 60_000));
  setTimeout(() => void sendErrors(), 20_000);
  setTimeout(() => checkWebUploads(), 8000);

  setTimeout(() => checkUpdate(), 5000);
  timers.push(setInterval(() => checkUpdate(), 6 * 3600_000));
  startAutoUpdate();
});

app.on("before-quit", () => {
  quitting = true;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = null;
  timers.forEach((t) => clearInterval(t));
  timers = [];
  stopImports();
});
app.on("window-all-closed", () => {
  // Stay in the menu bar.
});
