const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { existsSync, readFileSync, statSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const electron = require("electron");

const project = join(__dirname, "..");

function windowsExecutable() {
  const { Data, NtExecutable, NtExecutableResource, Resource } = require("resedit");
  const name = "PomoTimer.exe";
  // Reuse Electron's adjacent DLLs and resources on Windows.
  const target = join(dirname(electron), name);
  const stampPath = target + ".icon-stamp";
  const icon = readFileSync(join(project, "dist", "renderer", "icon.ico"));
  const source = statSync(electron);
  const stamp = createHash("sha256").update(icon).update(`${source.size}:${source.mtimeMs}`).digest("hex");
  if (existsSync(target) && existsSync(stampPath) && readFileSync(stampPath, "utf8") === stamp) return target;

  const executable = NtExecutable.from(readFileSync(electron), { ignoreCert: true });
  const resources = NtExecutableResource.from(executable);
  const iconGroup = Resource.IconGroupEntry.fromEntries(resources.entries)[0];
  const images = Data.IconFile.from(icon).icons.map(image => image.data);
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, iconGroup?.id ?? 1, iconGroup?.lang ?? 1033, images);
  for (const version of Resource.VersionInfo.fromEntries(resources.entries)) {
    for (const language of version.getAllLanguagesForStringValues()) {
      version.setStringValues(language, {
        FileDescription: "PomoTimer", ProductName: "PomoTimer", OriginalFilename: name, InternalName: name,
      });
    }
    version.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(executable);
  writeFileSync(target, Buffer.from(executable.generate()));
  writeFileSync(stampPath, stamp);
  return target;
}

const executable = process.platform === "win32" && !process.env.ELECTRON_OVERRIDE_DIST_PATH
  ? windowsExecutable() : electron;
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(executable, [project, ...process.argv.slice(2)], { env, stdio: "inherit" });
child.on("error", error => { console.error(error.message); });
child.on("close", code => { process.exitCode = code ?? 1; });
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => { if (child.exitCode === null) child.kill(signal); });
}
