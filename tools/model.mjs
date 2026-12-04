// 把现场资料归一成可查询的索引，并把散落的证据归纳成结论。
// 这里只做“资料说了什么”，不替维修站下决定。

const asArray = value => (Array.isArray(value) ? value : []);
const isObj = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isNum = value => Number.isFinite(value);

export function normalize(input) {
  const source = isObj(input) ? input : {};
  const boards = asArray(source.boards).filter(isObj);
  return {
    source,
    boards,
    byBoard: new Map(boards.map(board => [board.id, board])),
    pairs: new Map(asArray(source.pair).filter(isObj).map(pair => [pair.id, pair])),
    rig: asArray(source.rig).filter(isObj),
    slots: asArray(source.slots).filter(isObj),
    desk: asArray(source.desk).filter(isObj),
    claims: new Map(asArray(source.claims).filter(isObj).map(claim => [claim.id, claim])),
    observations: asArray(source.observations).filter(isObj),
    trials: asArray(source.trial).filter(isObj),
    orders: asArray(source.orders).filter(isObj),
    services: asArray(source.services).filter(isObj),
    stock: asArray(source.stock).filter(isObj),
  };
}

export function boardFace(model, id) {
  const board = model.byBoard.get(id);
  return board && typeof board.face === 'string' ? board.face : null;
}

export function boardSerial(model, id) {
  const board = model.byBoard.get(id);
  return board && typeof board.serial === 'string' ? board.serial : null;
}

const siteMatches = (record, site) => site === undefined || record.site === undefined || record.site === site;

function inWindow(window, at) {
  if (!Array.isArray(window) || window.length !== 2) return false;
  const [start, end] = window;
  return isNum(at) && at >= start && at < end;
}

// 旧架仅报相对槽号，且绑定只在自己的时间窗内成立。
// 新架报物理板号；有槽号时取该站点最近一次 loaded 的绑定。
export function slotAt(model, frame, slot, at, { site } = {}) {
  if (frame === 'old') {
    const bindings = model.slots.filter(s => s.frame === 'old' && s.slot === slot && siteMatches(s, site));
    const open = bindings.find(s => inWindow(s.active, at));
    if (open) return { board: typeof open.board === 'string' ? open.board : null, reason: null, binding: open };
    if (!bindings.length) return { board: null, reason: 'slot-unbound', binding: null };
    return { board: null, reason: 'binding-window-closed', binding: bindings[0] };
  }
  if (frame === 'new') {
    const loads = model.rig
      .filter(e => e.frame === 'new' && e.kind === 'loaded' && e.slot === slot && siteMatches(e, site) &&
        isNum(e.at) && e.at <= at)
      .sort((a, b) => b.at - a.at);
    const loaded = loads[0];
    if (!loaded) return { board: null, reason: 'slot-not-loaded', binding: null };
    return { board: typeof loaded.board === 'string' ? loaded.board : null, reason: null, binding: loaded };
  }
  return { board: null, reason: 'unknown-frame', binding: null };
}

export function activeOldSlot(model, board, at, { site } = {}) {
  return model.slots.find(s => s.frame === 'old' && s.board === board &&
    siteMatches(s, site) && inWindow(s.active, at)) || null;
}

// 一条 rig 记录实际指哪块板：新架用 board，旧架用当时的槽绑定。
export function eventBoard(model, event) {
  if (typeof event.board === 'string') return event.board;
  if (typeof event.slot === 'number') {
    return slotAt(model, event.frame, event.slot, event.at, { site: event.site }).board;
  }
  return null;
}

export function boardSamples(model, board, { at = Infinity, after = -Infinity, frame, site } = {}) {
  return model.rig.filter(event => {
    if (event.kind !== 'sample' || !isNum(event.at)) return false;
    if (frame !== undefined && event.frame !== frame) return false;
    if (event.at > at || event.at < after) return false;
    if (!siteMatches(event, site)) return false;
    return eventBoard(model, event) === board;
  });
}

