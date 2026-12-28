import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync, zipSync } from "fflate";
import { KEYS, hasPosition, scanFile, scanFolder, scanRepo, scanText } from "../release-check.ts";
import { ME, commit, git, put, repo, tempDir } from "./repo.ts";

// Samples are put together at run time so that this file passes the check itself.
const j = (...parts: string[]) => parts.join("");
const body = "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
const GITHUB_TOKEN = j("gh", "p_", body);
const PERSON = j("jane.doe", "@", "company.com");
const rules = (text: string) => [...new Set(scanText(text, "x").map((f) => f.rule))];

test("knows every kind of key", () => {
  const samples: Record<string, string[]> = {
    "private key": [j("-----BEGIN RSA PRIV", "ATE KEY-----"), j("-----BEGIN PRIV", "ATE KEY-----"), j("-----BEGIN OPENSSH PRIV", "ATE KEY-----"), j("-----BEGIN PGP PRIV", "ATE KEY BLOCK-----")],
    "AWS key": [j("AK", "IA", "ABCDEFGHIJKLMNOP"), j("AS", "IA", "ABCDEFGHIJKLMNOP")],
    "GitHub token": [GITHUB_TOKEN, j("gh", "s_", body), j("github", "_pat_", body)],
    "GitLab token": [j("gl", "pat-", body), j("gl", "dt-", body)],
    "Google key": [j("AI", "za", body.slice(1)), j("ya", "29.", body), j("GOC", "SPX-", body)],
    "Slack token": [j("xo", "xb-", body), j("xa", "pp-", body)],
    "webhook address": [j("https://hooks.slack", ".com/services/T0000/B0000/", body), j("https://discord", ".com/api/webhooks/12345/", body)],
    "Stripe key": [j("sk", "_live_", body), j("rk", "_live_", body), j("pk", "_test_", body), j("wh", "sec_", body)],
    "SendGrid key": [j("SG", ".", body, ".", body)],
    "AI service key": [j("sk", "-proj-", body)],
    "npm token": [j("np", "m_", body)],
    "signed token": [j("ey", "J", body, ".ey", "J", body, ".", body)],
    "password in URL": [j("https://user:", "hunter22", "@host.example/x")],
  };
  assert.deepEqual(Object.keys(samples), KEYS.map(([name]) => name));
  for (const [rule, texts] of Object.entries(samples)) for (const text of texts) assert.ok(rules(`x = "${text}"`).includes(rule), `${rule}: ${text.slice(0, 8)}`);
});

test("finds keys and passwords by the name they are given", () => {
  const value = j("Ab3dEf6h", "Ij9lMn2p");
  for (const text of [
    `headers: { AccountKey: "${value}==" }`, `LTA_ACCOUNT_KEY=${value}`, `const apiToken: string = "${value}";`, `secret = \`${value}\``,
    `  api_key: >-\n    ${value}`, `client_secret:\n  ${value}`, `setAccessToken("${value}")`, `"deploy-key" => "${value}"`,
    `[{"name": "LTA_ACCOUNT_KEY", "value": "${value}"}]`, `Authorization: Bearer ${value}`, `Authorization: Basic ${value}`,
    `https://api.host.example/x?key=${value}`, `https://api.host.example/x?a=1&sig=${value}`,
  ]) assert.ok(rules(text).includes("possible key"), text);
  for (const name of ["aws_secret_access_key", "VITE_NJT_KEY", "MY_LTA_KEY", "myPrivateKey", "ANDROID_SIGNING_KEY", "VITE_MAPS_KEY", "next-public-api-key", "datamallKey", "mtaKey", "developerKey"]) {
    for (const text of [`${name}=${value}`, `"${name}": "${value}"`, `{${name}:"${value}"}`]) assert.ok(rules(text).includes("possible key"), text);
  }
  for (const text of [`- name: VITE_LTA_KEY\n  value: ${value}`, `- name: "VITE_LTA_KEY"\n  value: "${value}"`, `"import.meta.env.VITE_LTA_KEY": JSON.stringify("${value}")`]) assert.ok(rules(text).includes("possible key"), text);
  const word = j("sun", "shine");
  const NAME = "password";
  for (const text of [
    `storePassword "${word}"`, `keyPassword = '${word}'`, `storePassword("${word}")`, `NJT_PASSWORD=${word}`, `export NJT_PASSWORD=${word}`, `  passw${"d"}: ${word}`,
    `{"${NAME}": "${word}"}`, `const dbPassword: string = "${word}"`,
  ]) assert.ok(rules(text).includes("possible password"), text);
  assert.ok(rules(`{"name": "NJT_${NAME}", "value": "${word}"}`).includes("possible key"));
});

