import { createConnection } from 'node:net';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';
import {
  normalize, slotAt, custody, trialState, requestVerdict, issueDecision, serviceAssessment,
  lateEvidenceVerdict, trialResult,
} from './model.mjs';

export function readStream({ port }, stream, { size = 100 } = {}) {
  return new Promise((resolve, reject) => {
    const peer = createConnection({ host: '127.0.0.1', port });
    const lines = createInterface({ input: peer });
    peer.setTimeout(5000, () => peer.destroy(new Error(`读取 ${stream} 超时`)));
    peer.on('error', reject);
    const records = [];
    let cursor = 0;
    const finish = () => {
      lines.close();
      peer.destroy();
      resolve(records);
    };
    lines.on('line', line => {
      let answer;
      try {
        answer = JSON.parse(line);
      } catch (error) {
        reject(new Error(`替身回送非 JSON：${line}`));
        return;
      }
      if (answer.error) {
        reject(new Error(answer.error));
        return;
      }
      if (answer.kind !== 'page' || answer.stream !== stream) {
        reject(new Error(`替身回送不符：${line}`));
        return;
      }
      records.push(...answer.records);
      cursor = answer.next;
      if (answer.end) finish();
      else peer.write(JSON.stringify({ op: 'read', stream, cursor, size }) + '\n');
    });
    peer.write(JSON.stringify({ op: 'read', stream, cursor, size }) + '\n');
  });
}

const FIELD_STREAMS = ['boards', 'pair', 'rig', 'slots', 'observations', 'trial', 'services'];
const DESK_STREAMS = ['desk', 'claims', 'orders', 'stock'];
const isNumAt = value => Number.isFinite(value);

export async function loadFromStations({ fieldPort, deskPort }) {
  const source = {};
  const provenance = new Map();
  for (const stream of FIELD_STREAMS) {
    const records = await readStream({ port: fieldPort }, stream);
    source[stream] = records;
    for (const record of records) if (record && record.id) provenance.set(record.id, 'field');
  }
  for (const stream of DESK_STREAMS) {
    const records = await readStream({ port: deskPort }, stream);
    source[stream] = records;
    for (const record of records) if (record && record.id) provenance.set(record.id, 'desk');
  }
  // 检查点属于演练计划，不随现场记录下发；两路替身都不提供时退回单段结算。
  if (!Array.isArray(source.drill) || !source.drill.length) {
    const plan = await readOptionalPlan(fieldPort);
    if (plan) source.drill = plan;
  }
  return { source, provenance };
}

async function readOptionalPlan(port) {
  try {
    const records = await readStream({ port }, 'drill');
    return records.filter(record => record && typeof record.id === 'string');
  } catch {
    return null;
  }
}

export async function loadFromFile(file) {
  const source = JSON.parse(await readFile(file, 'utf8'));
  const provenance = new Map();
  for (const stream of FIELD_STREAMS) {
    for (const record of Array.isArray(source[stream]) ? source[stream] : []) {
      if (record && record.id) provenance.set(record.id, 'field');
    }
  }
  for (const stream of DESK_STREAMS) {
    for (const record of Array.isArray(source[stream]) ? source[stream] : []) {
      if (record && record.id) provenance.set(record.id, 'desk');
    }
  }
  return { source, provenance };
}

function citations(ids, provenance) {
  return [...new Set(ids.filter(Boolean))].map(id => ({ id, source: provenance.get(id) ?? null }));
}