export function boardLoaded(model, board, { at = Infinity, after = -Infinity, site } = {}) {
  const loads = model.rig.filter(event =>
    event.kind === 'loaded' && event.frame === 'new' && isNum(event.at) &&
    event.at <= at && event.at >= after && siteMatches(event, site) &&
    eventBoard(model, event) === board);
  return loads.sort((a, b) => b.at - a.at)[0] || null;
}

// 同一 clockGroup 内的样本才可比；一侧可能有多份样本，取时差最小的那一对。
export function commonClockEvidence(model, a, b, { at = Infinity, after = -Infinity, frame, site } = {}) {
  const samplesA = boardSamples(model, a, { at, after, frame, site });
  const samplesB = boardSamples(model, b, { at, after, frame, site });
  const groups = [...new Set(samplesA.map(s => s.clockGroup).filter(Boolean))]
    .filter(group => samplesB.some(s => s.clockGroup === group));
  const candidates = groups.map(group => {
    let best = null;
    for (const sa of samplesA) {
      if (sa.clockGroup !== group) continue;
      for (const sb of samplesB) {
        if (sb.clockGroup !== group) continue;
        const skew = Math.abs(sa.at - sb.at);
        if (!best || skew < best.skew) best = { group, a: sa, b: sb, skew };
      }
    }
    return best;
  }).filter(Boolean).sort((x, y) => x.skew - y.skew);
  return { best: candidates[0] || null, candidates };
}

export function pairForBoards(model, a, b) {
  for (const pair of model.pairs.values()) {
    if ([pair.left, pair.right].includes(a) && [pair.left, pair.right].includes(b) && a !== b) return pair;
  }
  return null;
}

export function pairMembers(model, pair, members) {
  if (Array.isArray(members)) return members;
  if (Array.isArray(pair.members)) return pair.members;
  return [pair.left, pair.right].filter(Boolean);
}

// 配对描述的是“左方向 + 右方向”的组合；实际装的是哪两片由服务/试验给出。
export function faceMismatch(model, pair, members) {
  if (!isObj(pair.faces)) return [];
  const wants = [pair.faces.left, pair.faces.right];
  const found = members.map(id => boardFace(model, id));
  if (found.length !== 2 || !wants.every(Boolean)) return [];
  if (wants[0] === wants[1]) return [];
  return found[0] === wants[0] && found[1] === wants[1] ? [] :
    [{ reason: 'face-mismatch', detail: `组合方向 ${found.join('/')} 与 ${wants.join('/')} 不符` }];
}

function frameOf(record, fallback) {
  return record.frame === undefined ? fallback : record.frame;
}

function observationForPair(model, pair, obs, { at, after, frame, members }) {
  if (obs.passed !== true || obs.scope !== pair.ability) return false;
  if (!Array.isArray(obs.boards) || obs.boards.length !== 2) return false;
  const expected = pairMembers(model, pair, members);
  if (!expected.every(id => obs.boards.includes(id))) return false;
  if (frameOf(obs, 'new') !== frame) return false;
  return isNum(obs.at) && obs.at <= at && obs.at >= after;
}

function observationForBoard(model, board, obs, { at, after, ability = 'independent' }) {
  if (obs.passed !== true || obs.scope !== ability || obs.board !== board) return false;
  if (frameOf(obs, 'new') !== 'new') return false;
  return isNum(obs.at) && obs.at <= at && obs.at >= after;
}

