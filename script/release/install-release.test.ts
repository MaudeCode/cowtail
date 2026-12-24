import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

const script = resolve(import.meta.dirname, "../../install-release");
const tag = "v1.2.3";
const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "cowtail-install-release-"));
  tempRoots.push(root);
  const bin = join(root, "bin");
  const home = join(root, "home");
  const checkout = join(root, "checkout");
  for (const dir of [bin, home, checkout]) mkdirSync(dir);

  const installer = join(checkout, "install-release");
  copyFileSync(script, installer);
  const callback = join(bin, "activate plugin");
  const env = {
    HOME: home,
    PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Release fixture",
    GIT_AUTHOR_EMAIL: "release@example.test",
    GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
    GIT_COMMITTER_NAME: "Release fixture",
    GIT_COMMITTER_EMAIL: "release@example.test",
    GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
    CLI_ARGS: join(root, "cli-args"),
    CALLBACK_ARGS: join(root, "callback-args"),
    FIXTURE_TAG: tag,
  };
  writeFileSync(
    join(bin, "npm"),
    `#!/bin/sh
set -eu
printf '%s\n' "$@" >> "$CLI_ARGS"
if [ "$1" = view ]; then
  lookups=$(grep -c '^view$' "$CLI_ARGS")
  [ "$lookups" -gt "\${REGISTRY_MISSES:-0}" ] || exit 1
  printf '%s\n' "\${FIXTURE_TAG#v}"
  exit 0
fi
[ "$1" = install ]
package="$HOME/.local/share/cowtail-cli/lib/node_modules/@maudecode/cowtail-cli/dist"
mkdir -p "$package"
printf 'console.log("%s");\n' "$FIXTURE_TAG" > "$package/cowtail.js"
`,
    { mode: 0o755 },
  );
  writeFileSync(join(bin, "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(
    callback,
    `#!/bin/sh
printf '%s\n' "$@" >> "$CALLBACK_ARGS"
printf '%s' "\${CALLBACK_OUTPUT:-}"
exit "\${CALLBACK_STATUS:-0}"
`,
    { mode: 0o755 },
  );

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: checkout, env, encoding: "utf8" }).trim();
  git("init", "--quiet", "--initial-branch=main");
  git("add", "install-release");
  git("commit", "--quiet", "-m", "Earlier checkout");
  git("tag", "v9.0.0");
  git("commit", "--quiet", "--allow-empty", "-m", "Checkout to install");
  git("tag", "-a", tag, "-m", "Fixture release");
  git("checkout", "--quiet", "--detach", tag);

  const args = (path: string) =>
    existsSync(path) ? readFileSync(path, "utf8").trimEnd().split("\n") : [];
  const run = (overrides: Record<string, string | undefined> = {}) => {
    const result = spawnSync("/bin/sh", [installer], {
      cwd: root,
      env: { ...env, ...overrides },
      encoding: "utf8",
      timeout: 15_000,
    });
    if (result.error) throw result.error;
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      cliArgs: args(env.CLI_ARGS),
      callbackArgs: args(env.CALLBACK_ARGS),
    };
  };
  const plugin = (overrides: Record<string, string | undefined> = {}) =>
    run({
      COWTAIL_DEPLOY_TARGET: "hermes-plugin",
      COWTAIL_HERMES_PLUGIN_INSTALLER: callback,
      ...overrides,
    });
  // The real Node, reporting itself as `version` installed under its own version directory.
  const nodes = join(root, "node");
  const installNode = (version: string) => {
    const nodeBin = join(nodes, version, "bin");
    const node = join(nodeBin, "node");
    const identity = join(nodes, version, "identity.cjs");
    mkdirSync(nodeBin, { recursive: true });
    writeFileSync(
      identity,
      `process.execPath = ${JSON.stringify(node)};
Object.defineProperty(process, "versions", {
  value: { ...process.versions, node: ${JSON.stringify(version)} },
});
`,
    );
    writeFileSync(node, `#!/bin/sh\nexec "${process.execPath}" --require "${identity}" "$@"\n`, {
      mode: 0o755,
    });
    return { node, PATH: `${nodeBin}:${env.PATH}` };
  };
  return { git, home, nodes, installNode, run, plugin };
}

