import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { controllerSetupFiles } from "../infra/setup.js";
import { controllerToolVersions } from "../infra/versions.js";

function controllerScript(name: string): string {
  return readFileSync(
    new URL(`../controller/${name}`, import.meta.url),
    "utf8",
  );
}

function controllerSetupScript(name: string): URL {
  return new URL(`../controller/setup/${name}`, import.meta.url);
}

test("keeps controller setup fragments valid and version-independent", () => {
  const setup = controllerSetupFiles
    .map((name) => {
      const script = controllerSetupScript(name);
      execFileSync("bash", ["-n", fileURLToPath(script)]);
      return readFileSync(script, "utf8");
    })
    .join("\n");

  assert.match(setup, /kubectl_version=\{\{KUBECTL_VERSION\}\}/);
  assert.match(setup, /helm_version=\{\{HELM_VERSION\}\}/);
  assert.match(setup, /rustup_version=\{\{RUSTUP_VERSION\}\}/);
  assert.match(setup, /zig_version=\{\{ZIG_VERSION\}\}/);
  assert.doesNotMatch(setup, /kubectl_version=1\.|helm_version=4\./);
});

test("keeps the shared release installer valid", () => {
  const installer = fileURLToPath(
    new URL("../controller/install-release", import.meta.url),
  );
  execFileSync("bash", ["-n", installer]);
  const script = readFileSync(installer, "utf8");
  assert.match(script, /sha256sum/);
  assert.match(script, /chmod 0755 "\$\{release\}"/);
  assert.match(script, /controller\/rust-toolchain/);
  assert.match(script, /rustup run "\$\{toolchain\}" rustc --version/);
  assert.match(script, /rustup toolchain install "\$\{toolchain\}"/);
  assert.match(script, /controller\/datafusion-build/);
  assert.match(script, /\/etc\/sudoers\.d\/datafusion-pr-bot/);
  assert.match(script, /git clone -- "\$\{repository_url\}"/);
  assert.match(script, /benchmark-bot:benchmark-cache/);
  assert.match(script, /chmod --recursive g\+rX,o-rwx/);
  assert.match(
    script,
    /Environment=DATAFUSION_SOURCE_ROOT=\/opt\/datafusion-pr-bot\/datafusion-distributed/,
  );
  assert.match(script, /UMask=0027/);
  assert.match(script, /systemctl daemon-reload/);
  assert.match(script, /systemctl restart datafusion-pr-bot/);
  assert.match(script, /\^AUTHORIZED_GITHUB_LOGINS=/);
  assert.match(script, /sed --in-place/);
  assert.match(script, /chmod 0600 "\$\{controller_environment\}"/);
  assert.match(script, /foundation-outputs\.json/);
  assert.match(script, /chmod 0600 "\$\{foundation_outputs\}"/);
});

test("isolates the shared harness build from controller credentials", () => {
  const buildPath = fileURLToPath(
    new URL("../controller/datafusion-build", import.meta.url),
  );
  execFileSync("bash", ["-n", buildPath]);
  const build = readFileSync(buildPath, "utf8");
  assert.match(build, /InaccessiblePaths=\/var\/lib\/datafusion-pr-bot/);
  assert.match(
    build,
    /find -P "\$\{source_root\}" -type f -exec chmod g\+r,o-rwx/,
  );
  assert.match(
    build,
    /PATH=\/var\/lib\/datafusion-pr-build\/\.cargo\/bin:\/usr\/local\/bin:\/usr\/bin/,
  );
  assert.match(
    build,
    /toolchain_file=\/etc\/datafusion-pr-bot\/rust-toolchain/,
  );
  assert.match(build, /RUSTUP_TOOLCHAIN="\$\{toolchain\}"/);
  assert.match(build, /XDG_CACHE_HOME="\$\{cargo_home\}"/);
  assert.match(build, /nameserver.*\/etc\/resolv\.conf/);
  assert.match(build, /IPAddressAllow="\$\{dns_server\}"/);
  assert.match(build, /PrivateNetwork=yes/);
  assert.match(build, /--offline/);
  assert.match(build, /BindPaths="\$\{lockfile\}:\$\{source_lockfile\}"/);
  assert.doesNotMatch(build, /--locked/);
  assert.match(build, /source_root\}\/Cargo\.toml/);
  assert.match(build, /cargo zigbuild/);
  assert.match(build, /--package datafusion-distributed-remote-worker/);
  assert.match(build, /--bin worker/);
  assert.doesNotMatch(build, /--features/);
  for (const obsolete of [
    "cache-paths",
    "prepare-cache",
    "cargo-fetch",
    "cargo-build",
  ]) {
    assert.equal(
      existsSync(
        fileURLToPath(new URL(`../controller/${obsolete}`, import.meta.url)),
      ),
      false,
    );
  }
});

test("keeps the release and bootstrap Rust toolchain pins synchronized", () => {
  const toolchain = controllerScript("rust-toolchain").trim();
  assert.equal(toolchain, controllerToolVersions.rust);
  assert.match(toolchain, /^\d+\.\d+\.\d+$/);
});