// 成对能力：同一采样时钟 + 最大允许时差 + 换板之后的合格 observation，缺一不可。
export function pairingVerdict(model, pair, { at = Infinity, after = -Infinity, frame = 'new', site, members } = {}) {
  const [left, right] = pairMembers(model, pair, members);
  const blockers = [...faceMismatch(model, pair, [left, right])];
  const evidence = [];
  const skewLimit = isNum(pair.maxSkew) ? pair.maxSkew : null;
  const clock = commonClockEvidence(model, left, right, { at, after, frame, site });
  let clockGroup = null;
  let skew = null;
  let samples = null;
  if (!clock.best) {
    blockers.push({ reason: 'no-common-clock', detail: '两块板没有同一 clockGroup 的样本' });
  } else {
    clockGroup = clock.best.group;
    skew = clock.best.skew;
    samples = { left: clock.best.a.id, right: clock.best.b.id };
    evidence.push(clock.best.a.id, clock.best.b.id);
    if (skewLimit === null) blockers.push({ reason: 'no-max-skew', detail: '该配对未给最大允许时差' });
    else if (skew > skewLimit) blockers.push({ reason: 'skew-exceeded', detail: `时差 ${skew} 超过 ${skewLimit}` });
  }
  const inPlace = frame === 'new'
    ? [left, right].every(board => boardLoaded(model, board, { at, after, site }))
    : [left, right].every(board => activeOldSlot(model, board, at, { site }));
  if (!inPlace) blockers.push({ reason: 'not-loaded', detail: '控制器只见一块板，或 loaded 早于换板' });
  const observation = model.observations.find(obs => observationForPair(model, pair, obs, { at, after, frame, members: [left, right] }));
  if (observation) evidence.push(observation.id);
  else blockers.push({ reason: 'no-qualifying-observation', detail: '没有换板后、该组合的合格成对 observation' });
  return {
    pair: pair.id,
    ability: pair.ability,
    frame,
    proven: blockers.length === 0,
    blockers,
    evidence,
    clockGroup,
    skew,
    maxSkew: skewLimit,
    samples,
    observation: observation ? observation.id : null,
  };
}

// 单板独立能力：只认这块板在本次装架之后自己的合格 observation。
export function independentVerdict(model, board, { at = Infinity, after = -Infinity, site } = {}) {
  const blockers = [];
  const evidence = [];
  const loaded = boardLoaded(model, board, { at, site });
  if (loaded) evidence.push(loaded.id);
  else blockers.push({ reason: 'not-loaded', detail: '新架未见该板 loaded' });
  // 同一板号若是重新装架，装架前的旧 observation 不能证明这次在位状态。
  const since = Math.max(after, loaded ? loaded.at : -Infinity);
  const observation = model.observations.find(obs =>
    observationForBoard(model, board, obs, { at, after: since, ability: 'independent' }));
  if (observation) evidence.push(observation.id);
  else blockers.push({ reason: 'no-independent-observation', detail: '无该板本次装架后的合格独立 observation' });
  return { board, qualified: blockers.length === 0, blockers, evidence, observation: observation ? observation.id : null };
}

// 实物台账：issued 之后一直算在借，只有 returned 才销账并记下归还时刻。
export function custody(model, at = Infinity) {
  const events = model.desk
    .filter(e => (e.kind === 'issued' || e.kind === 'returned') && isNum(e.at) && e.at <= at)
    .sort((a, b) => a.at - b.at);
  const outstanding = new Map();
  const returns = new Map();
  for (const event of events) {
    if (event.kind === 'issued') {
      outstanding.set(event.board, {
        board: event.board,
        serial: event.serial ?? boardSerial(model, event.board),
        site: event.site,
        since: event.at,
        issue: event.id,
      });
    } else {
      returns.set(event.board, { board: event.board, site: event.site, at: event.at, id: event.id });
      outstanding.delete(event.board);
    }
  }
  const duplicates = [];
  const bySerial = new Map();
  for (const item of outstanding.values()) {
    if (!item.serial) continue;
    if (bySerial.has(item.serial)) {
      const first = bySerial.get(item.serial);
      duplicates.push({ serial: item.serial, boards: [first.board, item.board], sites: [first.site, item.site] });
    } else {
      bySerial.set(item.serial, item);
    }
  }
  return { at, events, outstanding, returns, duplicates };
}

