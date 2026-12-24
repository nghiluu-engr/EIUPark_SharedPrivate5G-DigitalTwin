(function () {
/* 1. CẤU HÌNH HẠ TẦNG, THIẾT BỊ & KỊCH BẢN (từ index.html & logic_5g.js) */
const TYPES = {
  cam: { n: 'Camera AI', max: 8, step: 1, mbps: 25 },
  agv: { n: 'Xe AGV', max: 12, step: 1, mbps: 0.08 },
  iot: { n: 'Cảm biến IoT', max: 12000, step: 1000, mbps: 0.000512 },
  uav: { n: 'Drone kiểm kho', max: 4, step: 1, mbps: 25 }
};
const TYPE_SLICE = { cam: 'eMBB', uav: 'eMBB', agv: 'URLLC', iot: 'mMTC' };
const LIMIT = 85; // Băng thông khả dụng B (Mbps)

const set = (cam = 0, agv = 0, iot = 0) => ({ cam, agv, iot, uav: 0 });
const LEVELS = [[1, 1, 1000], [2, 2, 2000], [3, 4, 3000], [4, 8, 5000], [6, 12, 8000]];
const all = c => () => ({ A: c(), B: c(), C: c(), D: c() });
const baseline = () => ({ A: set(1), B: set(0, 1), C: set(0, 0, 1000), D: set(1, 1, 1000) });

const SCENARIOS = {
  t1:  { n: 'Test 1: Baseline', make: baseline },
  t2a: { n: 'Test 2A: Quá tải eMBB', make: all(() => set(1)) },
  t2b: { n: 'Test 2B: URLLC', make: all(() => set(0, 1)) },
  t2c: { n: 'Test 2C: mMTC', make: all(() => set(0, 0, 1000)) },
  t3:  { n: 'Test 3: D mở rộng', levels: true, make: l => ({ ...baseline(), D: set(...LEVELS[l]) }) },
  t4:  { n: 'Test 4: Cả 4 mở rộng', levels: true, make: l => all(() => set(...LEVELS[l]))() }
};

const factoryLoad = c => Object.keys(TYPES).reduce((s, t) => s + c[t] * TYPES[t].mbps, 0);
function getLoad(config) {
  const factories = {};
  let mbps = 0;
  for (const k in config) mbps += factories[k] = +factoryLoad(config[k]).toFixed(3);
  mbps = +mbps.toFixed(3);
  return { mbps, limit: LIMIT, over: mbps > LIMIT, factories };
}

/* 2. LOGIC BẢO MẬT & CÁCH LY DỮ LIỆU (từ security_5g.js) */
const POLICY = Object.freeze({
  'factory-a': Object.freeze({ dnn: 'factory-a', upf: 'UPF-A', mec: 'MEC-A', vlan: 10 }),
  'factory-b': Object.freeze({ dnn: 'factory-b', upf: 'UPF-B', mec: 'MEC-B', vlan: 20 }),
  'factory-c': Object.freeze({ dnn: 'factory-c', upf: 'UPF-C', mec: 'MEC-C', vlan: 30 }),
  'factory-d': Object.freeze({ dnn: 'factory-d', upf: 'UPF-D', mec: 'MEC-D', vlan: 40 })
});
const FIELDS = ['dnn', 'upf', 'mec', 'vlan'];
const secStats = { E_access: 0, blocked: 0, allowed: 0 };

function match(pkt) {
  const id = pkt && pkt.factory_id;
  const rule = Object.prototype.hasOwnProperty.call(POLICY, id) ? POLICY[id] : null;
  return rule ? FIELDS.filter(f => pkt[f] !== rule[f]) : ['factory_id'];
}
function deliver(pkt) {
  const x = pkt.factory_id.slice(-1).toUpperCase();
  if (pkt.upf !== 'UPF-' + x || pkt.mec !== 'MEC-' + x) secStats.E_access++;
}
function routePacket(pkt) {
  const wrong = match(pkt);
  if (wrong.length) {
    secStats.blocked++;
    return { action: 'DROP', wrong };
  }
  secStats.allowed++;
  deliver(pkt);
  return { action: 'FORWARD', upf: pkt.upf, mec: pkt.mec };
}
function auditIsolation() {
  let leaked = 0;
  for (const src in POLICY) for (const dst in POLICY) {
    if (src === dst) continue;
    const pkt = Object.assign({ factory_id: src }, POLICY[src], { upf: POLICY[dst].upf, mec: POLICY[dst].mec });
    if (!match(pkt).length) leaked++;
  }
  return secStats.E_access + leaked;
}

/* 3. BỘ MÁY MÔ PHỎNG SỰ KIỆN RỜI RẠC (từ sim_5g.js) */
const MODEL = {
  B: 85, baseDelay: 8, agvLimit: 20, iotDeadline: 100,
  fifoBuffer: 2e6, pqBuffer: [2.5e5, 2.5e5, 1.5e6],
  periodJitter: 0.1,
  frameJitter: 0.2,
  cpu: { idle: 10, perLoad: 60, perPps: 30, ppsFull: 1e5 },
  ram: { base: 512, perDevice: 2, perIotGroup: 16 },
  seed: 5
};

function createSim(config, mode, M, seed, warm, run) {
  let s = seed;
  const rand = () => {
    s = (s + 0x6D2B79F5) | 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const jitter = j => 1 + (rand() * 2 - 1) * j;
  const end = warm + run, prio = mode !== 'fifo';

  const heap = [];
  let devices = 0, iotGroups = 0, flows = 0;
  const source = (cls, period) => heap.push({ cls, period, t: rand() * period, flow: flows++ });
  for (const k in config) {
    const c = config[k], cams = c.cam + c.uav, groups = c.iot / 1000;
    for (let i = 0; i < cams; i++) source(2, 1 / 30);
    for (let i = 0; i < c.agv; i++) source(0, 0.01);
    for (let i = 0; i < groups; i++) source(1, 0.001);
    devices += cams + c.agv; iotGroups += groups;
  }
  heap.sort((a, b) => a.t - b.t);
  function sink() {
    const item = heap[0];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= heap.length) break;
      if (c + 1 < heap.length && heap[c + 1].t < heap[c].t) c++;
      if (heap[c].t >= item.t) break;
      heap[i] = heap[c]; i = c;
    }
    heap[i] = item;
  }

  const SIZE = 65536;
  const queues = (prio ? M.pqBuffer : [M.fifoBuffer]).map(limit => ({
    limit, head: 0, count: 0, bytes: 0,
    t: new Float64Array(SIZE), len: new Uint16Array(SIZE), cls: new Uint8Array(SIZE), flow: new Int32Array(SIZE)
  }));

  const hist = new Uint32Array(30001);
  const last = [];
  let now = 0, waiting = 0, sent = 0, dropped = 0, iotSent = 0, timely = 0;
  let agvN = 0, agvSum = 0, jitterSum = 0, jitterN = 0, waitSum = 0, bytes = 0, camBytes = 0, busy = 0;

  function emit(t, cls, len, flow) {
    const measured = t >= warm;
    if (measured) { sent++; if (cls === 1) iotSent++; }
    const q = queues[prio ? cls : 0];
    if (q.bytes + len > q.limit || q.count === SIZE) { if (measured) dropped++; return; }
    const i = (q.head + q.count++) % SIZE;
    q.t[i] = t; q.len[i] = len; q.cls[i] = cls; q.flow[i] = flow;
    q.bytes += len; waiting++;
  }
  function arrive() {
    const src = heap[0], t = src.t;
    if (src.cls === 2) {
      for (let left = Math.round(25e6 / 8 / 30 * jitter(M.frameJitter)); left > 0; left -= 1500)
        emit(t, 2, Math.min(left, 1500), src.flow);
      src.t += src.period;
    } else {
      emit(t, src.cls, src.cls ? 64 : 100, src.flow);
      src.t += src.period * jitter(M.periodJitter);
    }
    sink();
  }

  function step(n) {
    while (n-- > 0) {
      if (!waiting) {
        if (!heap.length || heap[0].t >= end) return true;
        if (heap[0].t > now) now = heap[0].t;
      }
      while (heap.length && heap[0].t <= now && heap[0].t < end) arrive();
      let q = queues[0];
      for (let i = 1; !q.count && i < queues.length; i++) q = queues[i];
      if (!q.count) continue;
      const i = q.head, t = q.t[i], len = q.len[i], cls = q.cls[i], flow = q.flow[i];
      q.head = (i + 1) % SIZE; q.count--; q.bytes -= len; waiting--;
      const start = now, tx = len * 8 / (M.B * 1e6);
      now += tx;
      if (now > warm && start < end) busy += Math.min(now, end) - Math.max(start, warm);
      if (now > warm && now <= end) { bytes += len; if (cls === 2) camBytes += len; }
      if (t < warm) continue;
      waitSum += start - t;
      const delay = (now - t) * 1000 + M.baseDelay;
      if (cls === 1 && delay <= M.iotDeadline) timely++;
      if (cls === 0) {
        agvN++; agvSum += delay;
        hist[Math.min(30000, Math.round(delay * 10))]++;
        if (last[flow] !== undefined) { jitterSum += Math.abs(delay - last[flow]); jitterN++; }
        last[flow] = delay;
      }
    }
    return false;
  }

  function result() {
    const pct = q => {
      if (!agvN) return null;
      let seen = 0;
      for (let i = 0; i < hist.length; i++) if ((seen += hist[i]) >= q * agvN) return i / 10;
    };
    const throughput = bytes * 8 / run / 1e6, queue = waitSum / run;
    const cpu = M.cpu.idle + M.cpu.perLoad * busy / run + M.cpu.perPps * Math.min(1, sent / run / M.cpu.ppsFull);
    const ram = M.ram.base + M.ram.perDevice * devices + M.ram.perIotGroup * iotGroups + queue * 1500 / 1e6;
    return {
      throughput, avg: agvN ? agvSum / agvN : null, p95: pct(0.95), p99: pct(0.99),
      jitter: jitterN ? jitterSum / jitterN : null,
      loss: sent ? 100 * dropped / sent : 0,
      queue, cpu, ram,
      camera: camBytes * 8 / run / 1e6,
      iotTimely: iotSent ? 100 * timely / iotSent : null
    };
  }
  return { step, result };
}

/* 4. LOGIC ADMISSION CONTROL & SO SÁNH SCHEDULER (từ scheduler_5g.js) */
const RATE = { cam: 25, uav: 25, agv: 0.08, iot: 0.000512 };
const STEP = { cam: 1, uav: 1, agv: 1, iot: 1000 };
const BASE = { A: { cam: 1 }, B: { agv: 1 }, C: { iot: 1000 }, D: { cam: 1, agv: 1, iot: 1000 } };

function admit(demand) {
  const units = [];
  for (const k in demand) for (const t of ['agv', 'iot', 'cam', 'uav']) {
    for (let i = 0; i * STEP[t] < demand[k][t]; i++) {
      const running = i * STEP[t] < ((BASE[k] || {})[t] || 0);
      units.push({ k, t, i, order: running ? 0 : 1 + i });
    }
  }
  units.sort((a, b) => a.order - b.order);
  const config = {}, rejected = { cam: 0, agv: 0, iot: 0, uav: 0 };
  for (const k in demand) config[k] = { cam: 0, agv: 0, iot: 0, uav: 0 };
  let load = 0;
  for (const u of units) {
    const mbps = RATE[u.t] * STEP[u.t];
    if (load + mbps <= MODEL.B + 1e-9) { load += mbps; config[u.k][u.t] += STEP[u.t]; }
    else rejected[u.t] += STEP[u.t];
  }
  return { config, rejected };
}

function simulate(mode, demand, warm = 0, run = 10, seed = MODEL.seed) {
  const adm = mode === 'ac' ? admit(demand) : { config: demand, rejected: null };
  const sim = createSim(adm.config, mode, MODEL, seed, warm, run);
  while (!sim.step(1e6));
  const r = sim.result();
  let offered = 0;
  for (const k in adm.config) for (const t in RATE) offered += adm.config[k][t] * RATE[t];
  return Object.assign(r, { mode, rejected: adm.rejected, offered, delivered: r.throughput });
}

window.Core = { getLoad, simulate };
})();

