import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertOwnedExperienceHome, cleanupOwnedTemporaryPath, initializeExperienceHome, isInside, rollbackExperience, archiveExtractionEnv, toGnuTarPath, safeChildEnv, seedExperienceData, startExperience, stopExperience, validateExperienceHome, acquireOperationLock, verifyOwnedServiceProcess } from './experience-manager.mjs';

const root = mkdtempSync(join(tmpdir(), 'tiku-experience-manager-'));
try {
  assert.equal(verifyOwnedServiceProcess(0, 18765, join(root, 'missing-service.js')), false);
  if (process.platform === 'win32') {
    const portServer = net.createServer();
    await new Promise((resolve, reject) => { portServer.once('error', reject); portServer.listen(0, '127.0.0.1', resolve); });
    const probePort = portServer.address().port;
    await new Promise((resolve, reject) => portServer.close((error) => error ? reject(error) : resolve()));
    const probeScript = join(root, 'owned-service-probe.mjs');
    writeFileSync(probeScript, "import { createServer } from 'node:http'; createServer((req, res) => res.end('ok')).listen(Number(process.argv[2]), '127.0.0.1');");
    const probeChild = spawn(process.execPath, [probeScript, String(probePort)], { windowsHide: true, stdio: 'ignore' });
    try {
      let listening = false;
      for (let attempt = 0; attempt < 40 && !listening; attempt++) {
        listening = await new Promise((resolve) => {
          const socket = net.createConnection({ host: '127.0.0.1', port: probePort });
          socket.once('connect', () => { socket.destroy(); resolve(true); });
          socket.once('error', () => resolve(false));
        });
        if (!listening) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(listening, true, 'synthetic owned-service probe must start');
      assert.equal(verifyOwnedServiceProcess(probeChild.pid, probePort, probeScript), true);
      assert.equal(verifyOwnedServiceProcess(probeChild.pid, probePort === 65535 ? 65534 : probePort + 1, probeScript), false);
      assert.equal(verifyOwnedServiceProcess(probeChild.pid, probePort, join(root, 'wrong-service.mjs')), false);
    } finally {
      spawnSync('taskkill', ['/PID', String(probeChild.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    }
  }


  // 跨进程互斥：持锁子进程运行期间，第二个进程必须超时拒绝；持锁进程退出后可安全回收。
  const lockHome = join(root, 'lock-home');
  mkdirSync(lockHome);
  // 恢复门存在时不得绕过回收流程创建新锁；超时应 fail closed。
  const recoveryGate = join(lockHome, '.experience-manager.lock.recovery');
  mkdirSync(recoveryGate);
  await assert.rejects(() => acquireOperationLock(lockHome, 'during-recovery', { waitMs: 50, pollMs: 10 }),
    (error) => error.code === 'EXPERIENCE_LOCK_BUSY');
  assert.equal(existsSync(join(lockHome, '.experience-manager.lock')), false);
  rmdirSync(recoveryGate);
  const lockModuleUrl = new URL('./experience-manager.mjs', import.meta.url).href;
  const holderCode = `const { acquireOperationLock } = await import(${JSON.stringify(lockModuleUrl)}); await acquireOperationLock(process.argv[1], 'synthetic-holder'); console.log('LOCKED'); await new Promise((resolve) => process.stdin.once('data', resolve));`;
  const holder = spawn(process.execPath, ['--input-type=module', '-e', holderCode, lockHome], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let holderOutput = '';
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('lock holder did not acquire lock')), 10000);
    holder.stdout.on('data', (chunk) => {
      holderOutput += chunk.toString();
      if (holderOutput.includes('LOCKED')) { clearTimeout(timeout); resolve(); }
    });
    holder.once('error', (error) => { clearTimeout(timeout); reject(error); });
    holder.once('exit', (code) => { if (code !== 0) { clearTimeout(timeout); reject(new Error('lock holder exited: ' + code)); } });
  });
  try {
    await assert.rejects(() => acquireOperationLock(lockHome, 'synthetic-contender', { waitMs: 3000, pollMs: 50 }),
      (error) => error.code === 'EXPERIENCE_LOCK_BUSY');
  } finally {
    // Always release the test child, even if the assertion fails.
    holder.stdin.end('exit');
  }
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('lock holder did not exit after stdin close')), 10000);
    holder.once('error', (error) => { clearTimeout(timeout); reject(error); });
    holder.once('exit', (code) => {
      clearTimeout(timeout);
      code === 0 ? resolve() : reject(new Error('lock holder exit: ' + code));
    });
  });
  const recoveredLock = await acquireOperationLock(lockHome, 'after-holder-exit', { waitMs: 1000, pollMs: 10 });
  recoveredLock.release();
  assert.equal(existsSync(join(lockHome, '.experience-manager.lock')), false);

  // 同 PID 但启动身份不同代表 PID 已被重用；只回收经进程启动时间证明为陈旧的锁。
  const reusedPidLock = join(lockHome, '.experience-manager.lock');
  mkdirSync(reusedPidLock);
  writeFileSync(join(reusedPidLock, 'owner.json'), JSON.stringify({
    pid: process.pid, processStartToken: 'definitely-not-this-process-start', token: '12345678-1234-1234-1234-123456789012',
    operation: 'synthetic-stale-pid-reuse',
  }));
  const afterPidReuse = await acquireOperationLock(lockHome, 'after-pid-reuse', { waitMs: 1000, pollMs: 10 });
  afterPidReuse.release();
  assert.equal(existsSync(reusedPidLock), false);

  // 不自动回收缺少 owner.json 的半初始化锁，避免删除刚创建但尚未写完的锁。
  const incompleteLock = join(lockHome, '.experience-manager.lock');
  mkdirSync(incompleteLock);
  await assert.rejects(() => acquireOperationLock(lockHome, 'incomplete-lock', { waitMs: 50, pollMs: 10 }),
    (error) => error.code === 'EXPERIENCE_LOCK_BUSY');
  rmdirSync(incompleteLock);

  // 锁目录若被替换为 junction/symlink，必须拒绝进入，也不能触碰目标目录。
  const lockTarget = join(lockHome, 'lock-target');
  mkdirSync(lockTarget);
  symlinkSync(lockTarget, incompleteLock, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(() => acquireOperationLock(lockHome, 'linked-lock', { waitMs: 50, pollMs: 10 }),
    (error) => error.code === 'EXPERIENCE_LOCK_UNSAFE');
  assert.equal(existsSync(lockTarget), true);
  assert.equal(existsSync(join(lockTarget, 'owner.json')), false);

  const app = join(root, 'app'), home = join(root, 'experience');
  mkdirSync(app);
  assert.equal(validateExperienceHome(home, app), home);
  // 临时目录清理逐项执行，并且只允许删除本管理器命名的 releases 直接子项。
  const cleanupReleases = join(root, 'cleanup-releases');
  const cleanupStage = join(cleanupReleases, '.staging-12345-12345678-1234-1234-1234-123456789012');
  mkdirSync(join(cleanupStage, 'nested'), { recursive: true });
  for (let i = 0; i < 75; i++) writeFileSync(join(cleanupStage, 'nested', 'file-' + i + '.txt'), 'temporary');
  cleanupOwnedTemporaryPath(cleanupStage, cleanupReleases);
  assert.equal(existsSync(cleanupStage), false);
  const protectedCleanup = join(cleanupReleases, 'keep-me');
  mkdirSync(protectedCleanup, { recursive: true });
  writeFileSync(join(protectedCleanup, 'keep.txt'), 'protected');
  assert.throws(() => cleanupOwnedTemporaryPath(protectedCleanup, cleanupReleases), /拒绝删除/);
  assert.equal(readFileSync(join(protectedCleanup, 'keep.txt'), 'utf8'), 'protected');

  initializeExperienceHome(home);
  assertOwnedExperienceHome(home);
  const foreignHome = join(root, 'foreign-home');
  mkdirSync(foreignHome);
  writeFileSync(join(foreignHome, 'keep.txt'), 'do not touch');
  assert.throws(() => initializeExperienceHome(foreignHome), /已存在其他文件且没有本管理器标记/);
  assert.equal(readFileSync(join(foreignHome, 'keep.txt'), 'utf8'), 'do not touch');
  assert.throws(() => assertOwnedExperienceHome(foreignHome), /缺少有效的本管理器所有权标记/);
  assert.throws(() => validateExperienceHome(join(app, 'inside'), app), /必须与当前代码目录完全分离/);
  const junction = join(root, 'app-junction');
  symlinkSync(app, junction, 'junction');
  assert.throws(() => validateExperienceHome(join(junction, 'experience'), app), /符号链接或目录联接/);
  assert.equal(isInside(home, join(home, 'data')), true);
  assert.equal(isInside(home, join(root, 'other')), false);
  const oldSecret = process.env.OPENAI_API_KEY;
  const oldToken = process.env.GH_TOKEN;
  process.env.OPENAI_API_KEY = 'synthetic-secret';
  process.env.GH_TOKEN = 'synthetic-token';
  const childEnv = safeChildEnv({ PORT: '18765' });
  assert.equal(childEnv.PORT, '18765');
  assert.equal(childEnv.OPENAI_API_KEY, undefined);
  assert.equal(childEnv.GH_TOKEN, undefined);
  const archiveEnv = archiveExtractionEnv('C:\\Program Files\\Git\\usr\\bin\\tar.exe', 'C:\\Windows\\System32');
  const archivePathKey = Object.keys(archiveEnv).find((key) => key.toLowerCase() === 'path');
  assert.ok(archivePathKey);
  assert.ok(archiveEnv[archivePathKey].includes('C:\\Program Files\\Git\\usr\\bin'));
  assert.ok(archiveEnv[archivePathKey].includes('C:\\Windows\\System32'));
  assert.equal(archiveEnv.OPENAI_API_KEY, undefined);
  assert.equal(archiveEnv.GH_TOKEN, undefined);
  assert.equal(toGnuTarPath('C:\\Users\\win10\\AppData\\Local\\Temp\\archive.tar.gz'), 'C:/Users/win10/AppData/Local/Temp/archive.tar.gz');
  assert.equal(toGnuTarPath('C:/already/normalized/path'), 'C:/already/normalized/path');
  if (oldSecret === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = oldSecret;
  if (oldToken === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = oldToken;

  const data = seedExperienceData(join(home, 'data'));
  assert.equal(JSON.parse(readFileSync(data.stateFile, 'utf8')).users.length, 0);
  const db = new DatabaseSync(data.dbFile, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.equal(JSON.parse(db.prepare('SELECT json FROM state WHERE id=1').get().json).users.length, 0);
  } finally { db.close(); }
  const changed = JSON.parse(readFileSync(data.stateFile, 'utf8'));
  changed.users.push({ id: 'synthetic-user' });
  writeFileSync(data.stateFile, JSON.stringify(changed));
  assert.throws(() => seedExperienceData(data.dataDir), /不一致/);
  const writable = new DatabaseSync(data.dbFile);
  try { writable.prepare('UPDATE state SET json=? WHERE id=1').run(JSON.stringify(changed)); }
  finally { writable.close(); }
  seedExperienceData(data.dataDir);
  assert.equal(JSON.parse(readFileSync(data.stateFile, 'utf8')).users[0].id, 'synthetic-user');
  const partial = join(home, 'partial-data');
  mkdirSync(partial);
  writeFileSync(join(partial, 'state.json'), '{"users":[]}');
  assert.throws(() => seedExperienceData(partial), /只存在其中一个/);
  const danglingDbDir = join(home, 'dangling-db-data');
  mkdirSync(danglingDbDir);
  writeFileSync(join(danglingDbDir, 'state.json'), '{"users":[]}');
  // 用目录联接模拟数据库路径上的符号链接：Windows 普通用户可创建 junction，
  // 不要求开启开发者模式或提升权限；lstatSync 仍会将该路径识别为链接并拒绝。
  const outsideDbDir = join(root, 'outside-db-target');
  mkdirSync(outsideDbDir);
  const linkedDbPath = join(danglingDbDir, 'state.db');
  symlinkSync(outsideDbDir, linkedDbPath, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => seedExperienceData(danglingDbDir), /数据库不是普通文件/);
  assert.equal(existsSync(join(outsideDbDir, 'state.db')), false);
  const brokenKeyDir = join(home, 'broken-key-data');
  mkdirSync(brokenKeyDir);
  writeFileSync(join(brokenKeyDir, 'ai-setup.json'), '{}');
  assert.throws(() => seedExperienceData(brokenKeyDir), /独立密钥缺失/);
  const rollbackHome = join(root, 'rollback-home');
  initializeExperienceHome(rollbackHome);
  const releases = join(rollbackHome, 'releases');
  const oldRelease = join(releases, 'old-sha');
  const newRelease = join(releases, 'new-sha');
  mkdirSync(join(oldRelease, 'server', 'src'), { recursive: true });
  mkdirSync(join(newRelease, 'server', 'src'), { recursive: true });
  writeFileSync(join(oldRelease, 'server', 'src', 'app.js'), '// synthetic');
  writeFileSync(join(newRelease, 'server', 'src', 'app.js'), '// synthetic');
  writeFileSync(join(rollbackHome, 'active.json'), JSON.stringify({ sha: 'new', releaseDir: newRelease }));
  writeFileSync(join(rollbackHome, 'previous.json'), JSON.stringify({ sha: 'old', releaseDir: oldRelease }));
  const rolled = await rollbackExperience({ home: rollbackHome });
  assert.equal(rolled.sha, 'old');
  assert.equal(rolled.dataDir, join(rollbackHome, 'data'));
  assert.equal(JSON.parse(readFileSync(join(rollbackHome, 'active.json'), 'utf8')).sha, 'old');
  assert.equal(JSON.parse(readFileSync(join(rollbackHome, 'previous.json'), 'utf8')).sha, 'new');
  assert.equal(existsSync(join(rollbackHome, '.experience-manager.lock')), false, 'lock must release after rollback');
  // 端口占用必须拒绝启动，不尝试连接或终止占用端口的未知服务。
  const portHome = join(root, 'port-home');
  initializeExperienceHome(portHome);
  const portReleases = join(portHome, 'releases');
  const portRelease = join(portReleases, 'test-release');
  mkdirSync(join(portRelease, 'server', 'src'), { recursive: true });
  mkdirSync(join(portHome, 'data'), { recursive: true });
  mkdirSync(join(portHome, 'logs'), { recursive: true });
  writeFileSync(join(portRelease, 'server', 'src', 'app.js'), '// synthetic');
  writeFileSync(join(portHome, 'active.json'), JSON.stringify({ sha: 'test', releaseDir: portRelease }));
  // A second start with alternate ports must not overwrite the first instance's runtime record.
  const existingRuntime = { instanceId: '12345678-1234-1234-1234-123456789012', sha: 'a'.repeat(40), apiPid: 12345, webPid: 12346, apiPort: 18765, webPort: 15177 };
  const runtimeFile = join(portHome, 'runtime.json');
  writeFileSync(runtimeFile, JSON.stringify(existingRuntime));
  await assert.rejects(() => startExperience({ home: portHome, apiPort: 18766, webPort: 15178 }), /已有体验运行记录/);
  assert.deepEqual(JSON.parse(readFileSync(runtimeFile, 'utf8')), existingRuntime, 'existing runtime record must remain unchanged');
  rmSync(runtimeFile);
  const occupied = net.createServer();
  await new Promise((resolve, reject) => { occupied.once('error', reject); occupied.listen(0, '127.0.0.1', resolve); });
  const occupiedPort = occupied.address().port;
  try {
    await assert.rejects(() => startExperience({ home: portHome, apiPort: occupiedPort, webPort: occupiedPort === 15177 ? 15178 : 15177 }), /已被占用/);
  } finally { await new Promise((resolve) => occupied.close(resolve)); }
  assert.equal(existsSync(join(portHome, '.experience-manager.lock')), false, 'lock must release after failed start');

  // 服务身份不匹配时 stop 必须拒绝，不能误杀未知进程。
  const stopHome = join(root, 'stop-home');
  initializeExperienceHome(stopHome);
  const apiProbe = createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ instanceId: 'other-instance' })); });
  const webProbe = createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ instanceId: 'other-instance' })); });
  await Promise.all([
    new Promise((resolve) => apiProbe.listen(0, '127.0.0.1', resolve)),
    new Promise((resolve) => webProbe.listen(0, '127.0.0.1', resolve)),
  ]);
  // Supply the referenced release so stop reaches the intended service-identity rejection path.
  mkdirSync(join(stopHome, 'releases', 'a'.repeat(40)), { recursive: true });
  writeFileSync(join(stopHome, 'runtime.json'), JSON.stringify({
    instanceId: '12345678-1234-1234-1234-123456789012', sha: 'a'.repeat(40),
    apiPid: process.pid, webPid: process.ppid,
    apiPort: apiProbe.address().port, webPort: webProbe.address().port,
  }));
  try {
    await assert.rejects(() => stopExperience({ home: stopHome }), /服务身份与体验记录不一致/);
    process.kill(process.pid, 0);
    const malformedHome = join(root, 'malformed-runtime-home');
    initializeExperienceHome(malformedHome);
    writeFileSync(join(malformedHome, 'runtime.json'), JSON.stringify({
      instanceId: '12345678-1234-1234-1234-123456789012',
      sha: 'a'.repeat(40), apiPid: process.pid, webPid: process.pid,
      apiPort: apiProbe.address().port, webPort: webProbe.address().port,
    }));
    await assert.rejects(() => stopExperience({ home: malformedHome }), /运行记录字段无效或两个进程记录冲突/);
    process.kill(process.pid, 0);
  } finally {
    await Promise.all([
      new Promise((resolve) => apiProbe.close(resolve)),
      new Promise((resolve) => webProbe.close(resolve)),
    ]);
  }
  const formal = join(root, 'formal-data');
  mkdirSync(formal);
  const marker = join(formal, 'do-not-touch.txt');
  writeFileSync(marker, 'protected');
  seedExperienceData(data.dataDir);
  assert.equal(readFileSync(marker, 'utf8'), 'protected');
  console.log('experience manager synthetic isolation tests: PASS');
} finally { rmSync(root, { recursive: true, force: true }); }