export function trialWindow(trial) {
  const start = isNum(trial.start) ? trial.start : 0;
  const end = isNum(trial.until) ? trial.until : Infinity;
  return { start, end };
}

export function trialActive(trial, at) {
  const { start, end } = trialWindow(trial);
  return isNum(at) && at >= start && at < end;
}

// 两条占用窗口若在时间上重叠，同一序列件就不能同时承诺给两处。
export function windowOverlap(a, b) {
  const wa = trialWindow(a);
  const wb = trialWindow(b);
  return wa.start < wb.end && wb.start < wa.end;
}

export function boardHeldByTrial(model, board, at) {
  return model.trials.filter(trial => asArray(trial.boards).includes(board) && trialActive(trial, at));
}

// 借用申请是一条承诺：同一序列件在承诺窗口内不能再出现在别处，
// 也不能借用一份报告为通过、但只在一片与另一套配对配合时才通过的组合。
export function trialHold(model, request) {
  if (!request.window || !request.board) return [];
  const window = { start: request.window.start ?? 0, until: request.window.end ?? request.window.until };
  const conflicts = [];
  for (const trial of model.trials) {
    if (!windowOverlap(window, trial)) continue;
    if (!asArray(trial.boards).some(id => samePhysical(model, request.board, id))) continue;
    if (trial.site === request.site) continue;
    const alone = isObj(trial.result?.passesOnlyWith) ? trial.result.passesOnlyWith : null;
    // 试跑里“只在另一套配对里通过”的那一片，不能同时承诺给第二个现场。
    const aloneThisBoard = alone && Object.keys(alone).some(serialOrBoard =>
      serialOrBoard === request.board || serialOrBoard === boardSerial(model, request.board)) &&
      asArray(trial.boards).some(id => samePhysical(model, request.board, id));
    conflicts.push({
      trial: trial.id, site: trial.site ?? null,
      reason: aloneThisBoard ? 'passes-only-elsewhere' : 'trial-window-conflict',
      detail: aloneThisBoard
        ? `${request.board} 在 ${trial.id} 中只在另一套配对里通过，不能再承诺给 ${request.site}`
        : `${trial.id} 在 ${trial.site} 的窗口内占用同组`,
    });
  }
  return conflicts;
}

function trialObservation(model, trial, boards, at) {
  const frame = trial.frame ?? 'new';
  return model.observations.find(obs => obs.passed === true && isNum(obs.at) && obs.at <= at &&
    obs.scope === trial.covered && Array.isArray(obs.boards) &&
    frameOf(obs, frame) === frame && boards.every(id => obs.boards.includes(id)));
}

// 已证组合能否接续：成员仍在位、同组样本时差在限内、组合本身的合格 observation 成立。
export function trialState(model, trial, { at = Infinity } = {}) {
  const blockers = [];
  const evidence = [];
  const boards = asArray(trial.boards);
  const frame = trial.frame ?? 'new';
  const site = trial.site;
  if (!trialActive(trial, at)) blockers.push({ reason: 'window-closed', detail: '借用/试跑窗口已结束' });
  if (boards.length !== 2) blockers.push({ reason: 'incomplete-group', detail: '组合不是两块板' });
  if (!isNum(trial.maxSkew)) blockers.push({ reason: 'no-max-skew', detail: '组合未给最大允许时差' });
  if (typeof trial.clockGroup !== 'string') {
    blockers.push({ reason: 'no-clock-group', detail: '组合未声明 clockGroup' });
  } else if (boards.length === 2) {
    const clock = commonClockEvidence(model, boards[0], boards[1], { at, frame, site });
    const candidate = clock.candidates.find(c => c.group === trial.clockGroup);
    if (!candidate) blockers.push({ reason: 'no-common-clock', detail: `组合在 ${trial.clockGroup} 内无双方样本` });
    else {
      evidence.push(candidate.a.id, candidate.b.id);
      if (candidate.skew > trial.maxSkew) {
        blockers.push({ reason: 'skew-exceeded', detail: `时差 ${candidate.skew} 超过 ${trial.maxSkew}` });
      }
    }
  }
  for (const board of boards) {
    if (frame === 'new') {
      const loaded = boardLoaded(model, board, { at, site });
      if (loaded) evidence.push(loaded.id);
      else blockers.push({ reason: 'not-loaded', detail: `${board} 不在新架` });
    } else {
      const binding = activeOldSlot(model, board, at, { site });
      if (binding) evidence.push(`slot:${binding.slot}`);
      else blockers.push({ reason: 'slot-closed', detail: `${board} 的旧槽绑定已失效` });
    }
  }
  const observation = trialObservation(model, trial, boards, at);
  if (observation) evidence.push(observation.id);
  else blockers.push({ reason: 'no-qualifying-observation', detail: '组合没有自身能力的合格 observation' });
  return {
    trial: trial.id, site, boards, ability: trial.covered, frame,
    valid: blockers.length === 0, blockers, evidence,
    clockGroup: trial.clockGroup, maxSkew: trial.maxSkew ?? null,
  };
}