/* 5. NỐI LOGIC VỚI WEB VÀ HIỆU ỨNG */
(function () {
  const box = document.createElement('div');
  box.style.cssText = 'position:absolute;z-index:3;top:8px;left:8px;background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:8px';
  box.innerHTML = '<select><option value="fifo">FIFO</option><option value="prio" selected>Priority</option><option value="ac">Priority + Admission</option></select><div></div>';
  document.getElementById('view').appendChild(box);
  const select = box.querySelector('select'), out = box.querySelector('div');

  function run() {
    const cfg = Park5G.getConfig();
    for (const k in cfg) cfg[k].iot *= 1000; // 1 khối trên web = 1000 cảm biến

    const mode = select.value;
    const load = Core.getLoad(cfg);
    const r = Core.simulate(mode, cfg, 1, 3);
    const fx = window.Park5GEffects;
    const state = bad => bad ? 'congested' : 'normal';

    if (fx) {
      fx.setMode(mode === 'fifo' ? 'FIFO' : 'PRIORITY');
      fx.setNetworkState(state(mode === 'fifo' && load.over));
      fx.setSliceState('embb', state(mode !== 'ac' && load.over));
      fx.setSliceState('urllc', state(r.p99 > 20));
      fx.setSliceState('mmtc', state(r.iotTimely !== null && r.iotTimely < 99));
    }

    const f = v => v === null ? '-' : v.toFixed(1);
    out.innerHTML = `Tải yêu cầu: ${f(load.mbps)} / 85 Mbps<br>Thông lượng: ${f(r.throughput)} Mbps<br>
      Trễ AGV p99: ${f(r.p99)} ms<br>Mất gói: ${f(r.loss)} %<br>IoT đúng hạn: ${f(r.iotTimely)} %` +
      (r.rejected ? `<br>Bị từ chối: ${r.rejected.cam} camera, ${r.rejected.uav} drone` : '');
  }

  select.onchange = run;
  Park5G.onConfigChange(run);
})();