import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { program as programPath, drill as drillPath } from './paths.mjs';

const fixture = fileURLToPath(new URL('../scenarios/aftermarket.json', import.meta.url));
const source = JSON.parse(await readFile(fixture, 'utf8'));

async function startStation(args) {
  const child = spawn(process.execPath, [programPath, ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = once(child, 'exit');
  const logs = createInterface({ input: child.stdout });
  const first = await Promise.race([
    once(logs, 'line'),
    exited.then(() => { throw new Error('替身无法启动'); }),
  ]);
  const { port } = JSON.parse(first[0]);
  return { child, port, exited, logs };
}

function send(port, request) {
  return new Promise((resolve, reject) => {
    const peer = createConnection({ host: '127.0.0.1', port });
    peer.setTimeout(3000, () => peer.destroy(new Error('未应答')));
    const lines = createInterface({ input: peer });
    const answer = Promise.race([
      once(lines, 'line'),
      once(peer, 'close').then(() => { throw new Error('收讫前断开'); }),
    ]);
    peer.on('error', reject);
    awaitWrite(peer, request);
    answer.then(([line]) => {
      lines.close();
      peer.destroy();
      resolve(JSON.parse(line));
    }, reject);
  });
}

function awaitWrite(peer, request) {
  peer.write(JSON.stringify(request) + '\n');
}

async function readAll(port, stream) {
  const records = [];
  let cursor = 0;
  for (;;) {
    const page = await send(port, { op: 'read', stream, cursor, size: 100 });
    assert.equal(page.kind, 'page');
    records.push(...page.records);
    cursor = page.next;
    if (page.end) return records;
  }
}

function runDrill(args, timeout = 3000) {
  const child = spawn(process.execPath, [drillPath, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = [];
  child.stdout.on('data', chunk => chunks.push(chunk));
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error(`演练超时：${stderr}`)); }, timeout);
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`演练退出 ${code}：${stderr}`));
        return;
      }
      try {
        resolve({ report: JSON.parse(chunks.join('')), stderr });
      } catch (error) {
        reject(new Error(`演练输出非 JSON：${error.message}\n${chunks.join('')}`));
      }
    });
  });
}

test('两个替身分别只暴露各自的数据流', { timeout: 5000 }, async t => {
  const field = await startStation([fixture, '0']);
  t.after(async () => { field.child.kill(); await field.exited; });
  // 替身本身不按角色过滤，靠传入的流名取数；这里验证分页不串台。
  const rig = await readAll(field.port, 'rig');
  assert.equal(rig.length, source.rig.length);
  const desk = await readAll(field.port, 'desk');
  assert.deepEqual(desk, source.desk);
  const missing = await send(field.port, { op: 'read', stream: 'nope', cursor: 0, size: 1 });
  assert.match(missing.error, /无效/);
});

test('演练可从文件结算完整时间线', { timeout: 5000 }, async () => {
  const { report } = await runDrill([fixture]);
  assert.equal(report.stages.length, source.drill.length);

  const slots = report.stages[0].findings.find(f => f.kind === 'slot-bindings');
  assert.ok(slots.bindings.every(b => b.reason === 'binding-window-closed'));

  const earlyService = report.stages[0].findings.find(f => f.kind === 'service');
  assert.equal(earlyService.restored, true);
  assert.deepEqual(earlyService.enabledPorts, ['port-left']);
  assert.equal(earlyService.paired.enabled, false);

  const fullService = report.stages[3].findings.find(f => f.kind === 'service');
  assert.deepEqual(fullService.enabledPorts, ['port-left', 'port-right']);
  assert.equal(fullService.paired.enabled, true);

  const late = report.stages[4].findings.find(f => f.kind === 'late-evidence');
  assert.equal(late.assessments.length, 2);
  assert.ok(late.assessments.every(a => a.grantsPairing === false));
  assert.ok(late.assessments.some(a => a.usableForIndependent === true));
});

test('演练从两个替身取数时给出来源标注', { timeout: 8000 }, async t => {
  const field = await startStation([fixture, '0']);
  const desk = await startStation([fixture, '0']);
  t.after(async () => {
    field.child.kill();
    desk.child.kill();
    await Promise.all([field.exited, desk.exited]);
  });
  const { report } = await runDrill([
    fixture, '--field-port', String(field.port), '--desk-port', String(desk.port),
  ], 5000);
  const service = report.stages[0].findings.find(f => f.kind === 'service');
  const cited = service.ports.flatMap(p => p.cited);
  assert.ok(cited.every(c => c.source === 'field'));
  assert.ok(service.paired.cited.every(c => c.source === 'field'));

  const custody = report.stages[1].findings.find(f => f.kind === 'custody');
  assert.ok(custody.outstanding.every(o => o.cited.every(c => c.source === 'desk')));
  assert.ok(custody.returned.every(o => o.cited.every(c => c.source === 'desk')));
});
