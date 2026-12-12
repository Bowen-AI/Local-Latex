// Exercise the real first-run installer in disposable storage, including its
// download, checksum, extraction, cleanup and next-launch readiness check.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { RuntimeManager } = require('../out/runtime/runtimeManager');
const { getRuntimeDir } = require('../out/runtime/paths');

async function main() {
  const storagePath = fs.mkdtempSync(path.join(os.tmpdir(), "TeX O'Brien & Co [setup] $test-"));
  try {
    const manager = new RuntimeManager({ storagePath });
    assert.equal(await manager.isReady(), false);
    await manager.ensureRuntime(console.log);
    assert.equal(await new RuntimeManager({ storagePath }).isReady(), true);
    const version = execFileSync(manager.binaryPath, ['--version'], { encoding: 'utf8', timeout: 15000 });
    assert.ok(version.includes(manager.version), version);
    console.log(version.trim());
    for (const name of ['tectonic.zip', 'tectonic.tar.gz', 'extract']) {
      assert.equal(fs.existsSync(path.join(getRuntimeDir(storagePath), name)), false);
    }
  } finally {
    fs.rmSync(storagePath, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
