import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { inspect, outline, problems, resourceNames } from "../scripts/check-apk.mjs";
import { checkedSite, siteProblem } from "../scripts/site.mjs";
import { chooseSource, policy, preparePage, sync } from "../scripts/sync.mjs";

const here = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(here, path), "utf8");
const worker = "https://w.example";
const temp = mkdtempSync(join(tmpdir(), "android-"));
after(() => rmSync(temp, { recursive: true }));

test("the page gets a policy first, then the native bridge script", () => {
  const page = preparePage('<!doctype html><html><head><script type="module" src="./a.js"></script></head></html>');
  assert.ok(page.indexOf("Content-Security-Policy") < page.indexOf("shell.js"));
  assert.ok(page.indexOf("shell.js") < page.indexOf("a.js"));
  assert.throws(() => preparePage("<p>no head</p>"));
});

test("scripts come only from the app's own files, and data only from there and the Worker", () => {
  const rule = (name, url) => new RegExp(`${name} ([^;]+);`).exec(policy(url))[1];
  assert.equal(rule("script-src"), "https://localhost/shell.js https://localhost/assets/");
  assert.equal(rule("connect-src"), "'self'");
  assert.equal(rule("connect-src", `${worker}/some/path`), `'self' ${worker}`);
  assert.throws(() => policy("http://w.example"), /https/);
});

const site = "https://name.example/train-time";

test("the published site joins the data only, with its folder, and only if one was given", () => {
  const [without, withSite] = [policy(worker), policy(worker, site)];
  assert.equal(withSite, without.replace(`connect-src 'self' ${worker}`, `connect-src 'self' ${worker} ${site}/`));
  assert.equal(policy(worker, ""), without);
  for (const bad of ["http://name.example/x", "https://name.example/x/", "https://name.example", "https://localhost", "https://name.example/x y", "https://*.example/x", "https://name.example/x; script-src *", "https://name.example/../x", "https://me:pw@name.example/x", "https://name.example/x?y", "https://name.example:8443/x", "https://name.example/x\nhttps://b.example"]) {
    if (bad === "https://name.example") assert.equal(checkedSite(bad), bad); // a site with its own domain
    else assert.throws(() => policy(worker, bad), /SITE_URL/, bad);
  }
});

test("the build asks the site first whether the app could read it", async () => {
  const body = '{"system":"bart"}';
  const ask = (reply) => siteProblem(site, async (url, init) => {
    assert.equal(url, `${site}/bayarea/bart/whole.json`);
    assert.deepEqual([init.headers, init.redirect], [{ origin: "https://localhost" }, "manual"]);
    return reply();
  });
  const headers = { "access-control-allow-origin": "*" };
  assert.equal(await ask(() => new Response(body, { headers })), undefined);
  assert.equal(await ask(() => new Response(body, { headers: { "access-control-allow-origin": "https://localhost" } })), undefined);
  assert.match(await ask(() => new Response(body)), /does not allow the app/);
  assert.match(await ask(() => new Response(body, { headers: { "access-control-allow-origin": "https://name.example" } })), /does not allow the app/);
  assert.match(await ask(() => new Response("", { status: 404, headers })), /404.*Publish the web app first/);
  assert.match(await ask(() => new Response("", { status: 301, headers: { location: "https://other.example" } })), /leads to another address/);
  for (const text of ["<html>", "null", "{}"]) assert.match(await ask(() => new Response(text, { headers })), /not a timetable/);
  assert.match(await ask(() => Promise.reject(new Error("no such host"))), /does not answer: no such host/);
});

test("without a site the build says what that means, and goes on", () => {
  const run = (SITE_URL, extra = {}) => spawnSync(process.execPath, [join(here, "scripts/site.mjs")], { encoding: "utf8", env: { PATH: process.env.PATH, SITE_URL, ...extra } });
  const none = run("", { GITHUB_ACTIONS: "true" });
  assert.equal(none.status, 0);
  assert.match(none.stdout, /^::warning::SITE_URL is not set: this app will never fetch newer timetables/);
  const bad = run("https://name.example/x/");
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /^FAIL SITE_URL must look like/);
});