// 新换板申请：方向要对得上被换的腿，序列件不能已在别处。
export function requestVerdict(model, request, { at = Infinity } = {}) {
  const blockers = [];
  const evidence = [request.id];
  const pair = model.pairs.get(request.pair);
  const claim = model.claims.get(request.claim);
  const wanted = typeof request.ability === 'string'
    ? request.ability
    : pair && typeof pair.ability === 'string' ? pair.ability : null;
  if (!pair) blockers.push({ reason: 'unknown-pair', detail: '申请没有对应配对' });
  if (!claim) blockers.push({ reason: 'unknown-claim', detail: '申请没有对应客户保留' });
  if (claim && wanted && !asArray(claim.need).includes(wanted)) {
    blockers.push({ reason: 'ability-not-claimed', detail: `客户未保留 ${wanted}` });
  }
  if (typeof request.board !== 'string' || !model.byBoard.has(request.board)) {
    blockers.push({ reason: 'unknown-board', detail: '申请板号不在资料内' });
  } else if (typeof request.replaces === 'string') {
    const failedFace = boardFace(model, request.replaces);
    const spareFace = boardFace(model, request.board);
    if (failedFace && spareFace && failedFace !== spareFace) {
      blockers.push({ reason: 'face-mismatch', detail: `换入 ${spareFace}，被换 ${failedFace}` });
    }
  }
  const serial = request.serial ?? boardSerial(model, request.board);
  const held = custody(model, at);
  for (const item of held.outstanding.values()) {
    if (item.board === request.board) continue;
    if (item.site === request.site) continue;
    const sameSerial = serial && item.serial === serial;
    if (!sameSerial) continue;
    blockers.push({
      reason: 'serial-held-elsewhere',
      detail: `${item.serial} 已在 ${item.site}`,
      evidence: [item.issue],
    });
  }
  // 承诺窗口内的占用冲突在申请阶段就要暴露，而不是等出库才看。
  for (const conflict of trialHold(model, request)) {
    blockers.push({ ...conflict, evidence: [conflict.trial] });
  }
  if (model.stock.length && !model.stock.some(item => item.board === request.board)) {
    blockers.push({ reason: 'not-in-stock', detail: '该板不在可借备件清单' });
  }
  return { request: request.id, board: request.board, serial, ok: blockers.length === 0, blockers, evidence };
}

export function samePhysical(model, a, b) {
  if (a === b) return true;
  const serialA = boardSerial(model, a);
  const serialB = boardSerial(model, b);
  return Boolean(serialA && serialB && serialA === serialB);
}

