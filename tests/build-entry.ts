import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Run the actual package build command and shell bootstrap in an isolated checkout.
// Only external tool installation and the final compile/check steps are simulated.
const root = resolve(dirname(fileURLToPath(import.meta.url)), ".."),
  temporary = await mkdtemp(join(tmpdir(), "xboard-build-entry-"));
const lookup = spawnSync("bun", ["-e", "console.log(process.execPath)"], {
  encoding: "utf8",
});
assert.equal(lookup.status, 0, lookup.stderr);
const realBun = lookup.stdout.trim(),
  realNode = process.execPath;
const packageJson = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  ),
  expectedBun = packageJson.packageManager.split("@")[1],
  expectedNode = (await readFile(join(root, ".node-version"), "utf8")).trim(),
  shell = await readFile(join(root, "scripts/build-ci.sh"), "utf8");
assert.equal(packageJson.scripts.build, "bash scripts/build-ci.sh");
assert.equal(packageJson.scripts["build:cloud"], "bun run build");
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
let cases = 0;

interface ScenarioOptions {
  bun?: "old" | "missing" | "current";
  missingRust?: boolean;
  missingWasm?: boolean;
  oldWasm?: boolean;
  wrongNode?: boolean;
  fail?: string;
  alias?: boolean;
  args?: string[];
}
interface BuildEvent {
  tool: string;
  args: string[];
  step?: string;
}
async function scenario(name: string, options: ScenarioOptions = {}) {
  const directory = join(temporary, String(++cases)),
    checkout = join(directory, "checkout"),
    bin = join(directory, "bin"),
    bunInstall = join(directory, "bun-toolchain"),
    cargoHome = join(directory, "cargo-toolchain"),
    log = join(directory, "commands.jsonl"),
    driver = join(bin, "driver.cjs");
  for (const path of [
    checkout,
    bin,
    join(checkout, "scripts"),
    join(bunInstall, "bin"),
    join(cargoHome, "bin"),
  ])
    await mkdir(path, { recursive: true });
  await writeFile(join(checkout, "package.json"), JSON.stringify(packageJson));
  await writeFile(join(checkout, ".node-version"), expectedNode + "\n");
  await writeFile(join(checkout, "scripts/build-ci.sh"), shell);
  const stage = `import {appendFileSync,mkdirSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
const step=process.argv[1].endsWith('/build.ts')?'compile':process.argv[1].endsWith('/preflight.ts')?'preflight':'schema';
appendFileSync(process.env.BUILD_ENTRY_LOG,JSON.stringify({tool:'stage',step,args:process.argv.slice(2)})+'\\n');
if(process.env.BUILD_ENTRY_FAIL===step)throw new Error('fixture failure '+step);
if(step==='compile'){mkdirSync('build',{recursive:true});writeFileSync('build/release.json',JSON.stringify({fixture:true}));}
if(step==='preflight'&&!existsSync('build/release.json'))throw new Error('missing release');
`;
  for (const file of ["build.ts", "check-schema.ts", "preflight.ts"])
    await writeFile(join(checkout, "scripts", file), stage);
  // A restricted PATH cannot accidentally find the host's Rust, curl or package installers.
  for (const tool of ["bash", "sh", "cat", "dirname"])
    await symlink("/usr/bin/" + tool, join(bin, tool));
  const installBun = `${quote(realNode)} ${quote(driver)} install-bun "$@"\n`,
    installRust = `${quote(realNode)} ${quote(driver)} install-rust "$@"\n`;
  await writeFile(
    driver,
    `#!${realNode}\n` +
      String.raw`
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const args=process.argv.slice(2), tool=path.basename(process.argv[1])==='driver.cjs'?args.shift():path.basename(process.argv[1]);
const env=process.env, record=(extra={})=>fs.appendFileSync(env.BUILD_ENTRY_LOG,JSON.stringify({tool,args,cwd:process.cwd(),...extra})+'\n');
record();
// Flush the diagnostic before exiting; piped console output may still be buffered.
const failure=(step)=>{if(env.BUILD_ENTRY_FAIL===step){fs.writeSync(2,'fixture failure '+step+'\n');process.exit(7);}};
const putTool=(folder,name)=>{const target=path.join(folder,'bin',name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(env.BUILD_ENTRY_DRIVER,target);fs.chmodSync(target,0o755);};
const forward=(command,arguments_,extra={})=>{const r=cp.spawnSync(command,arguments_,{stdio:'inherit',env:{...env,...extra}});if(r.error)throw r.error;process.exit(r.status??1);};
if(tool==='node'){
 if(args[0]==='-p'&&args[1]==='process.versions.node'){console.log(env.BUILD_ENTRY_NODE_VERSION);process.exit(0);}
 forward(env.BUILD_ENTRY_REAL_NODE,args);
}
if(tool==='bun'){
 if(args[0]==='--version'){
   if(process.argv[1].startsWith(env.BUN_INSTALL+path.sep)){console.log(env.BUILD_ENTRY_BUN_VERSION);process.exit(0);}
   if(env.BUILD_ENTRY_OLD_BUN==='missing')process.exit(127);
   console.log(env.BUILD_ENTRY_OLD_BUN);process.exit(0);
 }
 if(args[0]==='install'){if(args.length!==2||args[1]!=='--frozen-lockfile')throw new Error('Unfrozen install');failure('dependencies');process.exit(0);}
 if(args[0]==='run'&&args[1]==='build'){
   const depth=Number(env.BUILD_ENTRY_RECURSION??0);
   if(depth>=1)throw new Error('Recursive build entry');
   forward(env.BUILD_ENTRY_REAL_BUN,args,{BUILD_ENTRY_RECURSION:String(depth+1)});
 }
 if(args[0]==='run'&&['check:schema','scripts/check-schema.ts','scripts/build.ts','preflight','scripts/preflight.ts'].includes(args[1]))forward(env.BUILD_ENTRY_REAL_BUN,args);
 throw new Error('Unexpected Bun command: '+args.join(' '));
}
if(tool==='curl'){
 const url=args.find(v=>v.startsWith('https://'));
 failure('download');
 if(url==='https://bun.sh/install'){process.stdout.write(env.BUILD_ENTRY_INSTALL_BUN);process.exit(0);}
 if(url==='https://sh.rustup.rs'){process.stdout.write(env.BUILD_ENTRY_INSTALL_RUST);process.exit(0);}
 throw new Error('Network escape: '+args.join(' '));
}
if(tool==='install-bun'){failure('install-bun');if(args[0]!=='bun-v'+env.BUILD_ENTRY_BUN_VERSION)throw new Error('Wrong Bun pin');putTool(env.BUN_INSTALL,'bun');process.exit(0);}
if(tool==='install-rust'){failure('install-rust');if(!args.includes('minimal')||!args.includes('stable'))throw new Error('Unexpected Rust installation');putTool(env.CARGO_HOME,'cargo');putTool(env.CARGO_HOME,'rustup');process.exit(0);}
if(tool==='rustup'){failure('toolchain');if(args[0]!=='toolchain'||args[1]!=='install'||args[2]!=='stable'||!args.includes('wasm32-unknown-unknown'))throw new Error('Wrong target/toolchain');process.exit(0);}
if(tool==='cargo'){
 if(args[0]==='install'){
   failure('wasm-install');if(args[1]!=='wasm-pack'||args[args.indexOf('--version')+1]!=='0.15.1'||!args.includes('--locked'))throw new Error('Unexpected unlocked WASM install');
   putTool(env.CARGO_HOME,'wasm-pack');fs.writeFileSync(path.join(env.CARGO_HOME,'wasm-current'),'1');process.exit(0);
 }
 if(['test','clippy'].includes(args[0])){if(!args.includes('--locked'))throw new Error('Unlocked Rust check');failure(args[0]);process.exit(0);}
 throw new Error('Unexpected Cargo command');
}
if(tool==='wasm-pack'){
 if(args.length!==1||args[0]!=='--version')throw new Error('Actual compilation is not allowed in bootstrap tests');
 console.log('wasm-pack '+(fs.existsSync(path.join(env.CARGO_HOME,'wasm-current'))?'0.15.1':env.BUILD_ENTRY_OLD_WASM));process.exit(0);
}
throw new Error('Forbidden external command: '+tool);
`,
    { mode: 0o755 },
  );
  for (const tool of ["node", "bun", "curl", "wget", "wrangler", "bunx"]) {
    await copyFile(driver, join(bin, tool));
    await chmod(join(bin, tool), 0o755);
  }
  if (options.bun !== "missing" && options.bun !== "old") {
    await copyFile(driver, join(bunInstall, "bin/bun"));
    await chmod(join(bunInstall, "bin/bun"), 0o755);
  }
  if (!options.missingRust)
    for (const tool of ["rustup", "cargo"]) {
      await copyFile(driver, join(cargoHome, "bin", tool));
      await chmod(join(cargoHome, "bin", tool), 0o755);
    }
  if (!options.missingWasm) {
    await copyFile(driver, join(cargoHome, "bin/wasm-pack"));
    await chmod(join(cargoHome, "bin/wasm-pack"), 0o755);
  }
  const child = spawn(
    realBun,
    ["run", options.alias ? "build:cloud" : "build", ...(options.args ?? [])],
    {
      cwd: checkout,
      env: {
        ...process.env,
        PATH: bin,
        BUN_INSTALL: bunInstall,
        CARGO_HOME: cargoHome,
        BUILD_ENTRY_LOG: log,
        BUILD_ENTRY_DRIVER: driver,
        BUILD_ENTRY_REAL_BUN: realBun,
        BUILD_ENTRY_REAL_NODE: realNode,
        BUILD_ENTRY_BUN_VERSION: expectedBun,
        BUILD_ENTRY_NODE_VERSION: options.wrongNode ? "0.0.0" : expectedNode,
        BUILD_ENTRY_OLD_BUN: options.bun === "old" ? "0.1.0" : "missing",
        BUILD_ENTRY_OLD_WASM: options.oldWasm ? "0.0.1" : "0.15.1",
        BUILD_ENTRY_INSTALL_BUN: installBun,
        BUILD_ENTRY_INSTALL_RUST: installRust,
        BUILD_ENTRY_FAIL: options.fail ?? "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const code = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(name + " timed out: " + output));
    }, 15000);
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      resolve(code);
    });
  });
  const events = (await readFile(log, "utf8").catch(() => ""))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as BuildEvent);
  assert.ok(
    !events.some(
      (e) =>
        e.tool === "wrangler" || e.tool === "wget" || e.args.includes("deploy"),
    ),
    "No deployment/cloud tools permitted",
  );
  if (options.fail || options.wrongNode || options.args?.length) {
    assert.notEqual(code, 0, output);
    if (options.fail)
      assert.ok(output.includes("fixture failure " + options.fail), output);
    if (options.wrongNode) assert.match(output, /NODE_VERSION/);
    if (options.args?.length) {
      assert.match(output, /Usage: bun run build/);
      assert.equal(events.length, 0, "Arguments fail before any tool checks");
    }
    if (options.fail !== "preflight")
      await assert.rejects(readFile(join(checkout, "build/release.json")), {
        code: "ENOENT",
      });
  } else {
    assert.equal(code, 0, output);
    assert.deepEqual(
      JSON.parse(await readFile(join(checkout, "build/release.json"), "utf8")),
      { fixture: true },
    );
    assert.deepEqual(
      events.filter((e) => e.tool === "stage").map((e) => e.step),
      ["schema", "compile", "preflight"],
    );
    assert.equal(
      events.filter(
        (e) => e.tool === "bun" && e.args[0] === "run" && e.args[1] === "build",
      ).length,
      options.alias ? 1 : 0,
      "Shell must invoke TypeScript directly, never recursively run build",
    );
    const frozen = events.findIndex(
      (e) => e.tool === "bun" && e.args[0] === "install",
    );
    assert.ok(frozen >= 0);
    assert.ok(
      frozen <
        events.findIndex((e) => e.tool === "stage" && e.step === "schema"),
    );
    assert.ok(
      events.findIndex((e) => e.tool === "cargo" && e.args[0] === "test") <
        events.findIndex((e) => e.tool === "stage" && e.step === "compile"),
    );
    assert.ok(
      events.findIndex((e) => e.tool === "cargo" && e.args[0] === "clippy") <
        events.findIndex((e) => e.tool === "stage" && e.step === "compile"),
    );
  }
  console.log("✓ " + name);
  return { events, output };
}
try {
  const ready = await scenario(
    "real bun run build reaches shared shell without reinstalling available tools",
  );
  assert.ok(
    !ready.events.some(
      (e) =>
        e.tool === "curl" ||
        e.tool === "install-bun" ||
        e.tool === "install-rust" ||
        (e.tool === "cargo" && e.args[0] === "install"),
    ),
  );
  const missing = await scenario(
    "missing Bun, Rust and wasm-pack install into explicit isolated tool directories",
    { bun: "missing", missingRust: true, missingWasm: true },
  );
  assert.deepEqual(
    missing.events
      .filter((e) => e.tool === "curl")
      .map((e) => e.args.find((a) => a.startsWith("https://"))),
    ["https://bun.sh/install", "https://sh.rustup.rs"],
  );
  assert.equal(
    missing.events.filter((e) => e.tool === "cargo" && e.args[0] === "install")
      .length,
    1,
  );
  const stale = await scenario(
    "mismatched Bun and wasm-pack are upgraded to repository pins",
    { bun: "old", oldWasm: true },
  );
  assert.equal(stale.events.filter((e) => e.tool === "install-bun").length, 1);
  assert.equal(
    stale.events.filter((e) => e.tool === "cargo" && e.args[0] === "install")
      .length,
    1,
  );
  await scenario(
    "legacy build:cloud alias forwards once to the same real package entry",
    { alias: true },
  );
  await scenario("extra build arguments stop before downloads or tool checks", {
    args: ["--unexpected"],
  });
  const nodeFailure = await scenario(
    "incorrect Node version stops before installing dependencies",
    { wrongNode: true },
  );
  assert.ok(
    !nodeFailure.events.some((e) => e.tool === "curl" || e.tool === "bun"),
  );
  for (const fail of [
    "download",
    "install-rust",
    "toolchain",
    "wasm-install",
    "dependencies",
    "schema",
    "test",
    "clippy",
    "compile",
  ]) {
    const result = await scenario(
      `failure at ${fail} stops the pipeline without a release`,
      {
        fail,
        ...(fail === "download"
          ? { bun: "missing" }
          : fail === "install-rust"
            ? { missingRust: true }
            : fail === "wasm-install"
              ? { missingWasm: true }
              : {}),
      },
    );
    assert.ok(
      !result.events.some((e) => e.tool === "stage" && e.step === "preflight"),
    );
  }
  console.log(
    `Build entry regression passed: ${cases} isolated scenarios; no downloads, deployments or real compilation.`,
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