test("a site without a folder is allowed, with a warning that the whole host is", async () => {
  assert.ok(policy(worker, "https://trains.example").includes(`${worker} https://trains.example/;`));
  // The script itself, with a stand-in for the network.
  const run = (SITE_URL) => execFileSync(process.execPath, ["--import", `data:text/javascript,globalThis.fetch=async()=>new Response('{"system":"bart"}',{headers:{"access-control-allow-origin":"*"}})`, join(here, "scripts/site.mjs")], { encoding: "utf8", env: { PATH: process.env.PATH, SITE_URL } });
  assert.match(run("https://trains.example"), /^WARNING SITE_URL has no folder.*\nThe app will look for newer timetables at https:\/\/trains\.example\./);
  assert.doesNotMatch(run(site), /WARNING/);
});

test("an unbuilt web app is an error, never a silent placeholder", () => {
  const packages = join(temp, "packages");
  assert.match(chooseSource(packages), /placeholder$/);
  mkdirSync(join(packages, "web/dist"), { recursive: true });
  writeFileSync(join(packages, "web/package.json"), "{}");
  assert.throws(() => chooseSource(packages), /not built/);
  writeFileSync(join(packages, "web/dist/index.html"), "<head>");
  assert.match(chooseSource(packages), /dist$/);
});

test("copies the site without its service worker and drops files from the last build", () => {
  const source = join(temp, "site");
  cpSync(join(here, "web/placeholder"), source, { recursive: true });
  writeFileSync(join(source, "sw.js"), "");
  mkdirSync(join(source, "njt"));
  writeFileSync(join(source, "njt/whole.json"), "{}");
  writeFileSync(join(source, "njt/index.json"), "{}");
  writeFileSync(join(source, "about.html"), "<!doctype html><html><head></head></html>");
  const assets = join(temp, "assets");
  mkdirSync(join(assets, "public"), { recursive: true });
  writeFileSync(join(assets, "public/old.js"), "");
  sync(source, assets);
  assert.deepEqual(readdirSync(join(assets, "public")).sort(), ["about.html", "android", "assets", "index.html", "njt", "shell.js", "style.css", "update.html"]);
  assert.deepEqual(readdirSync(join(assets, "public/njt")), ["index.json"]); // the one file is for apps already installed
  assert.match(readFileSync(join(assets, "public/about.html"), "utf8"), /Content-Security-Policy/);
  assert.deepEqual(readdirSync(assets).sort(), ["capacitor.config.json", "capacitor.plugins.json", "public"]);
});

test("the Android ID and versions match everywhere", () => {
  const config = JSON.parse(read("capacitor.config.json"));
  // Neither is used: requests and cookies stay the page's own.
  assert.deepEqual([config.plugins.CapacitorHttp, config.plugins.CapacitorCookies], [{ disabled: true }, { disabled: true }]);
  assert.equal(config.appId, "app.traintime");
  assert.match(read("app/build.gradle"), /applicationId = 'app\.traintime'/);
  const { dependencies } = JSON.parse(read("package.json"));
  assert.equal(dependencies["@capacitor/android"], dependencies["@capacitor/core"]);
  const library = read("../../node_modules/@capacitor/android/capacitor/build.gradle");
  const plugin = /com\.android\.tools\.build:gradle:([\d.]+)/;
  assert.equal(plugin.exec(read("build.gradle"))[1], plugin.exec(library)[1]);
});

const expected = read("scripts/expected-apk.txt");
const files = () =>
  new Map([
    ["assets/capacitor.config.json", read("capacitor.config.json")],
    ["assets/capacitor.plugins.json", "[]\n"],
    ["assets/public/shell.js", read("web/shell.js")],
    ["assets/public/update.html", read("web/update.html")],
    ["assets/public/android/LICENSE", read("web/LICENSE")],
    ["assets/public/index.html", preparePage(read("web/placeholder/index.html"), worker)],
    ["assets/public/stations.json", '{"stations":[{"id":"njt:105","system":"njt"},{"id":"path:1","system":"path"}]}'],
    ...["bart", "caltrain"].flatMap((system) => [
      [`assets/public/bayarea/${system}/stations.json`, `{"stations":[{"id":"${system}:12","system":"${system}"}]}`],
      [`assets/public/bayarea/${system}/index.json`, '{"build":"c3"}'],
      [`assets/public/bayarea/${system}/stations/12.json`, '{"build":"c3","services":{"0":[[0,[355,75]]]}}'],
    ]),
    ["assets/public/njt/index.json", '{"build":"a1"}'],
    ["assets/public/njt/stations/105.json", '{"build":"a1","services":{"0":[[23280,0,1,"4661"]]}}'],
    ["META-INF/services/d2", "d2\n"],
  ]);