// 出库判定：实物未归还、同序列件已在别处、借用窗口重叠都会拦住。
export function issueDecision(model, request, { at = Infinity } = {}) {
  const blockers = [];
  const evidence = [request.id];
  const board = request.board;
  if (!model.byBoard.has(board)) blockers.push({ reason: 'unknown-board', detail: '板号不在资料内' });
  const held = custody(model, at);
  const outgoing = held.outstanding.get(board);
  if (outgoing) {
    blockers.push({
      reason: 'not-returned',
      detail: `${board} 自 ${outgoing.since} 起在 ${outgoing.site}，未见 returned`,
      evidence: [outgoing.issue],
    });
  }
  const serial = request.serial ?? boardSerial(model, request.board);
  for (const item of held.outstanding.values()) {
    if (item.board === board) continue;
    if ((serial && item.serial === serial) || samePhysical(model, board, item.board)) {
      blockers.push({
        reason: 'duplicate-serial',
        detail: `${serial ?? board} 同时在 ${item.site}`,
        evidence: [item.issue],
      });
    }
  }
  if (request.window) {
    const window = { start: request.window.start ?? 0, until: request.window.end ?? request.window.until };
    if (!isNum(window.until)) blockers.push({ reason: 'window-open-ended', detail: '申请窗口没有结束时刻' });
  }
  for (const conflict of trialHold(model, request)) {
    blockers.push({ ...conflict, evidence: [conflict.trial] });
  }
  if (model.stock.length && !model.stock.some(item => item.board === board)) {
    blockers.push({ reason: 'not-in-stock', detail: '该板不在可借备件清单' });
  }
  const returned = held.events.filter(e => e.kind === 'returned' && e.board === board);
  return {
    request: request.id, board, site: request.site, serial, ok: blockers.length === 0,
    blockers, evidence, outstanding: outgoing || null,
    lastReturned: returned.length ? returned[returned.length - 1].at : null,
  };
}

// 把 blocker 转成可执行的下一步，便于现场判断“接线、重采、等备板”哪条先做。
function remediesFor(blockers) {
  const actions = {
    'unwired-member': 'restore-wiring',
    'not-loaded': 'obtain-second-spare',
    'no-common-clock': 'resample-in-common-clock-group',
    'skew-exceeded': 'resample-within-max-skew',
    'no-qualifying-observation': 'run-paired-observation',
    'window-closed': 'await-evidence-or-continuation',
  };
  const list = [];
  for (const blocker of blockers) {
    const action = actions[blocker.reason];
    if (!action) continue;
    if (list.some(item => item.action === action && item.detail === blocker.detail)) continue;
    list.push({ action, detail: blocker.detail });
  }
  return list;
}

