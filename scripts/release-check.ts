/**
 * Looks for keys, personal details, and the texts and files that a folder of rules forbids.
 *
 *   node scripts/release-check.ts                   every file version, commit and tag on every ref of origin
 *   node scripts/release-check.ts --repo <url|path> the same for another copy
 *   node scripts/release-check.ts --history <commit> everything reachable from it, from this clone
 *   node scripts/release-check.ts --dir <folder>    the files in a folder, such as a finished build
 *   node scripts/release-check.ts --range A..B      only what those commits add, from this clone
 *
 * PRIVATE_WORDS holds real names, employers and so on, separated by commas or new lines. They are
 * matched in many spellings and never printed. Do not write them into this repo. Only --range runs without them.
 * The rules are lists of patterns in the folder RULES (default: scripts/private); without that folder there are none.
 * What a commit message must not say is in messages.txt, for every copy of this repository.
 * Exit code: 0 clean, 1 findings, 2 could not check.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { unzipSync } from "fflate";

export interface Finding {
  rule: string;
  where: string;
  /** Never the full secret. */
  excerpt: string;
}

/**
 * Files that must ship unmodified although they name their authors' public address, by SHA-256.
 * Only the email rule is lifted, and only for exactly these bytes.
 */
const MAY_CONTAIN_EMAIL = new Set([
  // SIL Open Font License of Overused Grotesk, as in @fontsource/overused-grotesk 6.0.0
  "d0d5c02c3c1308d41896a779f4bc7f38f742dc8aff9d17c82136b6f26efb69e4",
  // SIL Open Font License of Hind, which names the Indian Type Foundry's address
  "f62ef357d3a1c3d27edd35a6e1ba350e8a8d13499797964eeadefbf0b3b15d1f",
]);

/** The one public name of the owner, and its no-reply address. */
const USERNAME = /(?<![A-Za-z0-9])saurabhmalani1994(?![A-Za-z0-9])/g;
const OWN_ADDRESS = /(?<![A-Za-z0-9.+-])(?:\d+\+)?saurabhmalani1994@users\.noreply\.github\.com(?![A-Za-z0-9.-])/g;
const IDENTITY = /^(saurabhmalani1994 <(\d+\+)?saurabhmalani1994@users\.noreply\.github\.com>|GitHub <noreply@github\.com>)$/;

const RULES = process.env.RULES || fileURLToPath(new URL("private", import.meta.url));
const patterns = (file: string, flags: string, folder = RULES) => {
  if (folder === RULES && !process.env.RULES && !existsSync(RULES)) return [];
  const list = readFileSync(join(folder, file), "utf8").split("\n").filter(Boolean);
  if (!list.length) throw new Error(`${file} is empty`);
  return list.map((line) => new RegExp(line, flags));
};
export const FORBIDDEN = patterns("attribution.txt", "giu");
export const IN_MESSAGES = patterns("messages.txt", "gimu", fileURLToPath(new URL(".", import.meta.url)));
export const LINKS = patterns("links.txt", "g");
/** Working notes and the rules themselves: they may name what is forbidden, but must not be in any version of the public repository. */
const PRIVATE_FILES = patterns("files.txt", "u");
const isPrivateFile = (path: string) => PRIVATE_FILES.some((p) => p.test(path));