const manifestFor = (address) => expected.replaceAll("${timesServer}", address).replaceAll("${hasTimesServer}", String(address !== ""));
const versioned = manifestFor(worker).replace("manifest ", 'manifest versionCode(0x0101021b)=7 versionName(0x0101021c)="0.1.7" ');
const good = {
  outlines: versioned,
  expected,
  badging: "package: name='app.traintime'\n",
  paths: ["AndroidManifest.xml", "classes.dex", "resources.arsc", "res/Yq.xml", "assets/public/index.html", ...["bart", "caltrain"].flatMap((s) => ["LICENSE", "stations.json", "index.json", "stations/12.json"].map((f) => `assets/public/bayarea/${s}/${f}`)), "assets/public/stations.json", "assets/public/njt/index.json", "assets/public/njt/stations/105.json", "META-INF/androidx/annotation/annotation/LICENSE.txt", "META-INF/services/d2"],
  versions: { VERSION_CODE: "7", VERSION_NAME: "0.1.7" },
  workerUrl: worker,
  switches: { NJ_TRANSIT: "on", MUNI: "off" },
};
const check = (change = {}) => problems({ ...good, files: files(), ...change });

test("the APK check reads aapt2 output", () => {
  // Shortened real output.
  const names = resourceNames("    resource 0x7f070001 xml/network_security_config\n");
  const tree = `N: android=http://schemas.android.com/apk/res/android (line=2)
  E: manifest (line=2)
    A: http://schemas.android.com/apk/res/android:versionCode(0x0101021b)=1
    A: package="app.traintime" (Raw: "app.traintime")
      E: uses-permission (line=6)
        A: http://schemas.android.com/apk/res/android:name(0x01010003)="android.permission.INTERNET" (Raw: "android.permission.INTERNET")
      E: application (line=17)
        A: http://schemas.android.com/apk/res/android:allowBackup(0x01010280)=false
        A: http://schemas.android.com/apk/res/android:networkSecurityConfig(0x01010527)=@0x7f070001
`;
  assert.equal(
    outline(tree, names),
    'manifest versionCode(0x0101021b)=1 package="app.traintime"\n  uses-permission name(0x01010003)="android.permission.INTERNET"\n' +
      "  application allowBackup(0x01010280)=false networkSecurityConfig(0x01010527)=@xml/network_security_config",
  );
});

test("the APK check passes a good build", () => assert.deepEqual(check(), []));

test("the APK check catches a changed manifest, network rule or backup rule", () => {
  const changes = [
    ["allowBackup(0x01010280)=false", "allowBackup(0x01010280)=true"],
    ["allowBackup(0x01010280)=false", "allowBackup(0x01010280)=false debuggable(0x0101000f)=true"],
    ["supportsRtl(0x010103af)=true", "supportsRtl(0x0101000f)=true"],
    ["cleartextTrafficPermitted=false", "cleartextTrafficPermitted=true"],
    ['src="system"', 'src="user"'],
    ['TimesWidget" enabled(0x0101000e)=true exported(0x01010010)=false', 'TimesWidget" enabled(0x0101000e)=true exported(0x01010010)=true'],
    ['FollowService" enabled(0x0101000e)=true exported(0x01010010)=false', 'FollowService" enabled(0x0101000e)=true exported(0x01010010)=true'],
    [`TIMES_SERVER" value(0x01010024)="${worker}"`, 'TIMES_SERVER" value(0x01010024)="https://other.example"'],
    ['    exclude domain="root" path="."\n', ""],
    ["== network_security_config", '      data scheme="https"\n== network_security_config'],
    ["== network_security_config", '    service name="x.Y" exported=true\n== network_security_config'],
    ["== network_security_config", '  uses-permission name="android.permission.CAMERA"\n== network_security_config'],
  ];
  for (const [from, to] of changes) {
    assert.ok(versioned.includes(from), from);
    assert.notDeepEqual(check({ outlines: versioned.replace(from, to) }), [], to);
  }
});

