/* ============================================================================
 * park5g-engine.js — Park-5G 1 ms Discrete-Event Simulation Engine
 * Plain browser script (no ESM import/export). Exposes:
 *   - window.PARK5G_SPEC
 *   - window.Park5GEngine
 * ============================================================================ */
(function (global) {
  'use strict';

  // Note for Vite migration (Stage 2/3): Copy everything between the

  /**
   * Locked specification constants strictly matching `00_SPEC_LOCK.md`
   * (Park-5G Shared Private 5G-as-a-Service & 1ms Network Digital Twin).
   */
  const PARK5G_SPEC = Object.freeze({
    DT_MS: 1,                     // Simulation step Δ = 1 ms (10^-3 s)
    DT_SEC: 1e-3,
    RESERVE_RATIO_H: 0.15,        // Uplink reserve ratio h = 15% => B = 0.85 * C
    WEIGHTS: Object.freeze({
      video: 0.90,                // eMBB UL guaranteed weight
      agv: 0.06,                  // URLLC guaranteed weight
      iot: 0.04,                  // mMTC guaranteed weight
    }),
    // Strict surplus redistribution priority: AGV -> IoT -> Video
    SURPLUS_ORDER: Object.freeze(['agv', 'iot', 'video']),
    AGV_PACKET_BYTES: 100,        // L_a = 100 byte
    AGV_PERIOD_MS: 10,            // T_a = 10 ms (100 pkt/s/AGV = 0.08 Mbps/AGV)
    IOT_PACKET_BYTES: 100,        // L_s = 100 byte
    IOT_WINDOW_NORMAL_S: 60,      // W = 60 s steady reporting
    IOT_WINDOW_BURST_S: 1,        // W = 1 s shift-change burst (60x load)
    IOT_MAX_DELAY_MS: 38,         // Max FIFO queueing delay before IoT packets miss deadline
    DEFAULT_CAM_MBPS: 10,         // Reference Camera AI QC bitrate
    MIN_SAFE_AI_BITRATE_MBPS: 8,  // Lowest compression bitrate tested before AI degrades severely
    WILSON_Z_95: 1.96,            // Two-sided 95% confidence interval z-score
    WILSON_STANDARD_N: 12000,     // Standard 600 s run @ 20 probes/s
    SLA: Object.freeze({
      d95MaxMs: 20.0,             // AGV RTT d95 < 20 ms
      lossMax: 1e-3,              // p_miss < 0.1% and Wilson upper p_U < 0.1%
      videoGoodputMinRatio: 0.92, // G_min = 0.92 * rVideoMbps (works for Sc1, Sc2 & DEGRADE)
      fQcMax: 0.03,               // Max AI missed defect rate f_QC <= 3.0%
      etaSMin: 0.99,              // Min IoT on-time delivery ratio >= 99.0%
      eAccessMax: 0,              // Strict cross-DNN isolation E_access = 0
    }),
    // Finite buffer capacities K_i (bits) — total across 4 factories = 6,400,000 bits
    // Increased per-factory video buffer avoids local I-frame drops when 1 factory runs 3+ cams;
    // TOTAL_BUFFER_BITS equals sum of all per-slice buffers for strict FIFO vs Priority fairness.
    BUFFERS_PER_FACTORY_BITS: Object.freeze({
      video: 1_500_000,           // 4 * 1.5M = 6,000,000 bits
      agv: 60_000,                // 4 * 60k  =   240,000 bits
      iot: 40_000,                // 4 * 40k  =   160,000 bits
    }),
    BG_BUFFER_BITS: 1_500_000,    // Dedicated finite buffer for isolated background load R_0
    TOTAL_BUFFER_BITS: 6_400_000, // Shared FIFO capacity = exact sum of per-slice buffers
    BASE_RTT_D0_MS: 8.0,          // Baseline local UPF + MEC RTT (d0)
    FACTORY_IDS: Object.freeze(['factory_1', 'factory_2', 'factory_3', 'factory_4']),
    FACTORY_DNNS: Object.freeze({
      factory_1: 'dnn-factory-1',
      factory_2: 'dnn-factory-2',
      factory_3: 'dnn-factory-3',
      factory_4: 'dnn-factory-4',
    }),
  });

  /**
   * Deterministic Mulberry32 PRNG for reproducible traffic/I-frame/noise runs.
   * @param {number} seed
   * @returns {() => number}
   */
  function createSeededRng(seed) {
    let a = (seed >>> 0) || 1;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * Two-sided 95% Wilson confidence interval upper bound (00_SPEC_LOCK.md Section 4).
   * @param {number} pHat Observed loss ratio in [0, 1]
   * @param {number} [N=12000] Sample size
   * @param {number} [z=1.96] Standard normal quantile
   * @returns {number}
   */
  function computeWilsonUpper95(pHat, N = PARK5G_SPEC.WILSON_STANDARD_N, z = PARK5G_SPEC.WILSON_Z_95) {
    const p = Math.min(1, Math.max(0, Number(pHat) || 0));
    const n = Math.max(1, Number(N) || 1);
    const z2 = z * z;
    const denom = 1 + z2 / n;
    const center = p + z2 / (2 * n);
    const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
    return Math.min(1, (center + margin) / denom);
  }

  /**
   * Compute empirical quantile (e.g., 0.95 for d95, 0.99 for P99) from an array of numbers.
   * @param {number[]} values
   * @param {number} q
   * @returns {number}
   */
  function computeQuantile(values, q) {
    if (!values || values.length === 0) return PARK5G_SPEC.BASE_RTT_D0_MS;
    const sorted = values.slice().sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
    return sorted[idx];
  }

  /**
   * Compute uplink load budget B = (1 - h) * C, slice loads, total R, headroom H,
   * and maximum additional cameras n_cam_add_max (00_SPEC_LOCK.md Section 2).
   * @param {object} cfg Engine configuration object
   */
  function computeUplinkBudget(cfg) {
    const C = Math.max(1, Number(cfg.capacityMbps) || 80);
    const h = typeof cfg.reserveRatio === 'number' ? cfg.reserveRatio : PARK5G_SPEC.RESERVE_RATIO_H;
    const B = (1 - h) * C;
    const R0 = Math.max(0, Number(cfg.backgroundLoadMbps) || 0);
    const W = Math.max(0.1, Number(cfg.sensorWindowSec) || PARK5G_SPEC.IOT_WINDOW_NORMAL_S);
    const rNew = Math.max(0.1, Number(cfg.newCameraBitrateMbps) || PARK5G_SPEC.DEFAULT_CAM_MBPS);

    let totalCameras = 0;
    let totalAgvs = 0;
    let totalSensors = 0;
    let rVideoMbps = 0;

    for (const fid of PARK5G_SPEC.FACTORY_IDS) {
      const f = cfg.factories?.[fid];
      if (!f || !f.enabled) continue;
      const cams = Math.max(0, Number(f.cameras) || 0);
      const camRate = Math.max(0, Number(f.cameraBitrateMbps) || 0);
      const agvs = Math.max(0, Number(f.agvs) || 0);
      const sensors = Math.max(0, Number(f.sensors) || 0);
      totalCameras += cams;
      totalAgvs += agvs;
      totalSensors += sensors;
      rVideoMbps += cams * camRate;
    }

    const rAgvMbps = (8 * totalAgvs * PARK5G_SPEC.AGV_PACKET_BYTES) / (1000 * PARK5G_SPEC.AGV_PERIOD_MS);
    const rIotMbps = (8 * totalSensors * PARK5G_SPEC.IOT_PACKET_BYTES) / (1e6 * W);
    const uplinkTotalMbps = R0 + rVideoMbps + rAgvMbps + rIotMbps;
    const headroomMbps = B - uplinkTotalMbps;
    const nCamAddMax = Math.max(0, Math.floor(headroomMbps / rNew));

    return {
      capacityMbps: C,
      reserveRatio: h,
      budgetMbps: B,
      backgroundLoadMbps: R0,
      rVideoMbps,
      rAgvMbps,
      rIotMbps,
      uplinkTotalMbps,
      headroomMbps,
      nCamAddMax,
      totalCameras,
      totalAgvs,
      totalSensors,
    };
  }

  /**
   * Equal-share work-conserving water-filling across active queues in the same class.
   * @param {Object<string, number>} demands Map factoryId -> U_i (bits)
   * @param {number} totalBudget S_s (bits)
   * @returns {Object<string, number>} Map factoryId -> S_i (bits)
   */
  function allocateEqualShare(demands, totalBudget) {
    const weights = {};
    for (const key of Object.keys(demands)) {
      weights[key] = 1;
    }
    return allocateWeightedShare(demands, weights, totalBudget);
  }

  /**
   * Water-filling weighted distribution of a class service budget S_s across participants
   * (e.g. factories + optional isolated background stream '__bg__').
   * For the Video (eMBB) class, weights are proportional to active camera load per factory
   * rather than flat 1/4 splitting, preventing starvation of multi-camera factories while
   * preserving work-conserving water-filling so zero spare bandwidth is wasted.
   * @param {Object<string, number>} demands Map participantId -> U_i (bits)
   * @param {Object<string, number>} weights Map participantId -> positive weight
   * @param {number} totalBudget S_s (bits)
   * @returns {Object<string, number>} Map participantId -> S_i (bits)
   */
  function allocateWeightedShare(demands, weights, totalBudget) {
    const keys = Object.keys(demands);
    const alloc = {};
    let pool = [];
    for (const key of keys) {
      alloc[key] = 0;
      if (demands[key] > 0) pool.push(key);
    }

    let remaining = totalBudget;
    while (remaining > 1e-6 && pool.length > 0) {
      let totalWeight = 0;
      for (const key of pool) {
        totalWeight += Math.max(1e-3, weights[key] || 0);
      }
      if (totalWeight <= 0) break;

      const nextPool = [];
      let spent = 0;
      for (const key of pool) {
        const share = remaining * (Math.max(1e-3, weights[key] || 0) / totalWeight);
        const need = demands[key] - alloc[key];
        if (need <= share) {
          alloc[key] += need;
          spent += need;
        } else {
          alloc[key] += share;
          spent += share;
          nextPool.push(key);
        }
      }
      remaining -= spent;
      if (spent <= 1e-6) break;
      pool = nextPool;
    }
    return alloc;
  }

  /**
   * Core Park-5G 1ms Network Digital Twin Engine (IP-layer PoC).
   * Simulates 4 SME factories × 3 slices (eMBB UL, URLLC, mMTC), finite buffers,
   * FIFO vs Priority vs Priority+CAC policies, 7 SLA checks, Wilson 95% CI,
   * and cross-DNN isolation (E_access = 0).
   */
  class Park5GEngine {
    /**
     * @param {object} [initialConfig]
     */
    constructor(initialConfig = {}) {
      this.seed = initialConfig.seed ?? 202605;
      this.rng = createSeededRng(this.seed);
      this.simTimeMs = 0;
      this._accumMs = 0;

      // Default Scenario 1 baseline distributed across 4 factories:
      // Total = 6 cameras @ 10 Mbps, 10 AGVs, 3,000 sensors (W = 60 s)
      this.config = {
        mode: 'PRIORITY',         // 'FIFO' | 'PRIORITY' | 'CAC'
        capacityMbps: 80,         // C (Mbps)
        reserveRatio: PARK5G_SPEC.RESERVE_RATIO_H,
        backgroundLoadMbps: 0,    // R_0 (Mbps), e.g., 60 in Scenario 2
        newCameraBitrateMbps: 10, // Reference r for n_cam_add_max screening
        sensorWindowSec: PARK5G_SPEC.IOT_WINDOW_NORMAL_S, // 60 s or 1 s burst
        simulatedPSai: 0,         // Out-of-sample false acceptance rate p_sai
        dnnIsolationEnabled: true, // UPF/VLAN cross-DNN isolation switch (default ON)
        factories: {
          factory_1: { enabled: true, cameras: 2, cameraBitrateMbps: 10, agvs: 3, sensors: 750, dnn: PARK5G_SPEC.FACTORY_DNNS.factory_1 },
          factory_2: { enabled: true, cameras: 2, cameraBitrateMbps: 10, agvs: 3, sensors: 750, dnn: PARK5G_SPEC.FACTORY_DNNS.factory_2 },
          factory_3: { enabled: true, cameras: 1, cameraBitrateMbps: 10, agvs: 2, sensors: 750, dnn: PARK5G_SPEC.FACTORY_DNNS.factory_3 },
          factory_4: { enabled: true, cameras: 1, cameraBitrateMbps: 10, agvs: 2, sensors: 750, dnn: PARK5G_SPEC.FACTORY_DNNS.factory_4 },
        },
      };

      this.lastCacDecision = {
        decision: 'ACCEPT',
        reasonCode: 'BASELINE_READY',
        suggestedBitrateMbps: null,
        message: 'Cấu hình nền khởi tạo đạt 7/7 ràng buộc SLA.',
        timestampMs: 0,
      };

      this.securityLog = [];
      this.blockedCrossDnnCount = 0;
      this.eAccess = 0; // Always 0 under UPF/DNN/VLAN isolation

      // Shared FIFO buffer state (bits) tracked accurately per traffic class
      this.fifoQueueBits = 0;
      this.fifoVideoBits = 0;
      this.fifoBgBits = 0;
      this.fifoAgvBits = 0;
      this.fifoIotBits = 0;
      this.fifoDroppedBits = 0;

      // Isolated background load R_0 queue (separated completely from factory_1..factory_4)
      this.bgQueueBits = 0;

      // Per-factory, per-slice finite buffers Q_i (bits)
      this.queues = {};
      for (const fid of PARK5G_SPEC.FACTORY_IDS) {
        this.queues[fid] = { video: 0, agv: 0, iot: 0 };
      }

      // Sliding window buffers:
      // - 1,000 ms for responsive video goodput & AI QC
      // - 5,000 ms (50 x 100 ms ring buffer) for AGV loss & IoT on-time recovery
      this.windowTicks = 1000;
      this.agvRttSamples = [];     // Measured RTT samples (ms)
      this.agvPredSamples = [];    // Twin predicted RTT samples (ms)

      this.packetWindowBucketMs = 100;
      this.packetWindowBucketCount = 50; // 50 * 100 ms = 5,000 ms sliding window
      this.packetWindowBuckets = Array.from({ length: this.packetWindowBucketCount }, () => ({
        bucketId: -1,
        agvSent: 0,
        agvLost: 0,
        iotSent: 0,
        iotOnTime: 0,
      }));

      this.videoDeliveredBitsWindow = [];
      this.videoArrivedBitsWindow = [];
      this.videoDroppedBitsWindow = [];

      // Sliding window of expected floating-point (tp, fn) batches (20 x 50 ms = 1 s)
      this.aiQcWindow = [];
      this.aiQcWindowSize = 20;

      // Per-factory live telemetry summary
      this.factoryStats = {};
      for (const fid of PARK5G_SPEC.FACTORY_IDS) {
        this.factoryStats[fid] = {
          videoMbps: 0,
          agvMbps: 0,
          iotMbps: 0,
          queueVideoBits: 0,
          queueAgvBits: 0,
          queueIotBits: 0,
          droppedBits: 0,
        };
      }

      // Apply any caller-supplied overrides before building initial snapshot
      if (initialConfig && Object.keys(initialConfig).length > 0) {
        this.setConfig(initialConfig);
      } else {
        this._cachedSnapshot = this._buildSnapshot();
      }
    }

    /**
     * Reset all finite queues and sliding window telemetry buffers cleanly.
     */
    resetRuntimeState() {
      this.rng = createSeededRng(this.seed);
      this.simTimeMs = 0;
      this._accumMs = 0;

      this.fifoQueueBits = 0;
      this.fifoVideoBits = 0;
      this.fifoBgBits = 0;
      this.fifoAgvBits = 0;
      this.fifoIotBits = 0;
      this.fifoDroppedBits = 0;
      this.bgQueueBits = 0;

      for (const fid of PARK5G_SPEC.FACTORY_IDS) {
        this.queues[fid] = { video: 0, agv: 0, iot: 0 };
        this.factoryStats[fid].queueVideoBits = 0;
        this.factoryStats[fid].queueAgvBits = 0;
        this.factoryStats[fid].queueIotBits = 0;
        this.factoryStats[fid].droppedBits = 0;
      }

      this.agvRttSamples = [];
      this.agvPredSamples = [];
      this.videoDeliveredBitsWindow = [];
      this.videoArrivedBitsWindow = [];
      this.videoDroppedBitsWindow = [];
      this.aiQcWindow = [];

      for (let i = 0; i < this.packetWindowBucketCount; i++) {
        const b = this.packetWindowBuckets[i];
        b.bucketId = -1;
        b.agvSent = 0;
        b.agvLost = 0;
        b.iotSent = 0;
        b.iotOnTime = 0;
      }
    }

    /**
     * Update engine configuration cleanly.
     * @param {object} partial
     */
    setConfig(partial = {}) {
      try {
        let modeChanged = false;
        if (partial.mode && ['FIFO', 'PRIORITY', 'CAC'].includes(partial.mode)) {
          if (partial.mode !== this.config.mode) modeChanged = true;
          this.config.mode = partial.mode;
        }
        if (typeof partial.capacityMbps === 'number' && partial.capacityMbps > 0) {
          this.config.capacityMbps = partial.capacityMbps;
        }
        if (typeof partial.reserveRatio === 'number' && partial.reserveRatio >= 0 && partial.reserveRatio < 1) {
          this.config.reserveRatio = partial.reserveRatio;
        }
        if (typeof partial.backgroundLoadMbps === 'number' && partial.backgroundLoadMbps >= 0) {
          this.config.backgroundLoadMbps = partial.backgroundLoadMbps;
        }
        if (typeof partial.newCameraBitrateMbps === 'number' && partial.newCameraBitrateMbps > 0) {
          this.config.newCameraBitrateMbps = partial.newCameraBitrateMbps;
        }
        if (typeof partial.sensorWindowSec === 'number' && partial.sensorWindowSec > 0) {
          this.config.sensorWindowSec = partial.sensorWindowSec;
        }
        if (typeof partial.simulatedPSai === 'number' && partial.simulatedPSai >= 0) {
          this.config.simulatedPSai = partial.simulatedPSai;
        }
        if (typeof partial.dnnIsolationEnabled === 'boolean') {
          this.config.dnnIsolationEnabled = partial.dnnIsolationEnabled;
          if (this.config.dnnIsolationEnabled) {
            // Restoring UPF/VLAN isolation clears prior test breach counter
            this.eAccess = 0;
          }
        }
        if (typeof partial.seed === 'number') {
          this.seed = partial.seed;
        }

        if (partial.factories && typeof partial.factories === 'object') {
          for (const fid of PARK5G_SPEC.FACTORY_IDS) {
            const upd = partial.factories[fid];
            if (!upd) continue;
            const cur = this.config.factories[fid];
            if (typeof upd.enabled === 'boolean') cur.enabled = upd.enabled;
            if (typeof upd.cameras === 'number') cur.cameras = Math.max(0, Math.round(upd.cameras));
            if (typeof upd.cameraBitrateMbps === 'number' && upd.cameraBitrateMbps > 0) {
              cur.cameraBitrateMbps = upd.cameraBitrateMbps;
            }
            if (typeof upd.agvs === 'number') cur.agvs = Math.max(0, Math.round(upd.agvs));
            if (typeof upd.sensors === 'number') cur.sensors = Math.max(0, Math.round(upd.sensors));
          }
        }

        if (partial.resetQueues || modeChanged) {
          this.agvRttSamples = [];
          this.agvPredSamples = [];
          // Clear stale opposite-mode queues when switching between FIFO and Priority
          this.fifoQueueBits = 0;
          this.fifoVideoBits = 0;
          this.fifoBgBits = 0;
          this.fifoAgvBits = 0;
          this.fifoIotBits = 0;
          this.bgQueueBits = 0;
          for (const fid of PARK5G_SPEC.FACTORY_IDS) {
            this.queues[fid] = { video: 0, agv: 0, iot: 0 };
          }
          if (partial.resetQueues) {
            this.resetRuntimeState();
          }
        }

        let activeAgvsAfter = 0;
        for (const fid of PARK5G_SPEC.FACTORY_IDS) {
          const f = this.config.factories[fid];
          if (f.enabled) activeAgvsAfter += f.agvs;
        }
        if (activeAgvsAfter === 0) {
          this.agvRttSamples = [];
          this.agvPredSamples = [];
        }

        this._cachedSnapshot = this._buildSnapshot();
        return this._cachedSnapshot;
      } catch (err) {
        console.error('[Park5GEngine.setConfig] Error:', err);
        return this._cachedSnapshot;
      }
    }

    /**
     * Advance real-time simulation smoothly by `elapsedMs` using discrete 1 ms steps.
     * Clamps max ticks per animation frame to avoid freeze after tab backgrounding.
     * @param {number} elapsedMs
     */
    step(elapsedMs) {
      try {
        const safeMs = Math.max(0, Math.min(200, Number(elapsedMs) || 0));
        this._accumMs += safeMs;
        const ticks = Math.floor(this._accumMs / PARK5G_SPEC.DT_MS);
        if (ticks > 0) {
          this._accumMs -= ticks * PARK5G_SPEC.DT_MS;
          for (let i = 0; i < ticks; i++) {
            this._tick1ms();
          }
          this._cachedSnapshot = this._buildSnapshot();
        }
        return this._cachedSnapshot;
      } catch (err) {
        console.error('[Park5GEngine.step] Error:', err);
        return this._cachedSnapshot;
      }
    }

    /**
     * Generate 1 ms traffic arrivals (bits & packet counts) for all 4 factories + isolated R_0.
     * Models synchronized Camera AI GOP I-frame bursts (12 ms every 250 ms) with exact mean = 1.0x.
     * @param {number} k Current simulation millisecond index
     */
    _generateArrivals1ms(k) {
      const arrivals = {};
      const W = Math.max(0.1, this.config.sensorWindowSec);

      // Periodic I-frame burst: 12 ms every 250 ms at 4.0x;
      // remaining 238 ms at 0.8487395x => long-term average = (12*4 + 238*0.8487395)/250 = 1.000
      const inIFrameBurst = (k % 250) < 12;
      const gopMultiplier = inIFrameBurst ? 4.0 : 0.8487395;

      for (let idx = 0; idx < PARK5G_SPEC.FACTORY_IDS.length; idx++) {
        const fid = PARK5G_SPEC.FACTORY_IDS[idx];
        const f = this.config.factories[fid];

        if (!f.enabled) {
          arrivals[fid] = { video: 0, agv: 0, iot: 0, agvPackets: 0, iotPackets: 0 };
          this.factoryStats[fid].videoMbps = 0;
          this.factoryStats[fid].agvMbps = 0;
          this.factoryStats[fid].iotMbps = 0;
          continue;
        }

        // 1) Camera AI (eMBB UL): Mbps * 1000 = bits per 1 ms
        const jitterFactor = 0.97 + this.rng() * 0.06;
        const videoBits = f.cameras > 0
          ? f.cameras * f.cameraBitrateMbps * 1000 * gopMultiplier * jitterFactor
          : 0;

        // 2) AGV (URLLC): 100 bytes = 800 bits every T_a = 10 ms
        const agvPackets = (f.agvs > 0 && (k % PARK5G_SPEC.AGV_PERIOD_MS === 0)) ? f.agvs : 0;
        const agvBits = agvPackets * PARK5G_SPEC.AGV_PACKET_BYTES * 8;

        // 3) IoT Sensors (mMTC): n_s sensors sending 100 bytes over window W (60 s or 1 s burst)
        const expectedIotPktsPerMs = f.sensors / (W * 1000);
        let iotPackets = Math.floor(expectedIotPktsPerMs);
        if (this.rng() < (expectedIotPktsPerMs - iotPackets)) {
          iotPackets += 1;
        }
        const iotBits = iotPackets * PARK5G_SPEC.IOT_PACKET_BYTES * 8;

        arrivals[fid] = { video: videoBits, agv: agvBits, iot: iotBits, agvPackets, iotPackets };
        this.factoryStats[fid].videoMbps = videoBits / 1000;
        this.factoryStats[fid].agvMbps = (8 * f.agvs * PARK5G_SPEC.AGV_PACKET_BYTES) / (1000 * PARK5G_SPEC.AGV_PERIOD_MS);
        this.factoryStats[fid].iotMbps = (8 * f.sensors * PARK5G_SPEC.IOT_PACKET_BYTES) / (1e6 * W);
      }

      // Background load R0 (e.g. Scenario 2) treated as isolated background eMBB stream
      const bgBits = (this.config.backgroundLoadMbps || 0) * 1000;
      return { arrivals, bgBits };
    }

    /**
     * Retrieve or reset the active 100 ms ring-buffer bucket for 5-second packet telemetry.
     * @param {number} tickMs
     */
    _getCurrentPacketBucket(tickMs) {
      const bucketId = Math.floor(tickMs / this.packetWindowBucketMs);
      const slot = bucketId % this.packetWindowBucketCount;
      const bucket = this.packetWindowBuckets[slot];
      if (bucket.bucketId !== bucketId) {
        bucket.bucketId = bucketId;
        bucket.agvSent = 0;
        bucket.agvLost = 0;
        bucket.iotSent = 0;
        bucket.iotOnTime = 0;
      }
      return bucket;
    }

    /**
     * Aggregate AGV and IoT packet counters over the trailing 5,000 ms sliding window.
     */
    _sumPacketWindow() {
      const currentBucketId = Math.floor(Math.max(0, this.simTimeMs - 1) / this.packetWindowBucketMs);
      let agvWindowSent = 0;
      let agvWindowLost = 0;
      let iotWindowSent = 0;
      let iotWindowOnTime = 0;

      for (let i = 0; i < this.packetWindowBucketCount; i++) {
        const b = this.packetWindowBuckets[i];
        if (b.bucketId >= 0 && (currentBucketId - b.bucketId) < this.packetWindowBucketCount) {
          agvWindowSent += b.agvSent;
          agvWindowLost += b.agvLost;
          iotWindowSent += b.iotSent;
          iotWindowOnTime += b.iotOnTime;
        }
      }
      return { agvWindowSent, agvWindowLost, iotWindowSent, iotWindowOnTime };
    }

    /**
     * Execute a single discrete 1 ms step (Δ = 10^-3 s) updating finite queues & KPIs.
     */
    _tick1ms() {
      const k = this.simTimeMs;
      const C = this.config.capacityMbps;
      const S = 1000 * C; // Total link service budget per 1 ms step: S = 10^6 * C * Δ (bits)
      const { arrivals, bgBits } = this._generateArrivals1ms(k);
      const pktBucket = this._getCurrentPacketBucket(k);

      let tickVideoArrived = 0;
      let tickVideoDelivered = 0;
      let tickVideoDropped = 0;
      let tickAgvArrived = 0;
      let tickIotArrived = 0;
      let tickAgvPackets = 0;
      let tickIotPackets = 0;

      for (const fid of PARK5G_SPEC.FACTORY_IDS) {
        tickVideoArrived += arrivals[fid].video;
        tickAgvArrived += arrivals[fid].agv;
        tickIotArrived += arrivals[fid].iot;
        tickAgvPackets += arrivals[fid].agvPackets;
        tickIotPackets += arrivals[fid].iotPackets;
      }

      const isFifo = this.config.mode === 'FIFO';

      if (isFifo) {
        // ===================================================================
        // MODE 1: SINGLE SHARED FIFO QUEUE (No Slicing Isolation)
        // Tracks exact per-class occupancy (video, bg, agv, iot) so D & L
        // split strictly by true class share (zero hardcoded 0.94 constant).
        // ===================================================================
        const uVideo = this.fifoVideoBits + tickVideoArrived;
        const uBg = this.fifoBgBits + bgBits;
        const uAgv = this.fifoAgvBits + tickAgvArrived;
        const uIot = this.fifoIotBits + tickIotArrived;

        const prevQ = this.fifoQueueBits;
        const totalArrivalBits = tickVideoArrived + bgBits + tickAgvArrived + tickIotArrived;
        const U = uVideo + uBg + uAgv + uIot;
        const D = Math.min(U, S);
        const remAfterServe = Math.max(0, U - D);
        const L = Math.max(0, remAfterServe - PARK5G_SPEC.TOTAL_BUFFER_BITS);
        const nextQ = Math.min(PARK5G_SPEC.TOTAL_BUFFER_BITS, remAfterServe);

        // Exact per-class proportional shares in shared FIFO
        const fracV = U > 0 ? uVideo / U : 0;
        const fracBg = U > 0 ? uBg / U : 0;
        const fracAgv = U > 0 ? uAgv / U : 0;
        const fracIot = U > 0 ? uIot / U : 0;

        this.fifoVideoBits = nextQ * fracV;
        this.fifoBgBits = nextQ * fracBg;
        this.fifoAgvBits = nextQ * fracAgv;
        this.fifoIotBits = nextQ * fracIot;
        this.fifoQueueBits = nextQ;
        this.fifoDroppedBits += L;

        // Useful video goodput strictly excludes isolated background R_0 (`bgBits`)
        tickVideoDelivered = D * fracV;
        tickVideoDropped = L * fracV;

        // Update mirrored per-factory telemetry bars for visual consistency
        const enabledFids = PARK5G_SPEC.FACTORY_IDS.filter((id) => this.config.factories[id].enabled);
        const div = Math.max(1, enabledFids.length);
        for (const fid of PARK5G_SPEC.FACTORY_IDS) {
          const active = this.config.factories[fid].enabled;
          this.factoryStats[fid].queueVideoBits = active ? this.fifoVideoBits / div : 0;
          this.factoryStats[fid].queueAgvBits = active ? this.fifoAgvBits / div : 0;
          this.factoryStats[fid].queueIotBits = active ? this.fifoIotBits / div : 0;
        }

        // AGV RTT & Loss measurement in FIFO:
        // AGV packet enters behind full shared FIFO backlog (head-of-line blocking by video I-frames!)
        if (tickAgvPackets > 0) {
          pktBucket.agvSent += tickAgvPackets;
          // Predicted RTT: d_hat = d0 + 1000 * q / c (ms)
          const qAheadBits = prevQ + totalArrivalBits * 0.5;
          const predRtt = PARK5G_SPEC.BASE_RTT_D0_MS + (qAheadBits / (1000 * C));
          const measNoise = (this.rng() - 0.5) * 0.9;
          const measRtt = Math.max(PARK5G_SPEC.BASE_RTT_D0_MS, predRtt + measNoise);

          const agvDropProb = uAgv > 0 ? Math.min(1, (L * fracAgv) / uAgv) : 0;
          let lostCount = 0;
          if (agvDropProb > 0) {
            for (let p = 0; p < tickAgvPackets; p++) {
              if (this.rng() < agvDropProb) lostCount++;
            }
          }
          pktBucket.agvLost += lostCount;
          this._recordAgvSample(measRtt, predRtt);
        }

        // IoT on-time delivery in FIFO using IOT_MAX_DELAY_MS = 38 ms deadline
        if (tickIotPackets > 0) {
          pktBucket.iotSent += tickIotPackets;
          const iotDelayMs = PARK5G_SPEC.BASE_RTT_D0_MS + (nextQ / (1000 * C));
          const iotDropProb = uIot > 0 ? Math.min(1, (L * fracIot) / uIot) : 0;
          const lateProb = iotDelayMs > PARK5G_SPEC.IOT_MAX_DELAY_MS
            ? Math.min(0.65, 0.12 + ((iotDelayMs - PARK5G_SPEC.IOT_MAX_DELAY_MS) / 45) * 0.48)
            : 0;

          let lostIot = 0;
          let lateIot = 0;
          for (let p = 0; p < tickIotPackets; p++) {
            if (iotDropProb > 0 && this.rng() < iotDropProb) {
              lostIot++;
            } else if (lateProb > 0 && this.rng() < lateProb) {
              lateIot++;
            }
          }
          pktBucket.iotOnTime += Math.max(0, tickIotPackets - lostIot - lateIot);
        }

      } else {
        // ===================================================================
        // MODE 2 & 3: CLASS-BASED PRIORITY QUEUEING (S-NSSAI)
        // Guaranteed weights w = (0.90, 0.06, 0.04) for Video / AGV / IoT
        // Strict surplus redistribution order: AGV -> IoT -> Video
        // Background load R_0 is isolated in `this.bgQueueBits` ('__bg__').
        // ===================================================================
        const demands = { video: {}, agv: {}, iot: {} };
        const videoWeights = {};
        let W_v = 0, W_a = 0, W_iot = 0;

        for (const fid of PARK5G_SPEC.FACTORY_IDS) {
          const f = this.config.factories[fid];
          const uV = this.queues[fid].video + arrivals[fid].video;
          const uA = this.queues[fid].agv + arrivals[fid].agv;
          const uI = this.queues[fid].iot + arrivals[fid].iot;

          demands.video[fid] = uV;
          demands.agv[fid] = uA;
          demands.iot[fid] = uI;

          // Equal weight among backlogged SMEs in eMBB video class (spec 6.3.1.2)
          videoWeights[fid] = 1;

          W_v += uV;
          W_a += uA;
          W_iot += uI;
        }

        // Separate background stream R_0 inside eMBB class without touching factory_1's queue
        const uBg = this.bgQueueBits + bgBits;
        if (uBg > 0) {
          demands.video.__bg__ = uBg;
          videoWeights.__bg__ = 1;
          W_v += uBg;
        }

        // Step 1: Guaranteed share F_s = min(W_s, w_s * S)
        const F_v = Math.min(W_v, PARK5G_SPEC.WEIGHTS.video * S);
        const F_a = Math.min(W_a, PARK5G_SPEC.WEIGHTS.agv * S);
        const F_iot = Math.min(W_iot, PARK5G_SPEC.WEIGHTS.iot * S);

        // Step 2: Surplus E = S - sum(F_s)
        let E = Math.max(0, S - (F_v + F_a + F_iot));

        // Step 3: Strict surplus redistribution: AGV -> IoT -> Video
        const e_a = Math.min(W_a - F_a, E);
        E -= e_a;
        const e_iot = Math.min(W_iot - F_iot, E);
        E -= e_iot;
        const e_v = Math.min(W_v - F_v, E);

        const S_a = F_a + e_a;
        const S_iot = F_iot + e_iot;
        const S_v = F_v + e_v;

        // Step 4: Weighted water-filling for Video (by active camera load + isolated R_0);
        // equal-share water-filling for AGV and IoT across active factories.
        const allocA = allocateEqualShare(demands.agv, S_a);
        const allocIot = allocateEqualShare(demands.iot, S_iot);
        const allocV = allocateWeightedShare(demands.video, videoWeights, S_v);

        // Update isolated background queue R_0 (never added to camera video goodput)
        if (uBg > 0) {
          const dBg = Math.min(uBg, allocV.__bg__ || 0);
          this.bgQueueBits = Math.min(PARK5G_SPEC.BG_BUFFER_BITS, uBg - dBg);
        } else {
          this.bgQueueBits = 0;
        }

        let tickAgvDroppedBits = 0;
        let tickIotDroppedBits = 0;

        // Step 5: Exact finite-buffer conservation equations (00_SPEC_LOCK.md Section 3.1)
        for (const fid of PARK5G_SPEC.FACTORY_IDS) {
          // Video (pure SME camera traffic only)
          const Uv = demands.video[fid];
          const Dv = Math.min(Uv, allocV[fid] || 0);
          const Lv = Math.max(0, Uv - Dv - PARK5G_SPEC.BUFFERS_PER_FACTORY_BITS.video);
          this.queues[fid].video = Math.min(PARK5G_SPEC.BUFFERS_PER_FACTORY_BITS.video, Uv - Dv);

          tickVideoDelivered += Dv;
          tickVideoDropped += Lv;

          // AGV
          const Ua = demands.agv[fid];
          const Da = Math.min(Ua, allocA[fid]);
          const La = Math.max(0, Ua - Da - PARK5G_SPEC.BUFFERS_PER_FACTORY_BITS.agv);
          this.queues[fid].agv = Math.min(PARK5G_SPEC.BUFFERS_PER_FACTORY_BITS.agv, Ua - Da);
          tickAgvDroppedBits += La;

          // IoT
          const Ui = demands.iot[fid];
          const Di = Math.min(Ui, allocIot[fid]);
          const Li = Math.max(0, Ui - Di - PARK5G_SPEC.BUFFERS_PER_FACTORY_BITS.iot);
          this.queues[fid].iot = Math.min(PARK5G_SPEC.BUFFERS_PER_FACTORY_BITS.iot, Ui - Di);
          tickIotDroppedBits += Li;

          // Save per-factory stats
          this.factoryStats[fid].queueVideoBits = this.queues[fid].video;
          this.factoryStats[fid].queueAgvBits = this.queues[fid].agv;
          this.factoryStats[fid].queueIotBits = this.queues[fid].iot;
          this.factoryStats[fid].droppedBits += Lv + La + Li;
        }

        // AGV RTT & Loss measurement in Priority mode:
        // Effective AGV service rate is at least guaranteed w_a * C * 10^6 bit/s (4.8 Mbps @ C=80)
        if (tickAgvPackets > 0) {
          pktBucket.agvSent += tickAgvPackets;
          const cAgvBitPerSec = Math.max(PARK5G_SPEC.WEIGHTS.agv * C * 1e6, S_a * 1000);
          // Queueing time for simultaneous AGV burst W_a served at c_agv:
          // At C=80, 10 AGVs = 8,000 bits / 4,800,000 bps = 1.67 ms exact!
          const predRtt = PARK5G_SPEC.BASE_RTT_D0_MS + (1000 * W_a) / cAgvBitPerSec;
          const measNoise = (this.rng() - 0.5) * 0.55;
          const measRtt = Math.max(PARK5G_SPEC.BASE_RTT_D0_MS, predRtt + measNoise);

          if (tickAgvDroppedBits > 0) {
            const lostPkts = Math.min(tickAgvPackets, Math.ceil(tickAgvDroppedBits / (PARK5G_SPEC.AGV_PACKET_BYTES * 8)));
            pktBucket.agvLost += lostPkts;
          }
          this._recordAgvSample(measRtt, predRtt);
        }

        // IoT on-time delivery in Priority mode
        if (tickIotPackets > 0) {
          pktBucket.iotSent += tickIotPackets;
          const lostIot = tickIotDroppedBits > 0
            ? Math.min(tickIotPackets, Math.ceil(tickIotDroppedBits / (PARK5G_SPEC.IOT_PACKET_BYTES * 8)))
            : 0;
          pktBucket.iotOnTime += Math.max(0, tickIotPackets - lostIot);
        }
      }

      // Update video sliding window (1000 ms)
      this.videoArrivedBitsWindow.push(tickVideoArrived);
      this.videoDeliveredBitsWindow.push(tickVideoDelivered);
      this.videoDroppedBitsWindow.push(tickVideoDropped);
      if (this.videoDeliveredBitsWindow.length > this.windowTicks) {
        this.videoArrivedBitsWindow.shift();
        this.videoDeliveredBitsWindow.shift();
        this.videoDroppedBitsWindow.shift();
      }

      // Update AI QC defect detection counters (TP, FN) every 50 ms (~20 inspected frames/s)
      if (k % 50 === 0) {
        this._updateAiQcCounters();
      }

      this.simTimeMs += 1;
    }

    /**
     * Record AGV RTT measured & Twin-predicted sample in sliding window.
     */
    _recordAgvSample(measRtt, predRtt) {
      this.agvRttSamples.push(measRtt);
      this.agvPredSamples.push(predRtt);
      const maxSamples = 200; // Last 2 seconds of AGV cycles (every 10 ms)
      if (this.agvRttSamples.length > maxSamples) {
        this.agvRttSamples.shift();
        this.agvPredSamples.shift();
      }
    }

    /**
     * Update AI QC FN/TP counters based on active camera compression bitrate & video frame loss.
     */
    _updateAiQcCounters() {
      let activeCams = 0;
      let weightedBitrateSum = 0;
      for (const fid of PARK5G_SPEC.FACTORY_IDS) {
        const f = this.config.factories[fid];
        if (f.enabled && f.cameras > 0) {
          activeCams += f.cameras;
          weightedBitrateSum += f.cameras * f.cameraBitrateMbps;
        }
      }
      if (activeCams === 0) return;

      const avgBitrate = weightedBitrateSum / activeCams;
      const arrivedSum = this.videoArrivedBitsWindow.reduce((a, b) => a + b, 0);
      const droppedSum = this.videoDroppedBitsWindow.reduce((a, b) => a + b, 0);
      const videoLossRate = arrivedSum > 0 ? droppedSum / arrivedSum : 0;

      // Deterministic quality-vs-bitrate model calibrated to Park-5G:
      // 10 Mbps => 1.2% FNR; 9 Mbps => 1.8% FNR (passes <=3%); 8 Mbps => 2.4% FNR; <7.5 Mbps degrades rapidly
      let compressionPenalty = 0;
      if (avgBitrate < 10) {
        const drop = 10 - avgBitrate;
        compressionPenalty = drop <= 2 ? drop * 0.006 : 0.012 + (drop - 2) * 0.015;
      }
      const effectiveFnr = Math.min(0.45, 0.012 + compressionPenalty + videoLossRate * 1.5);

      // Expected continuous floating-point counts (no Math.round quantization distortion)
      const batchDefects = 20;
      const fn = batchDefects * effectiveFnr;
      const tp = batchDefects - fn;

      this.aiQcWindow.push({ tp, fn });
      if (this.aiQcWindow.length > this.aiQcWindowSize) {
        this.aiQcWindow.shift();
      }
    }

    /**
     * Run deterministic batch of N milliseconds synchronously (used for unit tests & CAC shadow replay).
     * @param {number} durationMs
     */
    runBatch(durationMs) {
      const ticks = Math.max(1, Math.floor(durationMs));
      for (let i = 0; i < ticks; i++) {
        this._tick1ms();
      }
      this._cachedSnapshot = this._buildSnapshot();
      return this._cachedSnapshot;
    }

    /**
     * Simulate cross-DNN access attempt between two SMEs.
     * When `dnnIsolationEnabled` is true: blocked at UPF/VLAN (E_access = 0).
     * When `dnnIsolationEnabled` is false: simulates misconfiguration breach (E_access > 0), failing SLA #7 & locking CAC.
     * @param {string} fromFactory e.g. 'factory_1'
     * @param {string} toFactory e.g. 'factory_2'
     */
    triggerCrossDnnAttack(fromFactory = 'factory_1', toFactory = 'factory_2') {
      const fromDnn = PARK5G_SPEC.FACTORY_DNNS[fromFactory] || 'dnn-unknown';
      const toDnn = PARK5G_SPEC.FACTORY_DNNS[toFactory] || 'dnn-unknown';
      const isolated = this.config.dnnIsolationEnabled !== false;

      let event;
      if (isolated) {
        this.blockedCrossDnnCount += 1;
        this.eAccess = 0;
        event = {
          id: `SEC-${Date.now()}-${this.blockedCrossDnnCount}`,
          timestampMs: this.simTimeMs,
          fromFactory,
          toFactory,
          fromDnn,
          toDnn,
          blocked: true,
          eAccess: 0,
          rule: 'UPF_LOCAL_BREAKOUT_DNN_DENY',
          message: `CHẶN TRUY CẬP CHÉO: ${fromFactory} (${fromDnn}) -> ${toFactory} (${toDnn}) bị cô lập tại UPF/VLAN (E_access = 0).`,
        };
      } else {
        this.eAccess += 1;
        event = {
          id: `BREACH-${Date.now()}-${this.eAccess}`,
          timestampMs: this.simTimeMs,
          fromFactory,
          toFactory,
          fromDnn,
          toDnn,
          blocked: false,
          eAccess: this.eAccess,
          rule: 'DNN_ISOLATION_DISABLED_BREACH',
          message: `VI PHẠM SLA #7 (RÒ RỈ DNN): ${fromFactory} (${fromDnn}) đã truy cập trái phép sang ${toFactory} (${toDnn})! E_access = ${this.eAccess} > 0 — Đã khóa CAC.`,
        };
      }

      this.securityLog.unshift(event);
      if (this.securityLog.length > 10) this.securityLog.pop();
      this._cachedSnapshot = this._buildSnapshot();
      return event;
    }

    /**
     * Evaluate a proposed device expansion or factory re-enable via Admission Control (CAC)
     * using 1ms Twin shadow replay. Enforces all 7 SLA checks + Safety Lock.
     * @param {object} proposal { factoryId, addCameras, cameraBitrateMbps, addAgvs, addSensors, enableFactory }
     */
    evaluateAdmission(proposal = {}) {
      try {
        const currentSnap = this.getSnapshot();

        // 1) Safety Lock Check: p_sai > 0
        if (this.config.simulatedPSai > 0) {
          const res = {
            decision: 'REJECT',
            reasonCode: 'ADMISSION_LOCKED_PSAI',
            suggestedBitrateMbps: null,
            message: `KHÓA AN TOÀN: p_sai = ${(this.config.simulatedPSai * 100).toFixed(1)}% > 0 trên tập kiểm định ngoài mẫu. Tạm dừng phê duyệt để hiệu chỉnh Bản sao số.`,
            timestampMs: this.simTimeMs,
          };
          this.lastCacDecision = res;
          this._cachedSnapshot = this._buildSnapshot();
          return res;
        }

        // 2) Safety Lock Check: Baseline F(0) = ∅ (current config already violates SLA)
        if (!currentSnap.slaChecks.allPassed) {
          const res = {
            decision: 'REJECT',
            reasonCode: 'ADMISSION_LOCKED_BASELINE_SLA',
            suggestedBitrateMbps: null,
            message: 'KHÓA AN TOÀN: Cấu hình nền hiện tại đang vi phạm SLA (F(0) = ∅). Tạm dừng tiếp nhận thiết bị mới.',
            timestampMs: this.simTimeMs,
          };
          this.lastCacDecision = res;
          this._cachedSnapshot = this._buildSnapshot();
          return res;
        }

        // 3) Validate Factory / DNN identity
        const fid = proposal.factoryId || 'factory_1';
        if (!PARK5G_SPEC.FACTORY_IDS.includes(fid)) {
          const res = {
            decision: 'REJECT',
            reasonCode: 'INVALID_SME_DNN',
            suggestedBitrateMbps: null,
            message: `Từ chối: Không tìm thấy hồ sơ thuê bao/DNN hợp lệ cho ${fid}.`,
            timestampMs: this.simTimeMs,
          };
          this.lastCacDecision = res;
          return res;
        }

        const addCameras = Math.max(0, Math.round(proposal.addCameras || 0));
        const addAgvs = Math.max(0, Math.round(proposal.addAgvs || 0));
        const addSensors = Math.max(0, Math.round(proposal.addSensors || 0));
        const isEnablingFactory = Boolean(proposal.enableFactory);
        const reqBitrate = proposal.cameraBitrateMbps || this.config.factories[fid].cameraBitrateMbps || PARK5G_SPEC.DEFAULT_CAM_MBPS;
        const addedParts = [];
        if (addCameras > 0) addedParts.push(`+${addCameras} cam`);
        if (addAgvs > 0) addedParts.push(`+${addAgvs} AGV`);
        if (addSensors > 0) addedParts.push(`+${addSensors} IoT`);
        const targetDesc = isEnablingFactory
          ? `bật ${fid} (${this.config.factories[fid].cameras + addCameras} cam, ${this.config.factories[fid].agvs + addAgvs} AGV)`
          : `(${addedParts.length > 0 ? addedParts.join(', ') : 'cấu hình mới'}) tại ${fid}`;

        // Helper to run 1ms shadow simulation under PRIORITY slicing
        const simulateCandidate = (overrideAllBitrateMbps = null, deferIotWindowSec = null) => {
          const clonedFactories = {};
          for (const id of PARK5G_SPEC.FACTORY_IDS) {
            const f = this.config.factories[id];
            clonedFactories[id] = {
              ...f,
              cameraBitrateMbps: overrideAllBitrateMbps !== null ? overrideAllBitrateMbps : f.cameraBitrateMbps,
            };
          }
          clonedFactories[fid].enabled = true;
          clonedFactories[fid].cameras += addCameras;
          clonedFactories[fid].agvs += addAgvs;
          clonedFactories[fid].sensors += addSensors;
          if (overrideAllBitrateMbps === null) {
            clonedFactories[fid].cameraBitrateMbps = reqBitrate;
          }

          const shadow = new Park5GEngine({
            seed: this.seed + 77,
            mode: 'PRIORITY',
            capacityMbps: this.config.capacityMbps,
            reserveRatio: this.config.reserveRatio,
            backgroundLoadMbps: this.config.backgroundLoadMbps,
            sensorWindowSec: deferIotWindowSec !== null ? deferIotWindowSec : this.config.sensorWindowSec,
            simulatedPSai: 0,
            dnnIsolationEnabled: this.config.dnnIsolationEnabled,
            factories: clonedFactories,
          });
          // Run 1,000 ms (4 complete GOP cycles) in 1ms shadow replay
          return shadow.runBatch(1000);
        };

        // Step A: Test direct ACCEPT at requested bitrate
        const directSnap = simulateCandidate(null, null);
        if (directSnap.slaChecks.allPassed) {
          const res = {
            decision: 'ACCEPT',
            reasonCode: 'SLA_ALL_7_PASS',
            suggestedBitrateMbps: reqBitrate,
            projectedUplinkMbps: directSnap.uplinkTotalMbps,
            projectedHeadroomMbps: directSnap.headroomMbps,
            projectedAgvD95Ms: directSnap.agvD95Ms,
            message: `ACCEPT: Chấp thuận ${targetDesc}. Tải dự báo ${directSnap.uplinkTotalMbps.toFixed(2)}/${directSnap.budgetMbps.toFixed(2)} Mbps, AGV d95 = ${directSnap.agvD95Ms.toFixed(2)} ms (7/7 SLA Đạt).`,
            timestampMs: this.simTimeMs,
          };
          this.lastCacDecision = res;
          this._cachedSnapshot = this._buildSnapshot();
          return res;
        }

        // Step B: Direct accept failed -> Try DEGRADE / THROTTLE candidates
        // Keep safe AI compression floor >= 8.0 Mbps/cam (guarantees f_QC <= 3.0%)
        const degradeCandidates = [
          { bitrate: 9.0, deferIot: null },
          { bitrate: 8.5, deferIot: null },
          { bitrate: 8.0, deferIot: null },
          { bitrate: 9.0, deferIot: PARK5G_SPEC.IOT_WINDOW_NORMAL_S },
          { bitrate: 8.5, deferIot: PARK5G_SPEC.IOT_WINDOW_NORMAL_S },
          { bitrate: 8.0, deferIot: PARK5G_SPEC.IOT_WINDOW_NORMAL_S },
        ];

        for (const cand of degradeCandidates) {
          if (cand.bitrate >= reqBitrate && cand.deferIot === null) continue;
          if (cand.deferIot !== null && this.config.sensorWindowSec === PARK5G_SPEC.IOT_WINDOW_NORMAL_S) continue;

          const degSnap = simulateCandidate(cand.bitrate, cand.deferIot);
          if (degSnap.slaChecks.allPassed) {
            const iotNote = cand.deferIot ? ' + giãn lịch IoT về 60s' : '';
            const res = {
              decision: 'DEGRADE',
              reasonCode: 'THROTTLE_VIDEO_BITRATE_SAFE',
              suggestedBitrateMbps: cand.bitrate,
              deferIotToSec: cand.deferIot,
              projectedUplinkMbps: degSnap.uplinkTotalMbps,
              projectedHeadroomMbps: degSnap.headroomMbps,
              projectedAgvD95Ms: degSnap.agvD95Ms,
              projectedFQC: degSnap.fQC,
              message: `DEGRADE / THROTTLE: Vượt ngân sách ở ${reqBitrate} Mbps/cam (${directSnap.uplinkTotalMbps.toFixed(2)} > ${directSnap.budgetMbps.toFixed(2)} Mbps). Đề xuất hạ nén còn ${cand.bitrate.toFixed(1)} Mbps/cam${iotNote} → Tải ${degSnap.uplinkTotalMbps.toFixed(2)} Mbps (dư +${degSnap.headroomMbps.toFixed(2)} Mbps), f_QC = ${(degSnap.fQC * 100).toFixed(2)}% ≤ 3.0% (7/7 SLA Đạt).`,
              timestampMs: this.simTimeMs,
            };
            this.lastCacDecision = res;
            this._cachedSnapshot = this._buildSnapshot();
            return res;
          }
        }

        // Step C: Even allowable degradation still violates SLA -> REJECT
        const violated = Object.entries(directSnap.slaChecks)
          .filter(([key, val]) => key !== 'allPassed' && val === false)
          .map(([key]) => key);

        const res = {
          decision: 'REJECT',
          reasonCode: !directSnap.slaChecks.uplinkBudget ? 'EXCEEDS_UPLINK_BUDGET_B' : 'SLA_VIOLATION_UNRECOVERABLE',
          suggestedBitrateMbps: null,
          violatedSlas: violated,
          projectedUplinkMbps: directSnap.uplinkTotalMbps,
          projectedHeadroomMbps: directSnap.headroomMbps,
          message: `REJECT: Từ chối ${targetDesc}. Ngay cả khi hạ nén an toàn (≥ 8.0 Mbps/cam), tổng tải dự báo vẫn vượt ngân sách B = ${directSnap.budgetMbps.toFixed(2)} Mbps hoặc vi phạm SLA [${violated.join(', ')}].`,
          timestampMs: this.simTimeMs,
        };
        this.lastCacDecision = res;
        this._cachedSnapshot = this._buildSnapshot();
        return res;
      } catch (err) {
        console.error('[Park5GEngine.evaluateAdmission] Error:', err);
        return {
          decision: 'REJECT',
          reasonCode: 'ENGINE_EVAL_ERROR',
          suggestedBitrateMbps: null,
          message: 'Lỗi nội bộ khi thẩm định CAC.',
          timestampMs: this.simTimeMs,
        };
      }
    }

    /**
     * Assemble aggregated telemetry snapshot (strictly NO production payload).
     */
    _buildSnapshot() {
      const budget = computeUplinkBudget(this.config);

      // AGV latency stats (Avg, d95, P99, Jitter)
      const rtts = this.agvRttSamples;
      let agvAvgMs = PARK5G_SPEC.BASE_RTT_D0_MS;
      let agvD95Ms = PARK5G_SPEC.BASE_RTT_D0_MS;
      let agvP99Ms = PARK5G_SPEC.BASE_RTT_D0_MS;
      let agvJitterMs = 0;

      if (rtts.length > 0) {
        const sum = rtts.reduce((acc, v) => acc + v, 0);
        agvAvgMs = sum / rtts.length;
        agvD95Ms = computeQuantile(rtts, 0.95);
        agvP99Ms = computeQuantile(rtts, 0.99);
        if (rtts.length > 1) {
          let diffSum = 0;
          for (let i = 1; i < rtts.length; i++) {
            diffSum += Math.abs(rtts[i] - rtts[i - 1]);
          }
          agvJitterMs = diffSum / (rtts.length - 1);
        }
      }

      // Twin out-of-sample calibration error MAE_95
      const predD95 = computeQuantile(this.agvPredSamples, 0.95);
      const mae95 = rtts.length > 0 ? Math.abs(predD95 - agvD95Ms) : 0;

      // 5-second sliding window packet telemetry for AGV loss & IoT on-time ratio
      const { agvWindowSent, agvWindowLost, iotWindowSent, iotWindowOnTime } = this._sumPacketWindow();
      const agvLossRate = agvWindowSent > 0 ? agvWindowLost / agvWindowSent : 0;
      // Observed Wilson 95% upper bound on actual packets observed in sliding window
      const wilsonUpper95Obs = computeWilsonUpper95(
        agvLossRate,
        Math.max(1, agvWindowSent),
        PARK5G_SPEC.WILSON_Z_95
      );
      // Wilson 95% upper bound computed on the real observed packet count (no floor; SLA #3 gates on agvWindowSent >= 3838)
      const wilsonUpper95 = computeWilsonUpper95(
        agvLossRate,
        Math.max(1, agvWindowSent), // real sample count, no floor
        PARK5G_SPEC.WILSON_Z_95
      );

      // Video useful goodput G_v (Mbps) over sliding window (pure 4-factory camera traffic only)
      const winLen = this.videoDeliveredBitsWindow.length;
      let videoGoodputMbps = budget.rVideoMbps;
      if (winLen > 0) {
        const deliveredBits = this.videoDeliveredBitsWindow.reduce((a, b) => a + b, 0);
        videoGoodputMbps = deliveredBits / (winLen * 1000); // bits / (ms * 1000) = Mbps
      }

      // AI QC missed defect rate f_QC = FN / (FN + TP) over continuous floating-point sliding window
      let aiSumTP = 0;
      let aiSumFN = 0;
      for (let i = 0; i < this.aiQcWindow.length; i++) {
        aiSumTP += this.aiQcWindow[i].tp;
        aiSumFN += this.aiQcWindow[i].fn;
      }
      const fQC = (aiSumFN + aiSumTP) > 0 ? aiSumFN / (aiSumFN + aiSumTP) : 0.012;

      // Sensor on-time delivery ratio eta_s = M_s / N_s over 5-second sliding window
      const sensorOnTimeRatio = iotWindowSent > 0 ? iotWindowOnTime / iotWindowSent : 1.0;

      // Queue occupancy telemetry (aggregated bits & %)
      let qVideoBits = 0, qAgvBits = 0, qIotBits = 0;
      for (const fid of PARK5G_SPEC.FACTORY_IDS) {
        qVideoBits += this.factoryStats[fid].queueVideoBits;
        qAgvBits += this.factoryStats[fid].queueAgvBits;
        qIotBits += this.factoryStats[fid].queueIotBits;
      }
      const capVideo = PARK5G_SPEC.BUFFERS_PER_FACTORY_BITS.video * 4;
      const capAgv = PARK5G_SPEC.BUFFERS_PER_FACTORY_BITS.agv * 4;
      const capIot = PARK5G_SPEC.BUFFERS_PER_FACTORY_BITS.iot * 4;

      // Dynamic G_min = 92% of configured camera video rate (consistent across Sc1, Sc2 & DEGRADE)
      const gMinMbps = budget.totalCameras > 0
        ? PARK5G_SPEC.SLA.videoGoodputMinRatio * budget.rVideoMbps
        : 0;

      // 7 Mandatory SLA Constraints (00_SPEC_LOCK.md Section 5.1)
      const c1UplinkBudget = budget.uplinkTotalMbps <= budget.budgetMbps + 1e-9;
      const c2AgvLatency = budget.totalAgvs === 0 || agvD95Ms < PARK5G_SPEC.SLA.d95MaxMs;
      // With zero loss, Wilson upper = z^2/(n+z^2) < 0.1% needs n >= 3838; below that only observed loss is judged.
      const c3AgvLossWilson = budget.totalAgvs === 0 || (agvLossRate < PARK5G_SPEC.SLA.lossMax && (agvWindowSent < 3838 || wilsonUpper95 < PARK5G_SPEC.SLA.lossMax));
      // Goodput ratio alone lets bitrate drop arbitrarily, so also enforce the AI bitrate floor.
      const bitrateOk = Object.values(this.config.factories).every((f) => !f.enabled || f.cameras === 0 || f.cameraBitrateMbps >= PARK5G_SPEC.MIN_SAFE_AI_BITRATE_MBPS);
      const c4VideoGoodput = budget.totalCameras === 0 || (bitrateOk && videoGoodputMbps >= gMinMbps);
      const c5AiFqc = budget.totalCameras === 0 || fQC <= PARK5G_SPEC.SLA.fQcMax;
      const c6SensorOnTime = budget.totalSensors === 0 || sensorOnTimeRatio >= PARK5G_SPEC.SLA.etaSMin;
      const c7CrossDnnIsolation = this.eAccess === PARK5G_SPEC.SLA.eAccessMax;

      const allPassed = c1UplinkBudget && c2AgvLatency && c3AgvLossWilson && c4VideoGoodput && c5AiFqc && c6SensorOnTime && c7CrossDnnIsolation;
      const pSai = this.config.simulatedPSai;
      const admissionLocked = !allPassed || pSai > 0;

      // Compact per-factory telemetry map (no payload)
      const factoriesTelemetry = {};
      for (const fid of PARK5G_SPEC.FACTORY_IDS) {
        const f = this.config.factories[fid];
        const rV = f.enabled ? f.cameras * f.cameraBitrateMbps : 0;
        const rA = f.enabled ? (8 * f.agvs * PARK5G_SPEC.AGV_PACKET_BYTES) / (1000 * PARK5G_SPEC.AGV_PERIOD_MS) : 0;
        const rI = f.enabled ? (8 * f.sensors * PARK5G_SPEC.IOT_PACKET_BYTES) / (1e6 * this.config.sensorWindowSec) : 0;
        factoriesTelemetry[fid] = {
          enabled: f.enabled,
          dnn: f.dnn,
          cameras: f.cameras,
          cameraBitrateMbps: f.cameraBitrateMbps,
          agvs: f.agvs,
          sensors: f.sensors,
          uplinkMbps: Number((rV + rA + rI).toFixed(3)),
          queueBits: {
            video: Math.round(this.factoryStats[fid].queueVideoBits),
            agv: Math.round(this.factoryStats[fid].queueAgvBits),
            iot: Math.round(this.factoryStats[fid].queueIotBits),
          },
        };
      }

      return {
        simTimeMs: this.simTimeMs,
        mode: this.config.mode,
        scope: 'IP_LAYER_POC_TELEMETRY_ONLY',
        capacityMbps: budget.capacityMbps,
        reserveRatio: budget.reserveRatio,
        budgetMbps: Number(budget.budgetMbps.toFixed(4)),
        backgroundLoadMbps: Number(budget.backgroundLoadMbps.toFixed(4)),
        rVideoMbps: Number(budget.rVideoMbps.toFixed(4)),
        rAgvMbps: Number(budget.rAgvMbps.toFixed(4)),
        rIotMbps: Number(budget.rIotMbps.toFixed(4)),
        uplinkTotalMbps: Number(budget.uplinkTotalMbps.toFixed(4)),
        headroomMbps: Number(budget.headroomMbps.toFixed(4)),
        nCamAddMax: budget.nCamAddMax,
        sensorWindowSec: this.config.sensorWindowSec,
        agvAvgMs: Number(agvAvgMs.toFixed(3)),
        agvD95Ms: Number(agvD95Ms.toFixed(3)),
        agvP99Ms: Number(agvP99Ms.toFixed(3)),
        agvJitterMs: Number(agvJitterMs.toFixed(3)),
        agvLossRate: Number(agvLossRate.toFixed(6)),
        agvWindowSent,
        wilsonUpper95: Number(wilsonUpper95.toFixed(6)),
        wilsonUpper95Obs: Number(wilsonUpper95Obs.toFixed(6)),
        videoGoodputMbps: Number(videoGoodputMbps.toFixed(3)),
        videoGMinMbps: Number(gMinMbps.toFixed(3)),
        fQC: Number(fQC.toFixed(5)),
        sensorOnTimeRatio: Number(sensorOnTimeRatio.toFixed(5)),
        eAccess: this.eAccess,
        dnnIsolationEnabled: this.config.dnnIsolationEnabled,
        blockedCrossDnnCount: this.blockedCrossDnnCount,
        mae95: Number(mae95.toFixed(3)),
        mae95Source: 'SIMULATED_PENDING_TESTBED',
        pSai: Number(pSai.toFixed(4)),
        admissionLocked,
        isCongested: !c1UplinkBudget || !c2AgvLatency,
        queues: {
          videoBits: Math.round(qVideoBits),
          videoPct: Number(Math.min(100, (qVideoBits / capVideo) * 100).toFixed(1)),
          agvBits: Math.round(qAgvBits),
          agvPct: Number(Math.min(100, (qAgvBits / capAgv) * 100).toFixed(1)),
          iotBits: Math.round(qIotBits),
          iotPct: Number(Math.min(100, (qIotBits / capIot) * 100).toFixed(1)),
          fifoBits: Math.round(this.fifoQueueBits),
          fifoPct: Number(Math.min(100, (this.fifoQueueBits / PARK5G_SPEC.TOTAL_BUFFER_BITS) * 100).toFixed(1)),
        },
        slaChecks: {
          uplinkBudget: c1UplinkBudget,
          agvLatency: c2AgvLatency,
          agvLossWilson: c3AgvLossWilson,
          videoGoodput: c4VideoGoodput,
          aiFqc: c5AiFqc,
          sensorOnTime: c6SensorOnTime,
          crossDnnIsolation: c7CrossDnnIsolation,
          allPassed,
        },
        lastCacDecision: this.lastCacDecision,
        lastSecurityEvent: this.securityLog[0] || null,
        factories: factoriesTelemetry,
      };
    }

    /**
     * Return latest immutable-style telemetry snapshot.
     */
    getSnapshot() {
      return this._cachedSnapshot;
    }
  }

  global.PARK5G_SPEC = PARK5G_SPEC;
  global.Park5GEngine = Park5GEngine;
})(window);