// 按资料里的 drill 检查点逐段结算；每段都只使用当段时刻之前已成立的证据。
export function runDrill(source, provenance = new Map()) {
  const model = normalize(source);
  const checkpoints = Array.isArray(source.drill) && source.drill.length
    ? source.drill
    : [{ at: Infinity, kind: 'summary' }];
  const stages = [];

  for (const checkpoint of checkpoints) {
    const at = checkpoint.at;
    const wants = kind => !Array.isArray(checkpoint.kinds) || checkpoint.kinds.includes(kind);
    const output = { checkpoint: checkpoint.id ?? null, at, kinds: checkpoint.kinds ?? [checkpoint.kind], findings: [] };

    if (wants('slots')) {
      const bindings = model.slots.map(slot => {
        const now = slotAt(model, slot.frame, slot.slot, at, { site: slot.site });
        return {
          frame: slot.frame, slot: slot.slot, site: slot.site ?? null,
          board: now.board, reason: now.reason, evidence: [`slot:${slot.frame}:${slot.slot}`],
        };
      });
      const withdrawn = model.rig
        .filter(e => e.kind === 'sample' && e.frame === 'old')
        .map(e => ({ event: e.id, board: (slotAt(model, e.frame, e.slot, e.at, { site: e.site }).board), at: e.at }));
      output.findings.push({
        kind: 'slot-bindings', at, bindings, sampled: withdrawn,
        lonely: model.slots.filter(slot => slotAt(model, slot.frame, slot.slot, at, { site: slot.site }).board === null)
          .map(slot => {
            const now = slotAt(model, slot.frame, slot.slot, at, { site: slot.site });
            return {
              slot: slot.slot, reason: now.reason,
              note: `${slot.board ?? '?'} 已被替换或移走，此槽不再指向它`,
            };
          }),
        note: '旧架只报相对槽号；绑定窗口外没有板，原板换线后同槽记录不再指向它',
      });
    }

    if (wants('trial')) {
      output.findings.push({
        kind: 'trials',
        trials: model.trials.map(trial => ({ ...trialState(model, trial, { at }), cited: citations(
          trialState(model, trial, { at }).evidence, provenance) })),
        results: model.trials.map(trialResult).filter(Boolean).map(result => ({
          ...result, cited: citations([result.trial], provenance),
        })),
      });
    }

    for (const request of model.orders) {
      if (request.requestedAt !== undefined && request.requestedAt > at) continue;
      if (wants('request')) {
        // 出库判定按申请自己的受理时刻：窗口与实物台账都停在那一刻。
        const decidedAt = request.requestedAt ?? at;
        const verdict = requestVerdict(model, request, { at: decidedAt });
        const issue = issueDecision(model, request, { at: decidedAt });
        output.findings.push({
          kind: 'order', order: request.id, site: request.site, decidedAt,
          request: { ...verdict, cited: citations(verdict.evidence, provenance) },
          issue: { ...issue, cited: citations(issue.evidence, provenance) },
        });
      }
    }

    if (wants('service')) {
      for (const service of model.services) {
        const assessment = serviceAssessment(model, service, { at });
        const capability = assessment.paired?.ability ?? 'align';
        const paired = assessment.capabilities[capability];
        const pairedEvidence = [
          ...assessment.paired?.evidence ?? [],
          ...(paired?.blockers ?? []).flatMap(b => b.evidence ?? []),
          ...(paired?.continuation ?? []).flatMap(state => state.evidence ?? []),
        ];
        output.findings.push({
          kind: 'service', service: service.id,
          restored: assessment.serviceRestored,
          enabledPorts: assessment.enabledPorts,
          unwiredPorts: assessment.unwiredPorts,
          independent: assessment.capabilities.independent,
          paired: { ...paired, cited: citations(pairedEvidence, provenance) },
          awaitingSecondSpare: assessment.awaitingSecondSpare,
          ports: assessment.ports.map(port => ({ ...port, cited: citations(port.evidence, provenance) })),
        });
      }
    }

    if (wants('custody')) {
      const held = custody(model, at);
      output.findings.push({
        kind: 'custody',
        outstanding: [...held.outstanding.values()].map(item => ({ ...item, cited: citations([item.issue], provenance) })),
        returned: [...held.returns.values()].map(item => ({ ...item, cited: citations([item.id], provenance) })),
        duplicates: held.duplicates.map(dup => ({ ...dup, cited: citations(dup.boards, provenance) })),
        note: '测试结论不改变实物台账；issued 之后只有 returned 才销账',
      });
    }

    if (wants('late')) {
      const since = checkpoint.since ?? checkpoint.serviceOpenedAt ?? -Infinity;
      const late = model.observations.filter(obs => obs && isNumAt(obs.at) && obs.at > since);
      if (late.length) {
        output.findings.push({
          kind: 'late-evidence', at,
          assessments: late.map(obs => ({
            ...lateEvidenceVerdict(model, obs, {
              serviceOpenedAt: checkpoint.serviceOpenedAt ?? -Infinity,
              site: checkpoint.site,
            }),
            cited: citations([obs.id], provenance),
          })),
        });
      }
    }

    stages.push(output);
  }
  return { stages };
}

async function main() {
  const [file, ...flags] = process.argv.slice(2);
  const ports = {};
  for (let i = 0; i < flags.length; i += 2) {
    if (flags[i] === '--field-port') ports.fieldPort = Number(flags[i + 1]);
    if (flags[i] === '--desk-port') ports.deskPort = Number(flags[i + 1]);
  }
  const stationMode = Number.isInteger(ports.fieldPort) && Number.isInteger(ports.deskPort);
  if (!file) throw new Error('须提供资料文件，或同时给出两个替身端口');
  const loaded = stationMode
    ? await loadFromStations(ports).then(({ source, provenance }) => {
      console.error(JSON.stringify({ note: '从现场替身与维修站替身读回记录', ...ports }));
      return { source, provenance };
    })
    : await loadFromFile(file);
  console.log(JSON.stringify(runDrill(loaded.source, loaded.provenance), null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