describe("install-release", () => {
  test("revalidates registry metadata and installs the exact CLI version by default", () => {
    const { home, run } = fixture();
    expect(run()).toMatchObject({
      status: 0,
      stdout: `install-release: cowtail ${tag} installed\n`,
      cliArgs: [
        "view",
        "--prefer-online",
        "--fetch-retries=0",
        "--fetch-timeout=10000",
        "@maudecode/cowtail-cli@1.2.3",
        "version",
        "install",
        "--global",
        "--prefix",
        join(home, ".local/share/cowtail-cli"),
        "--prefer-online",
        "--no-audit",
        "--no-fund",
        "@maudecode/cowtail-cli@1.2.3",
      ],
      callbackArgs: [],
    });
  });

  test("waits for the registry to list the tagged version before installing", () => {
    const { run } = fixture();
    const result = run({ REGISTRY_MISSES: "1" });
    expect(result.status).toBe(0);
    expect(result.cliArgs.filter((arg) => arg === "view" || arg === "install")).toEqual([
      "view",
      "view",
      "install",
    ]);
  });

  test("refuses to install when the tagged version stays unavailable", () => {
    const { run } = fixture();
    const result = run({ REGISTRY_MISSES: "20" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("npm did not list @maudecode/cowtail-cli@1.2.3");
    expect(result.cliArgs).not.toContain("install");
    expect(result.cliArgs.filter((arg) => arg === "view")).toHaveLength(20);
  });

  test("keeps the installed CLI running after a Node patch upgrade removes the old version", () => {
    const { home, nodes, installNode, run } = fixture();
    const { PATH } = installNode("26.14.0");
    const major = join(nodes, "26");
    symlinkSync("26.14.0", major);
    expect(run({ PATH }).status).toBe(0);

    installNode("26.15.1");
    rmSync(major);
    symlinkSync("26.15.1", major);
    rmSync(join(nodes, "26.14.0"), { recursive: true });
    const cowtail = join(home, ".local/bin/cowtail");
    expect(spawnSync(cowtail, ["--version"], { encoding: "utf8" })).toMatchObject({
      status: 0,
      stdout: `${tag}\n`,
    });
    expect(readFileSync(cowtail, "utf8")).toContain(`exec "${major}/bin/node" `);
  });

  test.each([
    ["is missing", undefined],
    ["runs another major", "24.22.2"],
  ])("pins the exact Node when the major-version link %s", (_, linked) => {
    const { home, nodes, installNode, run } = fixture();
    const { node, PATH } = installNode("26.14.0");
    if (linked) {
      installNode(linked);
      symlinkSync(linked, join(nodes, "26"));
    }
    expect(run({ PATH }).status).toBe(0);
    expect(readFileSync(join(home, ".local/bin/cowtail"), "utf8")).toContain(`exec "${node}" `);
  });

  test("hands off the checked-out tag and full commit without installing the CLI", () => {
    const { git, plugin } = fixture();
    expect(plugin({ CALLBACK_OUTPUT: "activated\n" })).toMatchObject({
      status: 0,
      stdout: "activated\n",
      cliArgs: [],
      callbackArgs: ["--tag", tag, "--commit", git("rev-parse", "HEAD")],
    });
  });

  test("accepts a silent no-op from the callback", () => {
    const { plugin } = fixture();
    const result = plugin();
    expect(result).toMatchObject({ status: 0, stdout: "", cliArgs: [] });
    expect(result.callbackArgs).not.toHaveLength(0);
  });

  test("propagates a failed activation's exit status", () => {
    const { plugin } = fixture();
    expect(plugin({ CALLBACK_STATUS: "23" })).toMatchObject({
      status: 23,
      stdout: "",
      cliArgs: [],
    });
  });

  test.each([
    ["missing", undefined],
    ["relative", "bin/activate plugin"],
    ["a directory", null],
  ])("refuses a callback that is %s", (_, callback) => {
    const { home, plugin } = fixture();
    expect(
      plugin({ COWTAIL_HERMES_PLUGIN_INSTALLER: callback === null ? home : callback }),
    ).toMatchObject({
      status: 1,
      stderr: expect.stringContaining(
        "COWTAIL_HERMES_PLUGIN_INSTALLER must name an absolute executable file",
      ),
      cliArgs: [],
      callbackArgs: [],
    });
  });

  test.each([
    ["untagged", undefined],
    ["tagged only as a prerelease", "v1.2.4-rc.1"],
    ["tagged with an invalid version", "v1.2.4.5"],
  ])("refuses a detached commit that is %s", (_, otherTag) => {
    const { git, plugin } = fixture();
    git("commit", "--quiet", "--allow-empty", "-m", "Unreleased checkout");
    if (otherTag) git("tag", otherTag);
    expect(plugin()).toMatchObject({
      status: 1,
      stderr: expect.stringContaining("HEAD must have exactly one stable vX.Y.Z tag"),
      cliArgs: [],
      callbackArgs: [],
    });
  });

  test("refuses an ambiguous stable release identity", () => {
    const { git, plugin } = fixture();
    git("tag", "v1.2.4");
    expect(plugin()).toMatchObject({
      status: 1,
      stderr: expect.stringContaining("HEAD must have exactly one stable vX.Y.Z tag"),
      cliArgs: [],
      callbackArgs: [],
    });
  });

  test("refuses a branch checkout even when its commit has a stable tag", () => {
    const { git, plugin } = fixture();
    git("checkout", "--quiet", "main");
    expect(plugin()).toMatchObject({
      status: 1,
      stderr: expect.stringContaining(
        "Hermes plugin installation requires a detached release checkout",
      ),
      cliArgs: [],
      callbackArgs: [],
    });
  });

  test("refuses an unknown target without installing either one", () => {
    const { run } = fixture();
    expect(run({ COWTAIL_DEPLOY_TARGET: "hermes" })).toMatchObject({
      status: 1,
      stderr: expect.stringContaining("unknown COWTAIL_DEPLOY_TARGET 'hermes'"),
      cliArgs: [],
      callbackArgs: [],
    });
  });
});
