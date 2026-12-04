import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  normalize, slotAt, activeOldSlot, boardSamples, commonClockEvidence, pairingVerdict,
  independentVerdict, custody, trialState, requestVerdict, issueDecision, serviceAssessment,
  lateEvidenceVerdict, trialHold,
} from '../tools/model.mjs';

const fixture = fileURLToPath(new URL('../scenarios/aftermarket.json', import.meta.url));
const source = JSON.parse(await readFile(fixture, 'utf8'));

test('旧架槽绑定在自己窗口内成立，窗口外不指向任何板', () => {
  const model = normalize(source);
  assert.equal(slotAt(model, 'old', 1, 7, { site: 'line-A' }).board, 'A2');
  assert.equal(slotAt(model, 'old', 2, 7, { site: 'line-A' }).board, 'A1');
  assert.equal(slotAt(model, 'old', 1, 40, { site: 'line-A' }).reason, 'binding-window-closed');
  // 原板拆到 line-C 后，line-A 的同槽号不能把它当成仍在组合里
  assert.equal(activeOldSlot(model, 'A1', 40, { site: 'line-A' }), null);
  assert.equal(activeOldSlot(model, 'A1', 7, { site: 'line-A' }).slot, 2);
});

test('同一 clockGroup 内取时差最小的样本对；跨组不算配对', () => {
  const model = normalize(source);
  const clock = commonClockEvidence(model, 'A2', 'S3', { frame: 'new', site: 'line-A' });
  assert.equal(clock.best.group, 'cgN');
  assert.equal(clock.best.skew, 1);
  assert.equal(clock.best.a.id, 'r-A2-sample');
  assert.equal(clock.best.b.id, 'r-S3-sample');

  // S1 与 A2 分属 cgB 与 cgN，没有共同组
  const none = commonClockEvidence(model, 'S1', 'S3', { frame: 'new' });
  assert.equal(none.best, null);
});

test('loaded 只是资源加载，先于换板时仍是 blocker', () => {
  const model = normalize(source);
  const early = pairingVerdict(model, model.pairs.get('lineA-align'), {
    at: 82, after: 120, site: 'line-A', members: ['S3', 'A2'],
  });
  assert.equal(early.proven, false);
  assert.ok(early.blockers.some(b => b.reason === 'not-loaded'));

  // 只有 loaded 与独立 observation、没有成对 observation 时不能算配对
  const noPairObs = pairingVerdict(model, model.pairs.get('lineA-align'), {
    at: 40, after: 33, site: 'line-A', members: ['S3', 'A2'],
  });
  assert.equal(noPairObs.proven, false);
  assert.ok(noPairObs.blockers.some(b => b.reason === 'no-common-clock'));
  assert.ok(noPairObs.blockers.some(b => b.reason === 'no-qualifying-observation'));
});

test('成对能力要求同组样本、时差在限内、换板后合格 observation 同时成立', () => {
  const model = normalize(source);
  const verdict = pairingVerdict(model, model.pairs.get('lineA-align'), {
    at: 86, after: 33, site: 'line-A', members: ['S3', 'A2'],
  });
  assert.equal(verdict.proven, true);
  assert.equal(verdict.skew, 1);
  assert.deepEqual(verdict.evidence.sort(), ['ov-pair-new', 'r-A2-sample', 'r-S3-sample'].sort());

  // 换板后只换了观察但不换样本：S3 与 A2 没有共同组时不成对
  const modelNoClock = normalize({
    ...source,
    rig: source.rig.filter(e => e.id !== 'r-S3-sample'),
  });
  const noClock = pairingVerdict(modelNoClock, modelNoClock.pairs.get('lineA-align'), {
    at: 86, after: 33, site: 'line-A', members: ['S3', 'A2'],
  });
  assert.equal(noClock.proven, false);
  assert.ok(noClock.blockers.some(b => b.reason === 'no-common-clock'));
});

test('单板独立端口可在成对功能停用时先恢复', () => {
  const model = normalize(source);
  const verdict = independentVerdict(model, 'S3', { at: 40, site: 'line-A' });
  assert.equal(verdict.qualified, true);
  assert.deepEqual(verdict.evidence.sort(), ['ov-S3-ind', 'r-S3-load'].sort());
  const missing = independentVerdict(model, 'S1b', { at: 40, site: 'line-B' });
  assert.equal(missing.qualified, false);
});