// Every repeat has a limit, or one long line of random text would take minutes.
const EMAIL = /[A-Za-z0-9][A-Za-z0-9._%+-]{0,63}@(?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,}(?![\w.]*\()/g;
const SPELLED_EMAIL = /[A-Za-z0-9][\w.+-]{1,63}\s?[[({<]\s?at\s?[\])}>]\s?[\w-]{2,63}\s?(?:\.|[[({<]\s?dot\s?[\])}>])\s?[a-z]{2,10}\b/gi;
const HARMLESS_EMAIL =
  /^(?:noreply|git)@github\.com$|@(?:[\w-]+\.)*(?:example|test|invalid|localhost)(?:\.(?:com|org|net))?$|\.(?:png|jpe?g|svg|webp|gif|ico|css|m?[jt]sx?|json|tgz|pb)$/i;

/** Keys that are recognisable by themselves. */
export const KEYS: [name: string, pattern: RegExp][] = [
  ["private key", /-----BEGIN (?:[A-Z0-9]+ ){0,4}PRIVATE KEY(?: BLOCK)?-----/g],
  ["AWS key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ["GitHub token", /\bgh[pousr]_[0-9A-Za-z_]{30,}|\bgithub_pat_[0-9A-Za-z_]{30,}/g],
  ["GitLab token", /\bgl(?:pat|dt|rt|cbt|ptt|soat)-[0-9A-Za-z_-]{16,}/g],
  ["Google key", /\bAIza[0-9A-Za-z_-]{35}|\bya29\.[0-9A-Za-z_-]{20,}|\bGOCSPX-[0-9A-Za-z_-]{20,}/g],
  ["Slack token", /\bxox[abeoprs]-[0-9A-Za-z-]{10,}|\bxapp-[0-9A-Za-z-]{10,}/g],
  ["webhook address", /hooks\.slack\.com\/(?:services|workflows|triggers)\/[\w/-]{10,}|discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]{10,}/g],
  ["Stripe key", /\b(?:[sr]k|pk)_(?:live|test)_[0-9A-Za-z]{16,}|\bwhsec_[0-9A-Za-z+/=]{16,}/g],
  ["SendGrid key", /\bSG\.[\w-]{16,}\.[\w-]{16,}/g],
  ["AI service key", /\bsk-[0-9A-Za-z_-]{20,}/g],
  ["npm token", /\bnpm_[0-9A-Za-z]{36}\b/g],
  ["signed token", /\beyJ[0-9A-Za-z_-]{10,}\.eyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}/g],
  ["password in URL", /\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s/:@"'`<>${}]{1,100}:[^\s/@"'`<>${}]{3,200}@[\w.-]+/gi],
];

const SECRET_NAME = "(?:account|api|access|auth|client|secret|private|deploy|developer|bearer|worker|cloudflare|lta|datamall|mta|njt|cf|signing|encryption)[\\w-]{0,24}(?:key|token|secret)|(?:secret|token|accountkey|apikey|api_key)|\\w{1,40}_key";
const PASSWORD_NAME = "\\w{0,40}(?:password|passwd|passphrase)";
/** `= "x"`, `: "x"`, `("x")`, ` "x"`, `: string = "x"`, `: >-` and the value on the next line. */
const TO_VALUE = "(?!\\w)[\"'`\\])]{0,3}(?::\\s{0,4}[A-Za-z]{1,20}\\s{0,4}=|\\s{0,4}(?:=>|[:=,(]))?\\s{0,4}(?:[|>][+-]?(?=[ \\t]*\\n))?\\s{0,40}(?:JSON\\.stringify\\(\\s{0,4})?";
/** Values that look random. */
const ASSIGNED = new RegExp(`(?<![\\w-])([\\w-]{0,40}?(?:${SECRET_NAME}))${TO_VALUE}["'\`]?([A-Za-z0-9+/_=.~-]{12,})`, "gi");
/** Passwords can be simple words, so any quoted value counts, or any value in a settings file. */
const PASSWORD = new RegExp(`(?<!\\w)(${PASSWORD_NAME})${TO_VALUE}["'\`]([^"'\`\\s$<>{}]{3,100})["'\`]`, "gi");
const PASSWORD_SETTING = /^[ \t]*(?:export[ \t]+|-[ \t]+)?([A-Za-z_.]{0,40}(?:PASSWORD|passwd|passphrase))[ \t]*[=:][ \t]*([^\s"'`$<>{}()[\],;|]{3,100})[ \t]*$/gim;
/** {"name": "API_KEY", "value": "..."}, and the same in YAML */
const PAIR = new RegExp(`\\b(?:name|key|id)["']?\\s{0,9}:\\s{0,9}["']?([\\w.-]{0,40}(?:key|token|secret|password)[\\w-]{0,20})["']?\\s{0,9}[,\\n]\\s{0,40}["']?value["']?\\s{0,9}:\\s{0,9}["']?([^"'\\s]{3,})`, "gi");
const HEADER = /\b(Bearer|Basic)\s+([A-Za-z0-9+/_=.~-]{12,})/g;
const IN_QUERY = /[?&]((?:api|access|auth|account)?_?-?(?:key|token|secret|password|pwd|sig|signature))=([^&\s"'`<>${}#]{6,})/gi;
/** Values in documentation and tests that are nobody's password. */
const PLACEHOLDER = /^(?:secret|password|android|string|undefined|null|true|false|unknown|optional|required|\.+|\*+|x+)$/i;
const SECRET_FILE = new RegExp(
  `(?:^|/)(?:${[
    "\\.env(?:\\.(?!example$)[^/]*)?", "\\.envrc", "\\.dev\\.vars[^/]*", "\\.wrangler/.*", "\\.npmrc", "\\.netrc", "_netrc", "\\.pypirc", "\\.pgpass", "\\.my\\.cnf", "\\.htpassw[d]",
    "\\.git-credentials", "\\.s3cfg", "\\.vault-token", "\\.aws/.*", "\\.ssh/.*", "\\.gnupg/.*", "\\.docker/config\\.json", "\\.kube/config", "kubeconfig",
    "id_(?:rsa|dsa|ecdsa|ed25519)[^/]*", "[^/]+\\.(?:pem|p12|pfx|p8|key|jks|keystore|bks|ppk|kdbx?|gpg|asc|ovpn|mobileprovision|tfstate|tfvars)",
    "(?:keystore|key|signing|local|secrets?|credentials?)\\.properties", "google-services\\.json", "GoogleService-Info\\.plist",
    "[^/]*(?:credentials?|service[-_]?account|client_secret)[^/]*\\.(?:json|ya?ml|csv|xml)", "credentials?", "secrets?\\.(?:json|ya?ml|toml|env|txt|ini)", "terraform\\.tfstate[^/]*",
  ].join("|")})$`, "i");
/** Formats whose contents are packed, by their first bytes. */
const PACKED: [name: string, offset: number, bytes: string][] = [
  ["7z", 0, "7z\xbc\xaf\x27\x1c"], ["rar", 0, "Rar!\x1a\x07"], ["xz", 0, "\xfd7zXZ\x00"], ["bzip2", 0, "BZh"], ["zstd", 0, "\x28\xb5\x2f\xfd"], ["lz4", 0, "\x04\x22\x4d\x18"],
  ["Java keystore", 0, "\xfe\xed\xfe\xed"], ["disk image", 0x8001, "CD001"], ["cabinet", 0, "MSCF"],
];

const hide = (s: string) => `${s.slice(0, 4)}… (${s.length} characters)`;
const looksRandom = (v: string) => /\d/.test(v) && /[A-Za-z]/.test(v) && !/^[a-z]+(?:[.-][a-z]+)*\d?$/i.test(v) && !/^v\d+\//.test(v) && !/^(?:process|import|env|secrets|vars)\./.test(v);

/** Bytes to text without losing any, so ASCII secrets inside binary files are found too. */
function decode(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString("utf16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return Buffer.from(bytes.subarray(0, bytes.length & ~1)).swap16().toString("utf16le");
  if (!bytes.includes(0)) return bytes.toString("utf8");
  const text = bytes.toString("latin1");
  // Without its zeros, UTF-16 that does not say what it is reads as plain text.
  return `${text}\n${text.replaceAll("\0", "")}`;
}

const character = (code: number, whole: string) => (code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole);
/** Undoes %40, &#64;, &commat; and \u0040. */
const unescape = (text: string) =>
  text
    .replace(/(?:%[0-9a-f]{2})+/gi, (m) => Buffer.from(m.replaceAll("%", ""), "hex").toString("utf8"))
    .replace(/&#(\d{1,7});/g, (m, n: string) => character(Number(n), m))
    .replace(/&#x([0-9a-f]{1,6});|\\u\{([0-9a-f]{1,6})\}|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})/gi, (m, ...codes: (string | undefined)[]) => character(parseInt(codes.slice(0, 4).find(Boolean)!, 16), m))
    .replace(/&commat;/g, "@").replace(/&period;/g, ".");

/** Readable text hidden in base64. */
function unpackBase64(text: string): string {
  const out: string[] = [];
  for (const [candidate] of text.matchAll(/(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{16,}={0,2}/g)) {
    const bytes = Buffer.from(candidate, "base64");
    if (bytes.every((b) => (b >= 0x20 && b < 0x7f) || b === 10 || b === 13 || b === 9)) out.push(bytes.toString("latin1"));
  }
  return out.join("\n");
}

const plain = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const orders = (parts: string[]): string[][] =>
  parts.length < 2 ? [parts] : parts.flatMap((p, i) => orders(parts.filter((_, k) => k !== i)).map((rest) => [p, ...rest]));

/** Finds a name whatever its order, accents, letter case, and what stands between its parts, line breaks and comment marks included. */
export function privateMatcher(word: string): RegExp {
  const parts = plain(word).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!parts.length) throw new Error("PRIVATE_WORDS has an entry without letters or digits");
  const all = (parts.length <= 4 ? orders(parts) : [parts, [...parts].reverse()]).map((p) => p.join("[^\\p{L}\\p{N}]{0,12}"));
  // A short single word would also turn up inside ordinary ones.
  return new RegExp(parts.length === 1 && parts[0]!.length < 5 ? `(?<![\\p{L}\\p{N}])${all[0]}(?![\\p{L}\\p{N}])` : all.join("|"), "u");
}
const withoutUsername = (text: string) => text.replace(OWN_ADDRESS, " ").replace(USERNAME, " ");
const matchers = new Map<string, RegExp>();
const matcher = (word: string) => matchers.get(word) ?? matchers.set(word, privateMatcher(word)).get(word)!;
const isPrivate = (text: string, words: string[]): boolean[] => {
  if (!words.length) return [];
  const versions = [...new Set([text, unescape(text)])].map((t) => plain(withoutUsername(t)));
  return words.map((w) => versions.some((t) => matcher(w).test(t)));
};
/** Where something was found, unless saying so would print a private word. The hash tells places apart. */
const placeOf = (where: string, words: string[]) =>
  isPrivate(where, words).some(Boolean) ? `(name contains a private word, ${createHash("sha256").update(where).digest("hex").slice(0, 7)})` : where;

function scanOnce(text: string, add: (rule: string, excerpt: string) => void, mayNameForbidden: boolean, message: boolean): void {
  for (const [name, pattern] of KEYS) for (const m of text.matchAll(pattern)) add(name, hide(m[0]));
  for (const pattern of [ASSIGNED, HEADER, IN_QUERY]) for (const m of text.matchAll(pattern)) if (looksRandom(m[2]!)) add("possible key", `${m[1]}: ${hide(m[2]!)}`);
  for (const pattern of [PASSWORD, PASSWORD_SETTING]) for (const m of text.matchAll(pattern)) if (!PLACEHOLDER.test(m[2]!)) add("possible password", `${m[1]}: (${m[2]!.length} characters)`);
  for (const m of text.matchAll(PAIR)) if (/password/i.test(m[1]!) ? !PLACEHOLDER.test(m[2]!) : looksRandom(m[2]!)) add("possible key", `${m[1]}: (${m[2]!.length} characters)`);
  for (const pattern of LINKS) for (const m of text.matchAll(pattern)) add("private link", hide(m[0]));
  for (const m of text.replace(OWN_ADDRESS, " ").matchAll(EMAIL)) if (!HARMLESS_EMAIL.test(m[0])) add("email address", `${m[0].slice(0, 2)}…@${m[0].split("@")[1]}`);
  for (const m of text.matchAll(SPELLED_EMAIL)) add("email address", hide(m[0]));
  if (!mayNameForbidden) {
    for (const pattern of message ? [...FORBIDDEN, ...IN_MESSAGES] : FORBIDDEN) for (const m of text.matchAll(pattern)) add("forbidden text", m[0].trim().slice(0, 40));
  }
}

export function scanText(text: string, where: string, privateWords: string[] = [], options: { mayNameForbidden?: boolean; message?: boolean } = {}): Finding[] {
  const found = new Map<string, Finding>();
  const place = placeOf(where, privateWords);
  const add = (rule: string, excerpt: string) => {
    const shown = isPrivate(excerpt, privateWords).some(Boolean) ? "(contains a private word)" : excerpt;
    found.set(`${rule}|${shown}`, { rule, where: place, excerpt: shown });
  };
  const plainer = unescape(text);
  for (const version of new Set([text, plainer, unpackBase64(text)])) scanOnce(version, add, !!options.mayNameForbidden, !!options.message);
  const inBase64 = isPrivate(unpackBase64(text), privateWords);
  isPrivate(text, privateWords).forEach((hit, i) => {
    if (hit || inBase64[i]) add("private word", `PRIVATE_WORDS entry ${i + 1}`);
  });
  return [...found.values()];
}

/** Whether a picture says where it was taken: a GPS entry in its EXIF data, or in XMP text. */
export function hasPosition(bytes: Buffer): boolean {
  if (/(?:exif:)?GPSL(?:atitude|ongitude)\s*[=>]/.test(bytes.toString("latin1"))) return true;
  for (const [mark, little] of [["II*\0", true], ["MM\0*", false]] as const) {
    for (let at = bytes.indexOf(mark, 0, "latin1"); at >= 0; at = bytes.indexOf(mark, at + 4, "latin1")) {
      const u16 = (o: number) => (o + 2 > bytes.length ? 0 : little ? bytes.readUInt16LE(o) : bytes.readUInt16BE(o));
      if (at + 8 > bytes.length) break;
      const directory = at + (little ? bytes.readUInt32LE(at + 4) : bytes.readUInt32BE(at + 4));
      const entries = u16(directory);
      for (let i = 0; i < Math.min(entries, 200); i++) if (u16(directory + 2 + i * 12) === 0x8825) return true;
    }
  }
  return false;
}

export function scanFile(path: string, bytes: Buffer, where: string, privateWords: string[] = []): Finding[] {
  const options = { mayNameForbidden: isPrivateFile(path) };
  const mayMail = MAY_CONTAIN_EMAIL.has(createHash("sha256").update(bytes).digest("hex"));
  const found = scanText(decode(bytes), where, privateWords, options).filter((f) => !(mayMail && f.rule === "email address"));
  found.push(...scanText(path, `${where} (its name)`, privateWords, options));
  const add = (rule: string, excerpt: string) => found.push({ rule, where: placeOf(where, privateWords), excerpt });
  if (SECRET_FILE.test(path)) add("secret file", "this kind of file must not be committed");
  if (/\.(?:jpe?g|png|webp|heic|heif|avif|tiff?|dng)$/i.test(path) && hasPosition(bytes)) add("location in a picture", "remove its metadata");

  const start = bytes.subarray(0, 4).toString("latin1");
  const packed = PACKED.find(([, offset, magic]) => bytes.subarray(offset, offset + magic.length).toString("latin1") === magic);
  if (packed) add("archive", `a ${packed[0]} file cannot be opened to check it`);
  try {
    if (start === "PK\x03\x04") {
      if (bytes[6]! & 1) throw new Error("encrypted");
      for (const [name, content] of Object.entries(unzipSync(bytes))) found.push(...scanFile(name, Buffer.from(content), `${where} > ${name}`, privateWords));
    } else if (start.startsWith("\x1f\x8b")) {
      found.push(...scanFile(path.replace(/\.gz$/, "").replace(/\.tgz$/, ".tar"), gunzipSync(bytes), `${where} > unpacked`, privateWords));
    }
  } catch {
    add("archive", "cannot be opened to check it");
  }
  return found;
}
const git = (dir: string, args: string[], input?: string): Buffer =>
  execFileSync("git", ["-C", dir, "--no-replace-objects", ...args], { input, maxBuffer: 2 ** 31 - 1, stdio: ["pipe", "pipe", "inherit"] });
const lines = (b: Buffer) => b.toString("utf8").split("\n").filter(Boolean);

function* objects(dir: string, ids: string[]): Generator<[id: string, content: Buffer]> {
  for (let i = 0; i < ids.length; i += 200) {
    const batch = ids.slice(i, i + 200);
    const out = git(dir, ["cat-file", "--batch"], batch.join("\n") + "\n");
    let at = 0;
    for (const id of batch) {
      const end = out.indexOf(10, at);
      const [, type, size] = out.toString("latin1", at, end).split(" ");
      if (!size) throw new Error(`object ${id} is ${type}`);
      at = end + 1;
      yield [id, out.subarray(at, at + Number(size))];
      at += Number(size) + 1;
    }
  }
}

/** Header fields and message of a commit or tag, as stored. */
function scanObject(content: Buffer, where: string, privateWords: string[]): Finding[] {
  const text = decode(content);
  const split = text.indexOf("\n\n");
  const header = split < 0 ? text : text.slice(0, split);
  const found: Finding[] = [];
  const rest: string[] = [];
  for (const line of header.split("\n")) {
    const who = /^(author|committer|tagger) (.*>) -?\d+ [+-]\d+$/.exec(line);
    if (!who) rest.push(line);
    else if (!IDENTITY.test(who[2]!)) found.push({ rule: "identity", where, excerpt: `${who[1]} is not the project identity` });
  }
  const message = `${rest.join("\n")}\n${split < 0 ? "" : text.slice(split)}`;
  return [...found, ...scanText(message, where, privateWords, { message: true })];
}

export interface Report {
  findings: Finding[];
  commits: number;
  files: number;
  refs: string[];
}

/** `range` limits the scan to what those commits add, `history` to what one commit contains and follows. Without them every ref is read. */
export function scanRepo(dir: string, options: { range?: string; history?: string; privateWords?: string[] } = {}): Report {
  const { range, history, privateWords = [] } = options;
  const start = range ?? history;
  const commits = lines(git(dir, ["rev-list", ...(start ? [start] : ["--all"]), "--"]));
  if (!commits.length) throw new Error(start ? `no commits in ${start}; is it the right way round?` : "no commits found");
  const findings: Finding[] = [];
  const refs: string[] = [];

  if (!start) {
    const tags: string[] = [];
    for (const line of lines(git(dir, ["for-each-ref", "--format=%(objecttype) %(objectname) %(*objecttype) %(refname)"]))) {
      const [type, id, target, ref] = line.split(" ") as [string, string, string, string];
      refs.push(placeOf(ref, privateWords));
      findings.push(...scanText(ref, `ref ${ref}`, privateWords));
      if (type === "tag") tags.push(id);
      if (type !== "commit" && target !== "commit") findings.push({ rule: "unusual ref", where: placeOf(ref, privateWords), excerpt: `points at a ${target || type}, which was not read` });
    }
    for (const [id, content] of objects(dir, tags)) findings.push(...scanObject(content, `tag ${id.slice(0, 7)}`, privateWords));
  }
  for (const [id, content] of objects(dir, commits)) findings.push(...scanObject(content, `commit ${id.slice(0, 7)}`, privateWords));

  // Every (content, path) pair, because the same content can sit at an allowed and a forbidden path.
  const filesOf = (commit: string) =>
    git(dir, ["ls-tree", "-r", "-z", "--full-tree", commit]).toString("utf8").split("\0").filter(Boolean)
      .filter((entry) => entry.split(" ")[1] === "blob").map((entry) => entry.split(" ").slice(2).join(" "));
  const known = new Set<string>();
  if (range) {
    const inside = new Set(commits);
    const parents = new Set(commits.flatMap((c) => lines(git(dir, ["rev-parse", `${c}^@`]))).filter((p) => !inside.has(p)));
    for (const parent of parents) for (const file of filesOf(parent)) known.add(file);
  }
  const paths = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const commit of commits) {
    for (const file of filesOf(commit)) {
      if (known.has(file) || seen.has(file)) continue;
      seen.add(file);
      const tab = file.indexOf("\t");
      const id = file.slice(0, tab);
      paths.set(id, [...(paths.get(id) ?? []), file.slice(tab + 1)]);
    }
  }
  for (const [id, content] of objects(dir, [...paths.keys()])) {
    for (const path of paths.get(id)!) {
      findings.push(...scanFile(path, content, `${path} in ${id.slice(0, 7)}`, privateWords));
      if (!range && isPrivateFile(path)) findings.push({ rule: "private document", where: `${path} in ${id.slice(0, 7)}`, excerpt: "working notes stay out of the public repository" });
    }
  }
  return { findings, commits: commits.length, files: seen.size, refs };
}

/** Every file in a folder, such as a finished web build. */
export function scanFolder(dir: string, privateWords: string[] = []): { findings: Finding[]; files: number } {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory());
  if (!files.length) throw new Error("the folder is empty");
  const findings = files.flatMap((e) => {
    const path = relative(dir, join(e.parentPath, e.name)).replaceAll("\\", "/");
    if (!e.isFile()) return [{ rule: "unusual file", where: placeOf(path, privateWords), excerpt: "not a plain file, so it was not read" }];
    return scanFile(path, readFileSync(join(dir, path)), path, privateWords);
  });
  return { findings, files: files.length };
}

function main(args: string[]): number {
  const given = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const [name, value] = [args[i]!, args[i + 1]];
    if (!["--range", "--repo", "--dir", "--history"].includes(name)) throw new Error(`unknown argument ${name}`);
    if (!value) throw new Error(`${name} needs a value`);
    given.set(name, value);
  }
  if (given.size > 1) throw new Error("use only one of --range, --history, --repo and --dir");
  const range = given.get("--range");
  const history = given.get("--history");
  const folder = given.get("--dir");
  const privateWords = (process.env.PRIVATE_WORDS ?? "").split(/[,\n]/).map((w) => w.trim()).filter(Boolean);
  if (!privateWords.length && !range) throw new Error("set PRIVATE_WORDS to the names that must not appear, separated by commas");

  let findings: Finding[];
  let read: string;
  if (folder) {
    const report = scanFolder(folder, privateWords);
    findings = report.findings;
    read = `${report.files} files`;
  } else {
    let report: Report;
    if (range || history) report = scanRepo(".", { range, history, privateWords });
    else {
      // A mirror holds exactly what the server offers: all branches, tags, notes and pull request refs.
      const dir = mkdtempSync(join(tmpdir(), "release-check-"));
      try {
        const repo = given.get("--repo") ?? execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).trim();
        execFileSync("git", ["clone", "--quiet", "--mirror", repo, dir], { stdio: "inherit" });
        report = scanRepo(dir, { privateWords });
      } finally {
        try {
          // Git makes some of these files read-only, which can keep Windows from deleting them.
          for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) if (e.isFile()) chmodSync(join(e.parentPath, e.name), 0o600);
          rmSync(dir, { recursive: true, force: true });
        } catch {
          // The result counts all the same.
          console.log(`Delete this folder yourself, it could not be removed: ${dir}`);
        }
      }
      console.log(`Refs: ${report.refs.join(", ")}`);
    }
    findings = report.findings;
    read = `${report.commits} commits and ${report.files} file versions`;
  }

  const groups = new Set(findings.map((f) => `${f.rule} | ${f.where} | ${f.excerpt}`));
  for (const text of [...groups].sort()) console.log(`FOUND ${text}`);
  console.log(`Read ${read}: ${groups.size ? `${groups.size} problems` : "clean"}.`);
  if (!privateWords.length) console.log("PRIVATE_WORDS is not set, so real names were not looked for.");
  if (!given.size || given.has("--repo")) console.log("Not covered: issue and pull request text, Actions logs, text inside pictures and fonts, and old commits GitHub still serves by hash after a force push.");
  return groups.size ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`Could not check: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 2;
  }
}
