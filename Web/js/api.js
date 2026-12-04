// The bridge to the remote tracker's API, as the desktop GUI's cli.py is to the CLI: every read and write is one
// tracker command line sent to the server (the reads with --json), as the logged-in user. Also the login itself:
// the user and key, kept in this browser (remembered) or in this tab only, and the project they open.

export const TYPES = ["spec", "feature", "bug", "debt", "problem"];
export const STATUSES = ["draft", "open", "doing", "postponed", "done", "dropped"];
export const CLOSED = ["done", "dropped"];

// Whether an item can hold a rank, the CLI's rule: open/doing, or a spec, draft or open.
export function rankable(item) {
  return ["open", "doing"].includes(item.status) || (item.type === "spec" && item.status === "draft");
}

// The CLI refused (its one-line message), or the server could not be reached.
export class CliError extends Error {}

// The key is no longer good (changed or removed on the server): the page asks for a login again.
export class LoginNeeded extends CliError {}

const STORE_KEY = "tracker.login";

// The login: where it is kept (remembered: this browser's local storage; else this tab's session storage).
// The email is only for the user's Gravatar picture: it is kept with the login and never sent to the server.
export const session = {
  // keyCanWrite: whether the server lets this key write. canWrite: whether this page may write, which also needs the
  // browser's own read-only switch off (READ_ONLY_KEY: kept until switched off; the server is not told).
  user: null, key: null, email: "", project: null, keyCanWrite: false,
  READ_ONLY_KEY: "tracker.readOnly",
  get readOnlyHere() { return localStorage.getItem(this.READ_ONLY_KEY) === "true"; },
  set readOnlyHere(on) { localStorage.setItem(this.READ_ONLY_KEY, String(on)); },
  get canWrite() { return this.keyCanWrite && !this.readOnlyHere; },

  load() {
    const saved = localStorage.getItem(STORE_KEY) ?? sessionStorage.getItem(STORE_KEY);
    if (!saved) return false;
    ({ user: this.user, key: this.key, email: this.email = "" } = JSON.parse(saved));
    return Boolean(this.user && this.key);
  },

  save(user, key, email, remember) {
    localStorage.removeItem(STORE_KEY);
    sessionStorage.removeItem(STORE_KEY);
    Object.assign(this, { user, key, email });
    (remember ? localStorage : sessionStorage).setItem(STORE_KEY, JSON.stringify({ user, key, email }));
  },

  forget() {
    localStorage.removeItem(STORE_KEY);
    sessionStorage.removeItem(STORE_KEY);
    this.user = this.key = this.project = null;
    this.email = "";
  },
};

// How long a request may go unanswered before the page says so, instead of waiting for ever (a command's run is cut at
// 30 s by the server); a file (the database, the export) gets longer.
const TIMEOUT_S = 60, FILE_TIMEOUT_S = 600;

// One POST to the API with the session's key; the reply's JSON, or the raw response for a file (`raw`).
async function post(endpoint, args, { stdin = null, raw = false } = {}) {
  const seconds = raw ? FILE_TIMEOUT_S : TIMEOUT_S, controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), seconds * 1000);
  try {
    return await send(endpoint, args, stdin, raw, controller.signal, seconds);
  } finally {
    clearTimeout(timer);
  }
}