test("without a Worker the APK must have no widget and follow no station", () => {
  const version = (text) => text.replace("manifest ", 'manifest versionCode(0x0101021b)=7 versionName(0x0101021c)="0.1.7" ');
  const pages = files().set("assets/public/index.html", preparePage(read("web/placeholder/index.html"), ""));
  assert.deepEqual(check({ workerUrl: "", files: pages, outlines: version(manifestFor("")) }), []);
  assert.notDeepEqual(check({ workerUrl: "", files: pages }), []);
  assert.notDeepEqual(check({ outlines: version(manifestFor("")) }), []);
});

test("the widget and the followed station add no way in and no location in the background", () => {
  const manifest = read("app/src/main/AndroidManifest.xml");
  assert.equal(manifest.match(/android:exported="true"/g).length, 1);
  assert.doesNotMatch(manifest, /BACKGROUND_LOCATION|WAKE_LOCK|SCHEDULE_EXACT_ALARM|BOOT_COMPLETED|REQUEST_IGNORE_BATTERY/);
  const java = readdirSync(new URL("../app/src/main/java/app/traintime/", import.meta.url)).map((name) => read(`app/src/main/java/app/traintime/${name}`)).join("\n");
  // No station or place may end up in the phone's log.
  assert.doesNotMatch(java, /\bLog\.|printStackTrace|System\.(out|err)/);
  assert.doesNotMatch(java, /http:\/\//);
});

test("the APK check catches changed Capacitor settings, scripts and policies", () => {
  const index = "assets/public/index.html";
  const edits = [
    ["assets/capacitor.config.json", (s) => s.replace('"allowMixedContent": false', '"allowMixedContent": true')],
    ["assets/capacitor.config.json", (s) => s.replace('"android": {', '"android": { "loggingBehavior": "production",')],
    ["assets/capacitor.config.json", (s) => s.replace('"android": {', '"android": { "useLegacyBridge": true,')],
    ["assets/capacitor.config.json", (s) => s.replace('"CapacitorHttp": { "disabled": true }', '"CapacitorHttp": { "enabled": true }')],
    ["assets/capacitor.config.json", (s) => s.replace('"CapacitorCookies": { "disabled": true }', '"CapacitorCookies": { "enabled": true }')],
    ["assets/public/shell.js", (s) => `${s}//`],
    ["assets/public/update.html", (s) => s.replace("default-src 'none'; ", "")],
    [index, (s) => s.replace(/script-src [^;]+/, "script-src *")],
    [index, (s) => s.replace("connect-src 'self'", "connect-src 'self' https:")],
    [index, (s) => s.replace("<html", "<script></script><html")],
    [index, () => undefined],
    ["assets/public/other.html", () => "<!doctype html><html><head></head></html>"],
    ["assets/public/sw.js", () => ""],
    ["assets/public/android/LICENSE", () => undefined],
    ["assets/public/njt/index.json", () => "{}"],
    ["assets/public/njt/stations/105.json", (t) => t.replace("a1", "b2")],
    ["assets/public/stations.json", () => '{"stations":[]}'],
    ["assets/public/bayarea/bart/index.json", () => "{}"],
    ["assets/public/bayarea/caltrain/stations.json", () => undefined],
    ["assets/public/bayarea/bart/stations/12.json", () => '{"build":"c3"}'],
    ["assets/public/bayarea/bart/stations/12.json", (t) => t.replace("355,75", "")],
    ["assets/public/njt/stations/105.json", () => '{"build":"a1","services":{"0":[]}}'],
    ["assets/public/bayarea/caltrain/stations/12.json", (t) => t.replace("c3", "d4")],
    ["assets/public/stations.json", () => undefined],
  ];
  for (const [path, edit] of edits) {
    const changed = files();
    const before = changed.get(path);
    const after = edit(before);
    assert.notEqual(after, before, path);
    if (after === undefined) changed.delete(path);
    else changed.set(path, after);
    assert.notDeepEqual(check({ files: changed }), [], `${path}: ${edit}`);
  }
  assert.notDeepEqual(check({ workerUrl: "https://other.example" }), []);

  // The policy and the program must have the same site.
  const page = "assets/public/index.html";
  const withSite = files().set(page, preparePage(read("web/placeholder/index.html"), worker, site)).set("assets/public/assets/a.js", `x="${site}"`);
  assert.deepEqual(check({ files: withSite, siteUrl: site }), []);
  assert.notDeepEqual(check({ files: withSite }), []);
  assert.notDeepEqual(check({ files: withSite, siteUrl: "https://other.example/x" }), []);
  assert.match(check({ files: new Map(withSite).set("assets/public/assets/a.js", ""), siteUrl: site }).join(), /does not look for timetables/);
  assert.notDeepEqual(check({ siteUrl: site }), []);
});

test("the APK check catches a wrong version, debuggable apps and unexpected files", () => {
  const changes = [
    { outlines: versioned.replace("=7", "=2100000000") },
    { outlines: versioned.replace('"0.1.7"', '"0.1.8"') },
    { outlines: versioned.replace(" versionCode(0x0101021b)=7", "") },
    { versions: {} },
    { badging: `${good.badging}application-debuggable\n` },
    ...["classes2.dex", "lib/arm64-v8a/libx.so", "assets/public/x.wasm", "assets/public/private.json", "assets/public/data/njt.json", "assets/public/NJT/index.json", "assets/public/assets/stations.json", "assets/x.dex", "assets/public/sw.js.apk", "META-INF/services/x.dex", "META-INF/androidx/a/x.txt", "META-INF/version-control-info.textproto", "META-INF/CERT.RSA", "META-INF/com.example_library.version", "META-INF/x.kotlin_module"].map((path) => ({
      paths: [...good.paths, path],
    })),
    { paths: [...good.paths, "classes.dex"] },
  ];
  for (const change of changes) assert.notDeepEqual(check(change), [], JSON.stringify(change).slice(0, 200));
  for (const path of ["assets/public/njt/index.json", "assets/public/njt/stations/105.json", "assets/public/bayarea/bart/stations/12.json", "assets/public/bayarea/bart/LICENSE"]) {
    assert.deepEqual(check({ paths: good.paths.filter((p) => p !== path) }), [`missing file ${path}`]);
  }
  for (const path of ["assets/public/njt/stations/999.json", "assets/public/njt/njt-stats.json", "assets/public/bayarea/muni/index.json"]) {
    assert.deepEqual(check({ paths: [...good.paths, path] }), [`unexpected file ${path}`]);
  }
  assert.match(check({ paths: [...good.paths, "assets/public/../x.js"] }).join(), /points outside/);
  for (const text of ["", "d2\ne2\n", "a b", "../d2"]) {
    assert.match(check({ files: files().set("META-INF/services/d2", text) }).join(), /one class name/, text);
  }
  const lists = (...names) => ({
    paths: [...good.paths, ...names.map((n) => `META-INF/services/${n}`)],
    files: new Map([...files(), ...names.map((n) => [`META-INF/services/${n}`, `a.b.${n}`])]),
  });
  assert.deepEqual(check(lists("e2")), []);
  assert.match(check(lists("e2", "f2")).join(), /3 service lists/);
  const hidden = "  E: manifest (line=2)\n    A: http://schemas.android.com/apk/res/android:compileSdkVersion(0x0101000f)=true\n";
  assert.match(outline(hidden), /0x0101000f/);
});

test("the APK check allows no trace of NJ Transit when it is off, and needs to be told", () => {
  const isNjt = (path) => path.includes("/njt/");
  const paths = good.paths.filter((path) => !isNjt(path));
  const without = new Map([...files()].filter(([path]) => !isNjt(path)));
  const list = without.get("assets/public/stations.json");
  without.set("assets/public/stations.json", '{"stations":[{"id":"path:1","system":"path"}]}');
  const off = { switches: { NJ_TRANSIT: "off", MUNI: "off" }, paths, files: without };
  assert.deepEqual(check(off), []);
  assert.match(check({ ...off, files: new Map(without).set("assets/public/stations.json", list) }).join(), /has 1 of its stations/);
  assert.match(check({ ...off, paths: [...paths, "assets/public/njt/index.json"] }).join(), /unexpected file assets\/public\/njt\/index\.json/);
  assert.match(check({ ...off, files: new Map(without).set("assets/public/stations.json", "") }).join(), /no list of stations/);
  assert.match(check({ ...off, switches: good.switches }).join(), /no stations of njt/);
  for (const name of ["NJ_TRANSIT", "MUNI"]) {
    for (const value of [undefined, "", "ON", "true"]) {
      assert.match(check({ switches: { ...good.switches, [name]: value } }).join(), new RegExp(`^${name} must be`));
    }
  }
});

test("the APK check wants all of Muni when it is on, and nothing of it when it is off", () => {
  const folder = "assets/public/bayarea/muni/";
  const muni = new Map([...files()].flatMap(([path, text]) => (path.includes("/bart/") ? [[path.replace("bart", "muni"), text.replaceAll("bart", "muni")]] : [])));
  const on = {
    switches: { ...good.switches, MUNI: "on" },
    paths: [...good.paths, `${folder}LICENSE`, ...muni.keys()],
    files: new Map([...files(), ...muni]),
  };
  assert.deepEqual(check(on), []);
  assert.deepEqual(check({ ...on, switches: good.switches }).sort(), [`${folder}LICENSE`, ...muni.keys()].map((path) => `unexpected file ${path}`).sort());
  assert.match(check({ switches: on.switches }).join(), /no stations of muni/);
  assert.deepEqual(check({ ...on, paths: on.paths.filter((path) => path !== `${folder}LICENSE`) }), [`missing file ${folder}LICENSE`]);
});

test("the APK check reads from a real package every file that it compares", (t) => {
  const root = join(temp, "package");
  sync(join(here, "web/placeholder"), join(root, "assets"), worker);
  execFileSync("zip", ["-qr", "app.apk", "assets"], { cwd: root });
  // Only the files matter here, so nothing answers for aapt2.
  const before = process.env.AAPT2;
  process.env.AAPT2 = "true";
  t.after(() => (before === undefined ? delete process.env.AAPT2 : (process.env.AAPT2 = before)));
  const { files, paths } = inspect(join(root, "app.apk"));
  assert.ok(paths.includes("assets/public/android/LICENSE"));
  assert.deepEqual(check({ files, paths }).filter((problem) => /not the one in the repo|no web app|expected policy/.test(problem)), []);
});

test("the licenses in the APK cover Capacitor and every library it is built with", () => {
  const licenses = read("web/LICENSE");
  const capacitor = read("../../node_modules/@capacitor/android/LICENSE");
  assert.ok(licenses.includes(/Copyright .*/.exec(capacitor)[0]));
  assert.ok(licenses.includes(capacitor.slice(capacitor.indexOf("Permission is hereby")).trim()));
  assert.match(licenses, /Stephen Colebourne & Michael Nascimento Santos[\s\S]+Neither the name of JSR-310/);
  assert.match(licenses, /Apache License\s+Version 2\.0, January 2004[\s\S]+END OF TERMS AND CONDITIONS/);
  // Another kind of library needs its own notice.
  for (const file of ["app/build.gradle", "../../node_modules/@capacitor/android/capacitor/build.gradle"]) {
    const libraries = [...read(file).matchAll(/^\s*(?:implementation|api|runtimeOnly)\b\s*(.*)$/gm)].map((m) => m[1]);
    assert.ok(libraries.length > 2, file);
    for (const library of libraries) assert.match(library, /^(["']androidx\.|project\(':capacitor-android'\)|fileTree\(dir: 'libs')/, file);
  }
  assert.equal(existsSync(new URL("../../../node_modules/@capacitor/android/capacitor/libs", import.meta.url)), false);
  // Capacitor's files that came from elsewhere.
  const java = new URL("../../../node_modules/@capacitor/android/capacitor/src/main/java/", import.meta.url);
  const others = readdirSync(java, { recursive: true }).filter((f) => f.endsWith(".java") && /copyright/i.test(readFileSync(new URL(f, java), "utf8")));
  assert.deepEqual(others.map((f) => f.split("/").at(-1)).sort(), ["AndroidProtocolHandler.java", "FileUtils.java", "UriMatcher.java", "WebViewLocalServer.java"]);
});

test("Capacitor still lets a later plugin replace its WebView plugin", () => {
  const bridge = read("../../node_modules/@capacitor/android/capacitor/src/main/java/com/getcapacitor/Bridge.java");
  const body = /void registerAllPlugins\(\) \{([\s\S]*?)\n    \}/.exec(bridge)[1];
  const builtIn = body.indexOf("registerPlugin(com.getcapacitor.plugin.WebView.class)");
  assert.ok(builtIn >= 0 && builtIn < body.indexOf(": this.initialPlugins)"));
  assert.match(bridge, /this\.plugins\.put\(pluginId, new PluginHandle\(this, pluginClass\)\)/);
  const plugin = read("../../node_modules/@capacitor/android/capacitor/src/main/java/com/getcapacitor/plugin/WebView.java");
  assert.match(plugin, /@CapacitorPlugin(\(\))?\s*public class WebView /, "its name is still WebView");
});

test("location stops with the screen, and Capacitor's start-folder plugin is replaced", () => {
  const plugin = read("app/src/main/java/app/traintime/ShellPlugin.java");
  assert.match(plugin, /void handleOnStop\(\) \{\s*for \(.*readers\)\) reader\.stop\(\);/);
  assert.match(read("app/src/main/java/app/traintime/NoWebViewPlugin.java"), /@CapacitorPlugin\(name = "WebView"\)/);
  assert.match(read("app/src/main/java/app/traintime/MainActivity.java"), /registerPlugin\(NoWebViewPlugin\.class\);[^}]*super\.onCreate/);
});

/** Runs shell.js against a stand-in for the native side. */
function shell(answer, page = {}) {
  const s = {};
  const calls = [];
  let mutated;
  const navigator = { permissions: { query: async (what) => ({ state: `browser ${what.name}` }) } };
  const window = {
    Capacitor: answer && {
      isNativePlatform: () => true,
      nativePromise: async (plugin, method, options) => {
        calls.push([plugin, method, options]);
        return answer(method, options);
      },
    },
  };
  const document = {
    hidden: false,
    addEventListener: (_type, listener) => (s.onShown = listener),
    querySelector: (what) => page[what.includes("aria-disabled") ? "busy" : /"(.+?)"/.exec(what)[1]] ?? null,
  };
  class MutationObserver {
    constructor(callback) { mutated = callback; }
    observe() {}
  }
  const clock = { ms: 10_000 };
  window.dispatchEvent = (event) => calls.push([event.type, event.detail]);
  const performance = { now: () => clock.ms };
  vm.runInNewContext(read("web/shell.js"), { window, navigator, document, MutationObserver, CustomEvent, performance, setTimeout });
  return Object.assign(s, { navigator, window, document, calls, page, clock, mutate: () => mutated() });
}
const locate = ({ navigator }, options) => new Promise((ok, fail) => navigator.geolocation.getCurrentPosition(ok, fail, options));

test("in a plain browser the shell changes nothing", () => {
  assert.equal(shell(undefined).navigator.geolocation, undefined);
});

test("location answers look like the browser's", async () => {
  const s = shell(() => ({ latitude: 1, longitude: 2, accuracy: 3, timestamp: 4 }));
  const { coords, timestamp } = await locate(s, { enableHighAccuracy: true, timeout: 12_000, maximumAge: 30_000 });
  assert.deepEqual({ ...coords, timestamp }, { latitude: 1, longitude: 2, accuracy: 3, timestamp: 4 });
  assert.deepEqual({ ...s.calls[0][2] }, { maximumAge: 30_000, timeout: 12_000, userAsked: false });
  await locate(s, { timeout: Infinity, maximumAge: Infinity });
  assert.deepEqual({ ...s.calls[1][2] }, { maximumAge: 3_600_000, timeout: 60_000, userAsked: false });
});

test("each native failure becomes the browser error the web app expects", async () => {
  for (const [native, code] of [["DENIED", 1], ["OFF", 1], ["STOPPED", 2], ["UNAVAILABLE", 2], ["TIMEOUT", 3], [undefined, 2]]) {
    const s = shell(() => { throw Object.assign(new Error("x"), { code: native }); });
    await assert.rejects(locate(s), (error) => error.code === code && error.reason === (native ?? "UNAVAILABLE"));
  }
});

test("only the location permission is answered natively", async () => {
  const { navigator } = shell(() => ({ state: "prompt" }));
  assert.equal((await navigator.permissions.query({ name: "geolocation" })).state, "prompt");
  assert.equal((await navigator.permissions.query({ name: "camera" })).state, "browser camera");
});

test("the back button is taken over only while the page has a Back button", () => {
  let clicks = 0;
  const s = shell(() => ({}));
  s.mutate();
  assert.equal(s.calls.length, 0);
  s.page["close-search"] = { click: () => clicks++ };
  s.mutate();
  s.mutate();
  s.window.trainTimeBack();
  assert.equal(clicks, 1);
  s.page["close-search"] = null;
  s.mutate();
  s.window.trainTimeBack();
  assert.equal(clicks, 1);
  assert.deepEqual(s.calls.map(([, method, { enabled }]) => [method, enabled]), [["setBack", true], ["setBack", false]]);
});

test("location fixed in Android presses the page's own Refresh, unless the user is searching", async () => {
  let clicks = 0;
  const s = shell(() => ({}));
  s.page.refresh = { click: () => clicks++ };
  s.page["close-search"] = {};
  s.window.trainTimeRefresh();
  assert.equal(clicks, 0);
  s.page["close-search"] = null;
  s.window.trainTimeRefresh();
  assert.equal(clicks, 1);
  // That reading is not the user's own request; a later one is.
  await locate(s, { maximumAge: 0 });
  assert.equal(s.calls.at(-1)[2].userAsked, false);
  s.clock.ms += 5000;
  await locate(s, { maximumAge: 0 });
  assert.equal(s.calls.at(-1)[2].userAsked, true);
});

test("back on screen, the page's own return event goes first", async () => {
  let clicks = 0;
  const s = shell(() => ({}), { refresh: { click: () => clicks++ } });
  s.document.hidden = true;
  s.window.trainTimeRefresh();
  assert.equal(clicks, 0);
  s.document.hidden = false;
  s.onShown();
  assert.equal(clicks, 0);
  await new Promise((done) => setTimeout(done, 10));
  assert.equal(clicks, 1);
});

test("a request that comes while the page is busy presses Refresh once, unless a reading answers it", async () => {
  const turn = () => new Promise((done) => setTimeout(done, 5));
  let clicks = 0;
  let answer = () => ({});
  const s = shell(() => answer());
  const button = { click: () => clicks++ };
  const ready = async () => {
    s.page.refresh = button;
    s.mutate();
    s.mutate();
    await turn();
    s.page.refresh = null;
    return clicks;
  };
  const fail = (code) => () => { throw Object.assign(new Error("x"), { code }); };
  assert.equal(await ready(), 0);
  s.window.trainTimeRefresh();
  s.mutate();
  await turn();
  assert.equal(await ready(), 1);
  assert.equal(await ready(), 1);
  // "Try again" on the board can be pressed while the main button cannot.
  s.page.busy = {};
  s.window.trainTimeRefresh();
  assert.equal(await ready(), 1);
  s.page.busy = null;
  assert.equal(await ready(), 2);
  clicks = 1;
  // A reading starts meanwhile.
  s.window.trainTimeRefresh();
  await locate(s);
  assert.equal(await ready(), 1);
  // One is under way: only STOPPED leaves the request open.
  for (const [code, clicked] of [[undefined, 1], ["OFF", 1], ["STOPPED", 2]]) {
    answer = code ? fail(code) : () => ({});
    const reading = locate(s).catch(() => {});
    s.window.trainTimeRefresh();
    await reading;
    assert.equal(await ready(), clicked, code);
  }
});

test("the page hears when the permission prompt opens and closes", () => {
  const s = shell(() => ({}));
  s.window.trainTimePrompt(true);
  s.window.trainTimePrompt(false);
  assert.deepEqual(s.calls.map(([type, detail]) => [type, detail.open]), [["traintime:prompt", true], ["traintime:prompt", false]]);
});