test("finds emails and keys, also when encoded", () => {
  for (const text of [
    PERSON, PERSON.replace("@", "%40"), PERSON.replace("@", "&#64;"), PERSON.replace("@", "&#x40;"), PERSON.replace("@", "&commat;"), PERSON.replace("@", "\\u0040"),
    PERSON.replace("@", " [at] ").replace(".com", " [dot] com"), Buffer.from(`to ${PERSON}`).toString("base64"),
    j("12+some-one", "@users.noreply.", "github.com"), j("x", ME.email), j(ME.email, ".uk"),
  ]) assert.deepEqual(rules(`mail ${text} now`), ["email address"], text);
  assert.ok(rules(Buffer.from(`key ${GITHUB_TOKEN}`).toString("base64")).includes("GitHub token"));
});

test("finds a private word however it is written, and says nothing about ordinary words", () => {
  const found = (text: string, ...words: string[]) => scanText(text, "x", words).some((f) => f.rule === "private word");
  for (const text of [
    "Jane Doe", "JANE DOE", "jane.doe", "jane_doe", "jane-doe", "janedoe", "JaneDoe", "Doe, Jane", "doe.jane", "Jané Döe", "Jane\n * Doe", "Jane%20Doe", "Jane&#32;Doe", "J%61ne+Doe", "Jane\u00a0Doe",
    Buffer.from("made for Jane Doe").toString("base64"),
  ]) assert.ok(found(text, "Jane Doe"), text);
  assert.ok(found("Jane Doe", "jané döe"));
  assert.ok(found("Ann Mary Lee", "Lee Ann Mary"));
  for (const text of ["Jane met John Doe", "Jan Edoe", "plane does"]) assert.equal(found(text, "Jane Doe"), false, text);
  assert.equal(found("a freehold", "Reeh"), false); // a short word only as a whole word
  assert.ok(found("by Reeh.", "Reeh"));
  // The public user name is allowed exactly as it is, and nothing wider.
  const part = ME.name.slice(0, -4);
  for (const text of [ME.name, ME.email, `https://github.com/${ME.name}/x`]) assert.equal(found(text, part), false, text);
  for (const text of [part, `${ME.name}x`, `x${ME.name}`]) assert.ok(found(text, part), text);
});

test("a private word in a path or a found text is not printed", () => {
  for (const path of ["docs/jane-doe.md", "docs/Doe Jane/x.txt"]) {
    const found = scanFile(path, Buffer.from(GITHUB_TOKEN), `${path} in abc`, ["Jane Doe"]);
    assert.ok(found.some((f) => f.rule === "private word") && found.some((f) => f.rule === "GitHub token"));
    assert.doesNotMatch(JSON.stringify(found), /jane/i);
  }
  assert.doesNotMatch(JSON.stringify(scanText(PERSON, "x", ["Company"])), /company/i);
});