// 服务恢复：先看每个端口能否独立恢复，再看成对能力，并给出等备板/接续的选项。
export function serviceAssessment(model, service, { at = Infinity } = {}) {
  const claim = model.claims.get(service.claim) || service.claim || {};
  const pair = service.pair ? model.pairs.get(service.pair) : null;
  const swapped = isNum(service.swapAt) ? service.swapAt : -Infinity;
  const portOf = id => asArray(service.ports).find(port => port.board === id) || null;
  const portReady = id => {
    const port = portOf(id);
    if (!port) return false;
    return isNum(port.wiredAt) ? port.wiredAt <= at : port.wired !== false;
  };
  const ports = asArray(service.ports).map(port => {
    const wired = isNum(port.wiredAt) ? port.wiredAt <= at : port.wired !== false;
    const verdict = typeof port.board === 'string'
      ? independentVerdict(model, port.board, { at, site: service.site })
      : null;
    return {
      id: port.id, board: port.board ?? null, wired,
      enabled: Boolean(wired && verdict && verdict.qualified),
      blockers: [
        ...(wired ? [] : [{ reason: 'unwired', detail: '接线端口缺失' }]),
        ...(verdict ? verdict.blockers : [{ reason: 'no-board', detail: '端口未装板' }]),
      ],
      evidence: verdict ? verdict.evidence : [],
    };
  });
  const enabledPorts = ports.filter(p => p.enabled).map(p => p.id);
  const unwired = ports.filter(p => !p.wired).map(p => p.id);
  const blockers = [];
  const evidence = [];
  let paired = null;
  if (pair) {
    const members = Array.isArray(service.members)
      ? service.members
      : [pair.left ?? pair.members?.[0], pair.right ?? pair.members?.[1]].filter(Boolean);
    paired = pairingVerdict(model, pair, { at, after: swapped, site: service.site, members });
    evidence.push(...paired.evidence);
    blockers.push(...paired.blockers.map(b => ({ ...b, capability: pair.ability })));
    // 成对能力还要求这两条腿各自接在可用的端口上
    for (const board of members) {
      if (!portReady(board)) {
        blockers.push({
          reason: 'unwired-member', capability: pair.ability,
          detail: `${board} 没有接线的端口`,
        });
      }
    }
  }
  const continuation = blockers.length && pair
    ? model.trials
        .filter(trial => trial.site === service.site && trial.exclusive !== false)
        .map(trial => trialState(model, trial, { at }))
        .filter(state => state.valid && state.ability === pair.ability)
    : [];
  // “等第二片备板”只针对证据缺口；仅缺接线端口不算在等备板。
  const evidenceGap = blockers.some(b => b.reason !== 'unwired-member');
  const waitingForSpare = Boolean(evidenceGap && pair && continuation.length === 0 && !paired?.proven);
  const blockedCapability = {
    enabled: Boolean(paired && paired.proven),
    blockers,
    continuation,
    waitingForSpare,
    remedies: remediesFor(blockers),
  };
  const capabilities = {
    independent: { enabled: enabledPorts.length > 0, ports: enabledPorts },
    [pair ? pair.ability : 'align']: blockedCapability,
  };
  return {
    service: service.id, site: service.site, claim: claim.id ?? service.claim,
    at, ports, enabledPorts, unwiredPorts: unwired, capabilities, paired, evidence,
    serviceRestored: enabledPorts.length > 0,
    awaitingSecondSpare: waitingForSpare,
  };
}

// 试跑结论：通过与否只记在试跑记录里；单片“只在另一套配对里通过”是运营提示，不改变台账。
export function trialResult(trial) {
  if (!isObj(trial.result)) return null;
  const alone = isObj(trial.result.passesOnlyWith) ? trial.result.passesOnlyWith : null;
  return {
    trial: trial.id, site: trial.site ?? null, pairPassed: trial.result.pairPass === true,
    passesOnlyWith: alone,
    exclusiveBoards: asArray(trial.boards),
    note: alone
      ? `${Object.keys(alone).join(', ')} 只在另一套配对里通过；两处不能同时领同一序列件`
      : null,
  };
}

// 迟到证据只补旧结论：独立能力可接受，成对能力不给重开的服务。
export function lateEvidenceVerdict(model, obs, { serviceOpenedAt = -Infinity, site } = {}) {
  if (!isObj(obs) || obs.passed !== true) {
    return { observation: obs && obs.id, grantsPairing: false, usableForIndependent: false, reason: 'not-passed' };
  }
  if (typeof obs.scope === 'string' && obs.scope !== 'independent') {
    return {
      observation: obs.id, scope: obs.scope, grantsPairing: false,
      backfillsHistorical: true,
      reason: 'late-pairing-not-allowed',
      note: '旧板的迟到自检可补旧校验，但不能为重开的服务赋予成对能力',
      late: isNum(obs.at) && obs.at > serviceOpenedAt,
    };
  }
  return {
    observation: obs.id, board: obs.board ?? null, scope: 'independent',
    grantsPairing: false, usableForIndependent: true,
    backfillsHistorical: false,
    reason: null,
    note: '可补旧校验，只证明单板独立能力',
    late: isNum(obs.at) && obs.at > serviceOpenedAt,
  };
}