test('缺一个接线端口时只启用有证据的独立端口', () => {
  const model = normalize(source);
  const service = model.services[0];
  const early = serviceAssessment(model, service, { at: 40 });
  assert.equal(early.serviceRestored, true);
  assert.deepEqual(early.enabledPorts, ['port-left']);
  assert.deepEqual(early.unwiredPorts, ['port-right']);
  assert.equal(early.capabilities.align.enabled, false);
  assert.equal(early.awaitingSecondSpare, true);

  // 第二片端口接上线但成对证据未成立前，仍不能启用成对能力
  const wiredButEarly = serviceAssessment(model, service, { at: 78 });
  assert.deepEqual(wiredButEarly.enabledPorts, ['port-left', 'port-right']);
  assert.equal(wiredButEarly.capabilities.align.enabled, false);

  const full = serviceAssessment(model, service, { at: 86 });
  assert.equal(full.capabilities.align.enabled, true);
});

test('试跑组合只在一片可过时保住实物，并挡住同序列件两处领取', () => {
  const model = normalize(source);
  const trial = trialState(model, model.trials.find(t => t.id === 'tr-lineB'), { at: 30 });
  assert.equal(trial.valid, false);
  assert.ok(trial.blockers.some(b => b.reason === 'no-qualifying-observation'));

  // 运营养看到的：同一序列件不能承诺给两个现场
  const elsewhere = trialHold(model, { board: 'S2', site: 'line-A', window: { start: 40, end: 55 } });
  assert.equal(elsewhere[0].reason, 'passes-only-elsewhere');
  // 同站点续借不算冲突
  assert.deepEqual(trialHold(model, { board: 'S2', site: 'line-B', window: { start: 40, end: 55 } }), []);

  const duplicate = issueDecision(model, {
    id: 'ask-S1b', board: 'S1b', site: 'line-B', window: { start: 40, end: 60 },
  }, { at: 82 });
  assert.equal(duplicate.ok, false);
  assert.ok(duplicate.blockers.some(b => b.reason === 'duplicate-serial'));
  assert.ok(duplicate.blockers.some(b => b.reason === 'not-in-stock') === false);

  // 跨站点、窗口重叠时还要挡住同组试跑
  const conflicting = issueDecision(model, {
    id: 'ask-S1b-lineA', board: 'S1b', site: 'line-A', window: { start: 20, end: 55 },
  }, { at: 82 });
  assert.ok(conflicting.blockers.some(b => b.reason === 'trial-window-conflict'));
});

test('现场拿走的备件不因测试未过而回到可借队列', () => {
  const model = normalize(source);
  const at = custody(model, 72);
  assert.equal(at.outstanding.has('S1'), false); // 70 已记 returned
  const later = custody(model, 80);
  assert.equal(later.outstanding.get('S1').since, 75);
  assert.equal(later.returns.get('S1').at, 70);

  const request = issueDecision(model, { id: 're-S1', board: 'S1', site: 'line-A', window: { start: 80, end: 90 } }, { at: 80 });
  assert.equal(request.ok, false);
  assert.ok(request.blockers.some(b => b.reason === 'not-returned'));

  // 实物 70 记归还后，同一片板在 72 的申请才可出库
  const beforeReturn = issueDecision(model, { id: 're-S1-early', board: 'S1', site: 'line-A', window: { start: 65, end: 90 } }, { at: 61 });
  assert.ok(beforeReturn.blockers.some(b => b.reason === 'not-returned'));
  const afterReturn = issueDecision(model, { id: 're-S1-ok', board: 'S1', site: 'line-A', window: { start: 72, end: 90 } }, { at: 72 });
  assert.equal(afterReturn.ok, true);
  assert.equal(afterReturn.lastReturned, 70);

  // 试跑未过不产生 returned：只有 desk 的 returned 才销账
  const afterFailedTrial = custody(model, 60);
  assert.deepEqual([...afterFailedTrial.outstanding.keys()].sort(), ['A1', 'S1', 'S2', 'S3'].sort());
  assert.equal(afterFailedTrial.returns.size, 0);
});

test('新换板申请校验方向与客户保留', () => {
  const model = normalize(source);
  const ask = requestVerdict(model, {
    id: 'ask-face', pair: 'lineA-align', claim: 'clm-lineA', board: 'S1b', replaces: 'A1',
  }, { at: 80 });
  assert.equal(ask.ok, false);
  assert.ok(ask.blockers.some(b => b.reason === 'face-mismatch'));
  assert.ok(ask.blockers.some(b => b.reason === 'serial-held-elsewhere'));
});

test('迟到自检补旧校验但不赋予成对能力', () => {
  const model = normalize(source);
  const independent = lateEvidenceVerdict(model, model.observations.find(o => o.id === 'ov-A1-late-ind'), { serviceOpenedAt: 40 });
  assert.equal(independent.usableForIndependent, true);
  assert.equal(independent.grantsPairing, false);

  const paired = lateEvidenceVerdict(model, model.observations.find(o => o.id === 'ov-A1-late-pair'), { serviceOpenedAt: 40 });
  assert.equal(paired.grantsPairing, false);
  assert.equal(paired.backfillsHistorical, true);
  assert.equal(paired.reason, 'late-pairing-not-allowed');
});