test("names of key files, and pictures with a position", () => {
  for (const path of [
    ".env", "a/.env.local", ".dev.vars", ".npmrc", ".netrc", ".aws/credentials", ".ssh/config", "id_rsa", "id_ed25519.pub", "a.pem", "release.jks", "a.keystore", "a.p12", "a.p8", "keystore.properties",
    "android/google-services.json", "my-service-account.json", "credentials.json", "secrets.yaml", "terraform.tfstate", ".git-credentials", "a.asc", ".wrangler/state/x",
  ]) assert.ok(scanFile(path, Buffer.from("x"), "f").some((f) => f.rule === "secret file"), path);
  for (const path of [".env.example", "src/key.ts", "docs/secrets.md", "gradle.properties", "stations.json"]) assert.deepEqual(scanFile(path, Buffer.from("x"), "f"), [], path);

  const exif = (tag: number, little: boolean) => {
    const b = Buffer.alloc(40);
    b.write(little ? "II*\0" : "MM\0*", 6, "latin1");
    if (little) (b.writeUInt32LE(8, 10), b.writeUInt16LE(1, 14), b.writeUInt16LE(tag, 16));
    else (b.writeUInt32BE(8, 10), b.writeUInt16BE(1, 14), b.writeUInt16BE(tag, 16));
    return b;
  };
  for (const little of [true, false]) assert.deepEqual([hasPosition(exif(0x8825, little)), hasPosition(exif(0x0112, little))], [true, false]);
  assert.ok(hasPosition(Buffer.from('<x exif:GPSLatitude="1,2N"/>')));
  assert.ok(scanFile("a.jpg", exif(0x8825, true), "a.jpg").some((f) => f.rule === "location in a picture"));
});

test("ordinary code and text is left alone", () => {
  for (const text of [
    ME.email, "icon-192@2x.png", "@playwright/test@1.63.0", "git@github.com:a/b.git", "you@example.com",
    "const token = await getToken(request);", "AccountKey: env.LTA_ACCOUNT_KEY", 'Omit<Options, "password" | "store">', "GH_TOKEN: ${{ github.token }}",
    "cancel generated by the build", "https://name.workers.dev/v1/departures?stations=path:NWK",
    '"integrity": "sha512-h66s0eBOU3ft10iH445vz5xkINr7pxStqYUwrKDsTPlSFX8cpr95NvPL7//EXRZSWHAS5lhQMp+sRWO5a3teXg=="',
  ]) assert.deepEqual(scanText(text, "x"), [], text);
});

test("never prints a key, and reports private words without repeating them", () => {
  assert.doesNotMatch(JSON.stringify(scanText(GITHUB_TOKEN, "x")), new RegExp(body));
  const [found] = scanText("written by JANE doe", "x", ["Jane Doe"]);
  assert.equal(found!.rule, "private word");
  assert.doesNotMatch(JSON.stringify(found), /jane/i);
});

test("looks inside binary, UTF-16, gzip and zip files", () => {
  const bytes = Buffer.from(GITHUB_TOKEN);
  for (const content of [
    Buffer.concat([Buffer.from([0, 255, 0, 1]), bytes]),
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(GITHUB_TOKEN, "utf16le")]),
    Buffer.from(`\ufeff${GITHUB_TOKEN}`, "utf16le").swap16(),
    Buffer.from(GITHUB_TOKEN, "utf16le"),
    Buffer.from(GITHUB_TOKEN, "utf16le").swap16(),
    Buffer.from(gzipSync(bytes)),
    Buffer.concat([gzipSync(Buffer.from("nothing here. ")), gzipSync(bytes)]),
    Buffer.from(zipSync({ "a.txt": bytes })),
    Buffer.from(zipSync({ "a.zip": zipSync({ "b.txt": bytes }) })),
  ]) assert.ok(scanFile("f", content, "f").some((f) => f.rule === "GitHub token"));
  const locked = Buffer.from(zipSync({ "a.txt": bytes }));
  locked[6]! |= 1;
  for (const content of [
    Buffer.from("PK\x03\x04broken"), locked, Buffer.from("\x1f\x8bbroken", "latin1"), Buffer.from("7z\xbc\xaf\x27\x1c", "latin1"), Buffer.from("Rar!\x1a\x07", "latin1"),
    Buffer.from("\xfd7zXZ\0", "latin1"), Buffer.from("BZh9"), Buffer.from("\x28\xb5\x2f\xfd", "latin1"),
  ]) assert.ok(scanFile("f", content, "f").some((f) => f.rule === "archive"), content.toString("latin1").slice(0, 6));
});

test("long lines without breaks do not take long", { timeout: 20_000 }, () => {
  for (const unit of ["a1B2", "a.", "a-", "a@", "a://", "key", "eyJa."]) scanText(unit.repeat(100_000), "x");
});