async function send(endpoint, args, stdin, raw, signal, seconds) {
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${session.key}` },
      body: JSON.stringify({ args: ["--user", session.user, ...args.map(String)], stdin }),
      signal,
    });
  } catch (error) {
    throw new CliError(signal.aborted ? `the tracker server did not answer in ${seconds} s`
      : `cannot reach the tracker server (${error.message})`);
  }
  if (response.status === 401) throw new LoginNeeded("not allowed: log in again");
  const type = response.headers.get("Content-Type") ?? "";
  if (raw && !type.includes("json")) return response;
  let reply;
  try {
    reply = await response.json();
  } catch {
    throw new CliError(`unexpected answer from the tracker server (HTTP ${response.status})`);
  }
  if (endpoint === "/whoami") return reply;
  if (reply.exit_code !== 0) throw new CliError((reply.stderr || "unknown error").trim().replace(/^track: /, ""));
  return reply.stdout;
}

// Who the session is on the server: its user as the server spells it and its project (and the key checked).
export async function whoAmI() {
  const who = await post("/whoami", ["whoami"]);
  session.user = who.user;
  session.project = who.project;
  session.keyCanWrite = Boolean(who.write);
  return who;
}

// A date and time for a file name: 20261204_153012, local time.
export function fileStamp(date = new Date()) {
  const two = n => String(n).padStart(2, "0");
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}_`
    + `${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

// Save a reply (or a Blob) as a file in the browser's downloads.
export async function saveFile(response, name) {
  const url = URL.createObjectURL(response instanceof Blob ? response : await response.blob());
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// The tracker's commands, one method each, as the desktop GUI's Tracker class has them.
export const tracker = {
  run: (...args) => post("/track", args),
  // A command whose last argument is a text sent as its input (`--file -`): any text arrives whole, even one that
  // starts with a dash.
  runWithText: (text, ...args) => post("/track", [...args, "--file", "-"], { stdin: text }),
  query: async (...args) => JSON.parse(await post("/track", ["--json", ...args])),

  // --- reads ---
  list: (deleted = false) => tracker.query("list", deleted ? "--deleted" : "--all"),
  // The ids of the items matching a search, by the CLI's rule (same scope as `list`).
  async searchIds(query, deleted = false) {
    const rows = await tracker.query("list", deleted ? "--deleted" : "--all", "--search", query);
    return new Set(rows.map(row => row.item_id));
  },
  // The ids of the live items with an unanswered question (`questions`).
  async openQuestionIds() {
    return new Set((await tracker.query("questions")).map(row => row.item_id));
  },
  // One item, with its texts' references expanded (`expanded_body`, each note's `expanded_text`); `deletedNotes`: its
  // deleted notes too, flagged.
  show(itemId, { version = null, deleted = false, deletedNotes = false } = {}) {
    const args = ["show", itemId, "--expand"];
    if (version !== null) args.push("--version", version);
    if (deleted) args.push("--deleted");
    if (deletedNotes) args.push("--deleted-notes");
    return tracker.query(...args);
  },
  history: itemId => tracker.query("history", itemId),
  refs: itemId => tracker.query("refs", itemId),
  report: async () => JSON.parse(await tracker.run("report")),

  // --- writes ---
  async add({ type, title, subject = "", status = "open", body = "", rank = null }) {
    const args = ["add", type, title, "--status", status];
    if (subject) args.push("--subject", subject);
    if (body) args.push("--body", body);
    if (rank) args.push("--rank", rank);
    return Number((await tracker.run(...args)).trim().replace(/^#/, ""));
  },
  // Several fields in one version; `ifVersion`: refused (nothing written) unless the item is still at that version.
  set: (itemId, fields, ifVersion = null) => tracker.run("set", itemId, ...Object.entries(fields).map(([k, v]) => `${k}=${v}`),
    ...(ifVersion !== null ? ["--if-version", ifVersion] : [])),
  note: (itemId, text) => tracker.runWithText(text, "note", itemId),
  editNote: (noteId, text) => tracker.runWithText(text, "edit-note", noteId),
  deleteNote: noteId => tracker.run("delete-note", noteId),
  restoreNote: noteId => tracker.run("restore-note", noteId),
  delete: itemId => tracker.run("delete", itemId),
  restore: itemId => tracker.run("restore", itemId),
  rank: (itemId, position) => tracker.run("rank", itemId, position),
  // Every item as markdown files: the server's export, saved as a zip in the browser's downloads.
  async export() {
    const response = await post("/export", ["export"], { raw: true });
    await saveFile(response, `tracker_export_${session.project}_${fileStamp()}.zip`);
  },
  // The project's own icon (SVG text), asked with the key like any request: never in an address.
  async favicon() {
    const response = await post("/favicon", ["favicon"], { raw: true });
    if (!(response instanceof Response)) throw new CliError("the server sent no icon");
    return response.text();
  },
  // The project's database file, as the server has it, saved in the browser's downloads.
  async download() {
    const response = await post("/download", ["download"], { raw: true });
    if (!(response instanceof Response)) throw new CliError("the server sent no database");
    await saveFile(response, `tracker_${session.project}_${fileStamp()}.db`);
  },
};