test("reads every branch, tag, note and deleted file", (t) => {
  const dir = repo(t);
  put(dir, "ok.txt", "fine");
  commit(dir, "clean");
  assert.deepEqual(scanRepo(dir).findings, []);

  put(dir, "gone.txt", GITHUB_TOKEN);
  commit(dir, "add");
  put(dir, "gone.txt", "");
  commit(dir, "remove");
  assert.deepEqual(scanRepo(dir).findings.map((f) => f.rule), ["GitHub token"]);

  git(dir, ["checkout", "-q", "--orphan", "side"]);
  put(dir, "side.txt", PERSON);
  commit(dir, "on another branch");
  git(dir, ["checkout", "-q", "-f", "main"]);
  const as = { GIT_AUTHOR_NAME: ME.name, GIT_AUTHOR_EMAIL: ME.email, GIT_COMMITTER_NAME: "Some Person", GIT_COMMITTER_EMAIL: "p@company.example" };
  git(dir, ["tag", "-a", "v1", "-m", GITHUB_TOKEN], as);
  git(dir, ["notes", "add", "-m", GITHUB_TOKEN], as);
  const found = scanRepo(dir).findings.map((f) => `${f.rule} ${f.where.split(" ")[0]}`);
  for (const expected of ["email address side.txt", "GitHub token tag", "identity tag", "identity commit"]) assert.ok(found.includes(expected), `${expected} in ${found}`);
  assert.equal(found.filter((f) => f.startsWith("GitHub token")).length, 3); // the deleted file, the tag and the note
});

test("a range covers only what its commits add, including through a merge", (t) => {
  const dir = repo(t);
  put(dir, "old.txt", PERSON);
  const base = commit(dir, "old", { name: "Some Person", email: "p@company.example" });
  git(dir, ["checkout", "-q", "-b", "side"]);
  put(dir, "new.txt", GITHUB_TOKEN);
  commit(dir, "side");
  git(dir, ["checkout", "-q", "main"]);
  commit(dir, "main moves on");
  git(dir, ["merge", "-q", "--no-ff", "-m", "merge", "side"], {
    GIT_AUTHOR_NAME: ME.name, GIT_AUTHOR_EMAIL: ME.email, GIT_COMMITTER_NAME: ME.name, GIT_COMMITTER_EMAIL: ME.email,
  });
  const report = scanRepo(dir, { range: `${base}..HEAD` });
  assert.equal(report.commits, 3);
  assert.deepEqual(report.findings.map((f) => f.rule), ["GitHub token"]);
});

test("exit codes: 0 clean, 1 findings, 2 could not check", (t) => {
  const script = fileURLToPath(new URL("../release-check.ts", import.meta.url));
  const env: Record<string, string | undefined> = { ...process.env, PRIVATE_WORDS: "Jane Doe" };
  const run = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", env }).status;
  const dir = repo(t);
  assert.equal(run(dir, "--repo", dir), 2); // nothing to read
  commit(dir, "clean");
  assert.equal(run(dir, "--repo", dir), 0);
  assert.equal(run(dir), 2); // no origin
  assert.equal(run(dir, "--range", "nowhere..HEAD"), 2);
  assert.equal(run(dir, "--rnage", "HEAD"), 2);
  git(dir, ["tag", "-a", "v1", "-m", PERSON], { GIT_COMMITTER_NAME: ME.name, GIT_COMMITTER_EMAIL: ME.email });
  assert.equal(run(dir, "--repo", dir), 1);
  assert.equal(run(dir, "--history", "HEAD"), 0); // the tag is not part of it
  assert.equal(run(dir, "--range", "HEAD..HEAD"), 2);
  assert.equal(run(dir, "--range"), 2);
  assert.equal(run(dir, "--range", "HEAD", "--repo", dir), 2);

  const folder = tempDir(t);
  assert.equal(run(dir, "--dir", folder), 2); // empty
  put(folder, "a/index.html", "fine");
  assert.equal(run(dir, "--dir", folder), 0);
  put(folder, "a/x.js", "for Jane Doe");
  assert.equal(run(dir, "--dir", folder), 1);

  for (const words of ["", " , \n"]) {
    env.PRIVATE_WORDS = words;
    assert.equal(run(dir, "--range", "HEAD"), 0);
    for (const args of [["--history", "HEAD"], ["--repo", dir], ["--dir", folder], []]) assert.equal(run(dir, ...args), 2, args[0]);
  }
  env.PRIVATE_WORDS = "Jane Doe,--";
  assert.equal(run(dir, "--range", "HEAD"), 2); // an entry that could never be found
});

test("a folder is read whole, and links in it are reported", (t) => {
  const dir = tempDir(t);
  put(dir, "a/b/c.txt", GITHUB_TOKEN);
  symlinkSync("/etc/hostname", `${dir}/link`);
  assert.deepEqual(scanFolder(dir).findings.map((f) => f.rule).sort(), ["GitHub token", "unusual file"]);
});

test("names of branches and unusual refs are read too, and private words in them are not printed", (t) => {
  const dir = repo(t);
  commit(dir, "clean");
  git(dir, ["branch", "jane-doe/fix"]);
  git(dir, ["branch", GITHUB_TOKEN]);
  put(dir, "x", "content of a tag");
  git(dir, ["update-ref", "refs/tags/blob", git(dir, ["hash-object", "-w", "x"])]);
  const report = scanRepo(dir, { privateWords: ["Jane Doe"] });
  assert.deepEqual([...new Set(report.findings.map((f) => f.rule))].sort(), ["GitHub token", "private word", "unusual ref"]);
  assert.doesNotMatch(JSON.stringify(report), /jane/i);
});

test("this repository's own files pass, so a finding in CI means something", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const files = git(root, ["ls-files", "-z"]).split("\0").filter((path) => path && existsSync(`${root}${path}`));
  assert.ok(files.length > 50);
  assert.deepEqual(files.flatMap((path) => scanFile(path, readFileSync(`${root}${path}`), path)), []);
});

test("a temporary folder that cannot be deleted, as can happen on Windows, does not hide the result", (t) => {
  const script = fileURLToPath(new URL("../release-check.ts", import.meta.url));
  const refuses = 'import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module"; fs.rmSync = () => { throw new Error("EPERM"); }; syncBuiltinESMExports();';
  const dir = repo(t);
  const run = (words: string) => {
    const temporary = tempDir(t);
    return spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(refuses)}`, script, "--repo", dir], {
      cwd: dir, encoding: "utf8", env: { ...process.env, PRIVATE_WORDS: words, TMPDIR: temporary, TEMP: temporary },
    });
  };
  put(dir, "a.txt", "for Jane Doe");
  commit(dir, "x");
  for (const [words, status, result] of [["Someone Else", 0, /: clean\./], ["Jane Doe", 1, /: 1 problems\./]] as const) {
    const r = run(words);
    assert.equal(r.status, status, r.stderr);
    assert.match(r.stdout, result);
    assert.match(r.stdout, /Delete this folder yourself.*release-check-/);
  }
  // As Windows may do it: read-only files stay. They are made writable first, so nothing is left.
  const picky = `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module"; const rm = fs.rmSync;
    fs.rmSync = (dir, options) => {
      for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) if (e.isFile() && !(fs.statSync(e.parentPath + "/" + e.name).mode & 0o200)) throw new Error("EPERM");
      rm(dir, options);
    }; syncBuiltinESMExports();`;
  const temporary = tempDir(t);
  const r = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(picky)}`, script, "--repo", `file://${dir}`], {
    cwd: dir, encoding: "utf8", env: { ...process.env, PRIVATE_WORDS: "Someone Else", TMPDIR: temporary, TEMP: temporary },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /Delete this folder/);
  assert.deepEqual(readdirSync(temporary), []);
  // A check that failed still says so.
  const empty = repo(t);
  assert.equal(spawnSync(process.execPath, [script, "--repo", empty], { cwd: empty, encoding: "utf8", env: { ...process.env, PRIVATE_WORDS: "Jane Doe" } }).status, 2);
});
