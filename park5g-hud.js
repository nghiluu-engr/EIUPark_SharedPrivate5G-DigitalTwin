/* ============================================================================
 * park5g-hud.js — Web Digital Twin HUD Overlay & Interactive Controller
 * Plain browser script (no ESM import/export). Requires:
 *   - window.PARK5G_SPEC
 * Exposes:
 *   - window.Park5GHUD
 * ============================================================================ */
(function (global) {
  'use strict';

  const PARK5G_SPEC = global.PARK5G_SPEC;

  const FACTORY_DISPLAY = Object.freeze({
    factory_1: { letter: 'A', name: 'Nhà máy A', dnn: 'dnn-factory-a' },
    factory_2: { letter: 'B', name: 'Nhà máy B', dnn: 'dnn-factory-b' },
    factory_3: { letter: 'C', name: 'Nhà máy C', dnn: 'dnn-factory-c' },
    factory_4: { letter: 'D', name: 'Nhà máy D', dnn: 'dnn-factory-d' },
  });

  function formatFactoryName(fid) {
    return FACTORY_DISPLAY[fid] ? FACTORY_DISPLAY[fid].name : fid;
  }

  function formatFriendlyText(text) {
    if (!text) return '';
    return String(text)
      .replace(/dnn-factory-1/g, 'dnn-factory-a')
      .replace(/dnn-factory-2/g, 'dnn-factory-b')
      .replace(/dnn-factory-3/g, 'dnn-factory-c')
      .replace(/dnn-factory-4/g, 'dnn-factory-d')
      .replace(/factory_1/g, 'Nhà máy A')
      .replace(/factory_2/g, 'Nhà máy B')
      .replace(/factory_3/g, 'Nhà máy C')
      .replace(/factory_4/g, 'Nhà máy D');
  }

  /**
   * Web Digital Twin HUD overlay & interactive controller for Park-5G.
   * Connects directly to `Park5GEngine` and emits clean callbacks for Stage 3 3D effects.
   */
  class Park5GHUD {
    /**
     * @param {HTMLElement} containerEl Target root element (`#hud-root`)
     * @param {Park5GEngine} engine Core 1ms simulation engine instance
     * @param {object} [callbacks] Event hooks for 3D scene integration
     */
    constructor(containerEl, engine, callbacks = {}) {
      if (!containerEl) throw new Error('[Park5GHUD] containerEl (#hud-root) is required.');
      if (!engine) throw new Error('[Park5GHUD] engine instance is required.');

      this.container = containerEl;
      this.engine = engine;
      this.callbacks = {
        onSelectCameraPreset: callbacks.onSelectCameraPreset || (() => {}),
        onTriggerCrossDnn: callbacks.onTriggerCrossDnn || (() => {}),
        onTriggerIotBurst: callbacks.onTriggerIotBurst || (() => {}),
        onModeChange: callbacks.onModeChange || (() => {}),
        onCacDecision: callbacks.onCacDecision || (() => {}),
        onConfigChange: callbacks.onConfigChange || (() => {}),
        onTogglePause: callbacks.onTogglePause || (() => {}),
        onToggleLocalUpf: callbacks.onToggleLocalUpf || (() => {}),
      };

      this.activeCameraPreset = 'overview';
      this.activeScenario = 'sc1';
      this.localUpfEnabled = true;
      this.isPaused = false;
      this.leftPanelOpen = true;
      this.rightPanelOpen = true;

      // Sliding chart history for AGV d95 real-time plot (last 70 updates)
      this.chartHistory = [];
      this.maxChartPoints = 70;
      this._toastTimer = null;
      this._chartCanvas = null;
      this._chartCtx = null;
      this._resizeHandler = () => this._resizeChartCanvas();

      this.mount();
    }

    /**
     * Render HUD DOM skeleton into `#hud-root` and bind all UI controls.
     */
    mount() {
      this.container.innerHTML = `
        <!-- COMPACT FLOATING TOP BAR -->
        <header class="hud-interactive hud-glass rounded-xl px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div class="flex flex-wrap items-center gap-2 min-w-0">
            <span class="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/40 font-mono font-bold text-[10px] text-cyan-300 shrink-0">
              5G TWIN
            </span>
            <span class="text-[10px] sm:text-[11px] font-mono text-slate-300 truncate">
              IP-Layer PoC (Open5GS + UERANSIM + Linux tc) · Telemetry Only
            </span>
            <span id="hud-top-clock" class="px-2 py-0.5 rounded-md bg-slate-900/90 border border-slate-700 text-[10px] font-mono text-slate-300 shrink-0">
              Δ=1ms · t=0ms
            </span>
          </div>

          <!-- 4 Camera Presets + Utility Toggles -->
          <div class="flex flex-wrap items-center gap-1.5">
            <div class="flex flex-wrap items-center gap-1 bg-slate-950/70 p-0.5 rounded-xl border border-slate-800" role="group" aria-label="Camera Presets">
              <button data-cam-preset="overview" class="hud-cam-btn px-2 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer">
                Toàn cảnh
              </button>
              <button data-cam-preset="agv_focus" class="hud-cam-btn px-2 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer">
                Tuyến AGV
              </button>
              <button data-cam-preset="core_bottleneck" class="hud-cam-btn px-2 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer">
                Nút nghẽn UPF-MEC
              </button>
              <button data-cam-preset="factory_pair" class="hud-cam-btn px-2 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer">
                Cách ly DNN
              </button>
            </div>

            <button id="hud-btn-pause" title="Tạm dừng / Tiếp tục mô phỏng" class="px-2.5 py-1 rounded-lg bg-slate-800/90 hover:bg-slate-700 border border-slate-700 text-[11px] font-mono text-emerald-300 transition cursor-pointer">
              LIVE
            </button>
            <button id="hud-toggle-left" title="Ẩn / hiện bảng Điều khiển" class="px-2.5 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-[11px] font-mono text-cyan-200 transition cursor-pointer">
              Điều khiển
            </button>
            <button id="hud-toggle-right" title="Ẩn / hiện bảng Telemetry" class="px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/50 text-[11px] font-mono text-emerald-200 transition cursor-pointer">
              Telemetry
            </button>
          </div>
        </header>

        <!-- MIDDLE WORKSPACE: LEFT PANEL | OPEN 3D CENTER | RIGHT PANEL -->
        <div class="flex-1 min-h-0 flex items-stretch justify-between gap-3 relative">

          <!-- LEFT PANEL: SCENARIO & TRAFFIC CONTROLS -->
          <aside id="hud-left-panel" class="hud-interactive hud-glass hud-scroll rounded-2xl w-[285px] sm:w-[305px] max-w-[88vw] p-2.5 flex flex-col gap-2 shrink-0">
            <!-- Mode Selector -->
            <section class="space-y-1">
              <div class="flex items-center justify-between">
                <span class="text-[10px] font-mono font-semibold uppercase tracking-wider text-slate-400">Chế độ Hàng đợi &amp; Điều phối</span>
                <span class="text-[10px] font-mono text-slate-500">w=(0.90,0.06,0.04)</span>
              </div>
              <div class="grid grid-cols-3 gap-1.5">
                <button data-hud-mode="FIFO" class="hud-mode-btn py-1.5 px-1.5 rounded-xl text-[11px] font-mono font-semibold border transition cursor-pointer text-center">
                  FIFO
                </button>
                <button data-hud-mode="PRIORITY" class="hud-mode-btn py-1.5 px-1.5 rounded-xl text-[11px] font-mono font-semibold border transition cursor-pointer text-center">
                  Phân lớp
                </button>
                <button data-hud-mode="CAC" class="hud-mode-btn py-1.5 px-1.5 rounded-xl text-[11px] font-mono font-semibold border transition cursor-pointer text-center">
                  Phân lớp+CAC
                </button>
              </div>
            </section>

            <!-- Quick Presets & Capacity Slider -->
            <section class="space-y-1.5 pt-1.5 border-t border-slate-800/80">
              <div class="flex items-center justify-between">
                <span class="text-[10px] font-mono font-semibold uppercase tracking-wider text-slate-400">Kịch bản chuẩn &amp; Băng thông C</span>
                <span id="hud-val-cap" class="text-xs font-mono font-bold text-cyan-300">80 Mbps</span>
              </div>
              <div class="grid grid-cols-2 gap-1.5">
                <button data-hud-scenario="sc1" class="hud-scen-btn py-1 px-2 rounded-xl border text-left transition cursor-pointer">
                  <div class="text-[11px] font-semibold text-white">Kịch bản 1: 80 Mbps</div>
                  <div class="text-[9px] font-mono text-slate-400">6 cam · 10 AGV · 3k IoT</div>
                </button>
                <button data-hud-scenario="sc2" class="hud-scen-btn py-1 px-2 rounded-xl border text-left transition cursor-pointer">
                  <div class="text-[11px] font-semibold text-white">Kịch bản 2: 100 Mbps</div>
                  <div class="text-[9px] font-mono text-slate-400">R₀=60M · +3 cam @ 8M</div>
                </button>
              </div>
              <div class="space-y-0.5">
                <input id="hud-slider-cap" type="range" min="40" max="150" step="5" value="80" class="w-full accent-cyan-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg" />
                <div class="flex justify-between text-[9px] font-mono text-slate-500">
                  <span>40 Mbps</span>
                  <span id="hud-budget-hint" class="text-cyan-400/90">B = 0.85C = 68.0 Mbps</span>
                  <span>150 Mbps</span>
                </div>
              </div>
            </section>

            <!-- 4 SME Factories -->
            <section class="space-y-1 pt-1.5 border-t border-slate-800/80">
              <div class="flex items-center justify-between">
                <span class="text-[10px] font-mono font-semibold uppercase tracking-wider text-slate-400">4 Nhà máy SME (S-NSSAI × DNN)</span>
                <span id="hud-total-cams" class="text-[10px] font-mono text-cyan-300">6 Cam</span>
              </div>
              <div id="hud-factories-box" class="space-y-1"></div>
            </section>

            <!-- 3 Instant Demo Triggers -->
            <section class="space-y-1 pt-1.5 border-t border-slate-800/80 mt-auto">
              <span class="text-[10px] font-mono font-semibold uppercase tracking-wider text-slate-400 block">Sự kiện tức thời (Demo Triggers)</span>
              <button id="hud-trig-burst" class="w-full py-1.5 px-2.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 text-[11px] font-medium flex items-center justify-between transition cursor-pointer">
                <span>1. Burst 3.000 IoT (1s đổi ca)</span>
                <span id="hud-trig-burst-tag" class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-900 text-slate-400">W=60s</span>
              </button>
              <div class="grid grid-cols-1 gap-1">
                <div class="grid grid-cols-2 gap-1">
                  <button id="hud-trig-dnn-iso" title="Bật/Tắt cô lập DNN giữa các nhà máy tại UPF/VLAN" class="w-full py-1.5 px-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-slate-200 text-[10px] font-medium flex items-center justify-between gap-1 transition cursor-pointer">
                    <span class="truncate">Cô lập DNN</span>
                    <span id="hud-trig-dnn-iso-tag" class="font-mono text-[9px] px-1 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold shrink-0">BẬT</span>
                  </button>
                  <button id="hud-trig-local-upf" title="Bật/Tắt Local UPF (Breakout về Local MEC vs rò rỉ ra MNO Data Center)" class="w-full py-1.5 px-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-slate-200 text-[10px] font-medium flex items-center justify-between gap-1 transition cursor-pointer">
                    <span class="truncate">Local UPF</span>
                    <span id="hud-trig-local-upf-tag" class="font-mono text-[9px] px-1 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold shrink-0">MEC</span>
                  </button>
                </div>
                <button id="hud-trig-dnn" class="w-full py-1.5 px-2.5 rounded-xl bg-purple-500/10 hover:bg-purple-500/20 border border-purple-500/40 text-purple-200 text-[11px] font-medium flex items-center justify-between transition cursor-pointer">
                  <span>2. Test truy cập chéo DNN (A→B)</span>
                  <span id="hud-trig-dnn-badge" class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-purple-950 text-purple-300">E=0</span>
                </button>
              </div>
              <button id="hud-trig-psai" class="w-full py-1.5 px-2.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/40 text-rose-200 text-[11px] font-medium flex items-center justify-between transition cursor-pointer">
                <span>3. Giả lập lỗi dự báo (p_sai &gt; 0)</span>
                <span id="hud-trig-psai-tag" class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-900 text-emerald-400">p_sai=0</span>
              </button>
            </section>
          </aside>

          <!-- CENTER TOAST NOTIFICATION (Floating unobtrusively near bottom center) -->
          <div class="flex-1 pointer-events-none flex flex-col justify-end items-center px-2 pb-1">
            <div id="hud-toast" class="hidden hud-interactive max-w-md w-full rounded-xl px-3.5 py-2 text-xs font-mono border shadow-2xl backdrop-blur-md transition-all"></div>
          </div>

          <!-- RIGHT PANEL: REAL-TIME TELEMETRY & 7 SLA CHECKS -->
          <aside id="hud-right-panel" class="hud-interactive hud-glass hud-scroll rounded-2xl w-[305px] sm:w-[335px] max-w-[90vw] p-2.5 flex flex-col gap-2 shrink-0">

            <!-- Real-time AGV d95 Latency Chart -->
            <section class="space-y-1">
              <div class="flex items-center justify-between">
                <span class="text-[10px] font-mono font-semibold uppercase tracking-wider text-slate-400">Độ trễ AGV d95 (Thời gian thực)</span>
                <span id="hud-chart-d95-badge" class="text-xs font-mono font-bold text-emerald-400">0.00 ms</span>
              </div>
              <div class="rounded-xl bg-slate-950/90 border border-slate-800 p-1 h-[92px] relative">
                <canvas id="hud-d95-chart" class="w-full h-full block"></canvas>
              </div>
            </section>

            <!-- Uplink Progress Bar R / C with 85% Budget Marker -->
            <section class="rounded-xl bg-slate-950/80 border border-slate-800 p-2 space-y-1">
              <div class="flex items-center justify-between text-[11px] font-mono">
                <span class="text-slate-300">Uplink R/C: <strong id="hud-kpi-rc" class="text-white">60.8/80</strong>M</span>
                <span class="text-slate-400">Dư H: <strong id="hud-kpi-h" class="text-emerald-400">+7.16</strong>M</span>
              </div>
              <div class="relative h-2.5 rounded-full bg-slate-800 overflow-hidden">
                <div id="hud-bar-uplink" class="h-full bg-cyan-500 transition-all duration-150" style="width: 76%;"></div>
                <!-- 85% Budget Threshold B = 0.85C -->
                <div class="absolute top-0 bottom-0 w-0.5 bg-amber-400 z-10" style="left: 85%;" title="Ngân sách B = 0.85C"></div>
              </div>
              <div class="flex flex-wrap justify-between gap-x-2 gap-y-0.5 text-[9px] font-mono text-slate-400">
                <span>eMBB: <b id="hud-rv" class="text-cyan-300">60.0</b>M</span>
                <span>URLLC: <b id="hud-ra" class="text-amber-300">0.80</b>M</span>
                <span>mMTC: <b id="hud-rs" class="text-emerald-300">0.04</b>M</span>
                <span>B=<b id="hud-b" class="text-amber-300">68</b>M</span>
              </div>
            </section>

            <!-- Compact KPI Tiles -->
            <section class="grid grid-cols-2 gap-1 text-[10px] font-mono">
              <div class="rounded-xl bg-slate-950/80 border border-slate-800 px-2 py-1">
                <div class="text-slate-400">AGV d95 / P99 / Jitter</div>
                <div id="hud-kpi-agv" class="text-xs font-bold text-emerald-400">9.8 / 9.9 / 0.2ms</div>
              </div>
              <div class="rounded-xl bg-slate-950/80 border border-slate-800 px-2 py-1">
                <div class="text-slate-400">Mất gói / Wilson p_U</div>
                <div id="hud-kpi-loss" class="text-xs font-bold text-emerald-400">0.00% / 0.032%</div>
                <div id="hud-kpi-loss-obs" class="text-[9px] text-slate-400">N_obs=0 · p_U(obs)=--</div>
              </div>
              <div class="rounded-xl bg-slate-950/80 border border-slate-800 px-2 py-1">
                <div class="text-slate-400">Video G_v / AI f_QC</div>
                <div id="hud-kpi-video" class="text-xs font-bold text-cyan-300">60.0M / 1.20%</div>
              </div>
              <div class="rounded-xl bg-slate-950/80 border border-slate-800 px-2 py-1">
                <div class="text-slate-400">IoT η_s / DNN E_acc</div>
                <div id="hud-kpi-iot" class="text-xs font-bold text-emerald-400">100.0% / E=0</div>
              </div>
            </section>

            <!-- Twin Calibration Transparency Line (MAE_95 & p_sai) -->
            <div id="hud-mae95-note" class="rounded-lg bg-slate-950/70 border border-slate-800/90 px-2 py-1 text-[9px] font-mono text-slate-400 leading-tight">
              Twin MAE_95: 0.00 ms (Giả lập — chờ đối chứng Open5GS Vòng 2) · p_sai: 0.0%
            </div>

            <!-- Admission Control (CAC) Status Card -->
            <section id="hud-cac-card" class="rounded-xl border p-2 space-y-0.5 transition-colors">
              <div class="flex items-center justify-between gap-2">
                <span class="text-[10px] font-mono font-semibold uppercase tracking-wider text-slate-300">Admission Control (CAC)</span>
                <span id="hud-cac-badge" class="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold">ACCEPT</span>
              </div>
              <div id="hud-cac-code" class="text-[9.5px] font-mono opacity-80">REASON: BASELINE_READY</div>
              <div id="hud-cac-msg" class="text-[10.5px] leading-snug text-slate-200"></div>
            </section>

            <!-- 7 Mandatory SLA Indicator Lights -->
            <section class="space-y-1 pt-1 border-t border-slate-800/80">
              <div class="flex items-center justify-between">
                <span class="text-[10px] font-mono font-semibold uppercase tracking-wider text-slate-400">7 Ràng buộc SLA</span>
                <span id="hud-sla-summary" class="text-[10px] font-mono font-bold text-emerald-400">7/7 ĐẠT</span>
              </div>
              <div id="hud-sla-list" class="grid grid-cols-1 gap-1"></div>
            </section>
          </aside>
        </div>
      `;

      this._chartCanvas = this.container.querySelector('#hud-d95-chart');
      this._chartCtx = this._chartCanvas ? this._chartCanvas.getContext('2d') : null;
      window.addEventListener('resize', this._resizeHandler);
      this._resizeChartCanvas();

      // Responsive default: collapse side panels only on narrow mobile screens
      if (window.innerWidth < 1024) {
        this.leftPanelOpen = false;
        this.rightPanelOpen = false;
        this._applyPanelVisibility();
      }

      this._bindEvents();
      this._syncStaticControls();
      this.update(this.engine.getSnapshot());
    }

    /**
     * Cleanly remove listeners if HUD is unmounted.
     */
    destroy() {
      window.removeEventListener('resize', this._resizeHandler);
      if (this._toastTimer) clearTimeout(this._toastTimer);
      this.container.innerHTML = '';
    }

    /**
     * Programmatically highlight a camera preset button (e.g. from external hotkey).
     * @param {string} presetName
     */
    setActiveCameraPreset(presetName) {
      this.activeCameraPreset = presetName;
      this.container.querySelectorAll('.hud-cam-btn').forEach((btn) => {
        const isActive = btn.getAttribute('data-cam-preset') === presetName;
        btn.className = `hud-cam-btn px-2 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
          isActive
            ? 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/50 shadow-sm'
            : 'text-slate-300 hover:bg-slate-800/90 border border-transparent'
        }`;
      });
    }

    /**
     * Show an unobtrusive floating message banner (never uses alert/confirm).
     */
    notifyToast(message, tone = 'info') {
      const el = this.container.querySelector('#hud-toast');
      if (!el) return;
      const styles = {
        info: 'bg-slate-900/95 border-cyan-500/45 text-cyan-200',
        success: 'bg-emerald-950/90 border-emerald-500/50 text-emerald-200',
        warn: 'bg-amber-950/90 border-amber-500/50 text-amber-200',
        danger: 'bg-rose-950/90 border-rose-500/55 text-rose-200',
      };
      el.className = `hud-interactive max-w-md w-full rounded-xl px-3.5 py-2 text-xs font-mono border shadow-2xl backdrop-blur-md flex items-center justify-between gap-2 ${styles[tone] || styles.info}`;
      el.innerHTML = `<span class="leading-snug">${message}</span><button id="hud-toast-close" class="text-[10px] opacity-75 hover:opacity-100 shrink-0 cursor-pointer">✕</button>`;
      const closeBtn = el.querySelector('#hud-toast-close');
      if (closeBtn) closeBtn.onclick = () => el.classList.add('hidden');
      if (this._toastTimer) clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => el.classList.add('hidden'), 4500);
    }

    _applyPanelVisibility() {
      const left = this.container.querySelector('#hud-left-panel');
      const right = this.container.querySelector('#hud-right-panel');
      if (left) left.classList.toggle('hidden', !this.leftPanelOpen);
      if (right) right.classList.toggle('hidden', !this.rightPanelOpen);
      const toggleL = this.container.querySelector('#hud-toggle-left');
      const toggleR = this.container.querySelector('#hud-toggle-right');
      if (toggleL) {
        toggleL.className = this.leftPanelOpen
          ? 'px-2.5 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-[11px] font-mono text-cyan-200 transition cursor-pointer'
          : 'px-2.5 py-1 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-slate-700 text-[11px] font-mono text-slate-400 transition cursor-pointer';
      }
      if (toggleR) {
        toggleR.className = this.rightPanelOpen
          ? 'px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/50 text-[11px] font-mono text-emerald-200 transition cursor-pointer'
          : 'px-2.5 py-1 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-slate-700 text-[11px] font-mono text-slate-400 transition cursor-pointer';
      }
      if (this.rightPanelOpen) {
        requestAnimationFrame(() => this._resizeChartCanvas());
      }
    }

    _bindEvents() {
      // 4 Camera Preset buttons
      this.container.querySelectorAll('.hud-cam-btn').forEach((btn) => {
        btn.onclick = () => {
          const preset = btn.getAttribute('data-cam-preset');
          this.setActiveCameraPreset(preset);
          this.callbacks.onSelectCameraPreset(preset);
        };
      });

      // Play / Pause button
      const pauseBtn = this.container.querySelector('#hud-btn-pause');
      if (pauseBtn) {
        pauseBtn.onclick = () => {
          this.isPaused = !this.isPaused;
          pauseBtn.textContent = this.isPaused ? 'PAUSED' : 'LIVE';
          pauseBtn.className = this.isPaused
            ? 'px-2.5 py-1 rounded-lg bg-amber-500/20 border border-amber-400/50 text-[11px] font-mono text-amber-200 transition cursor-pointer'
            : 'px-2.5 py-1 rounded-lg bg-slate-800/90 hover:bg-slate-700 border border-slate-700 text-[11px] font-mono text-emerald-300 transition cursor-pointer';
          this.callbacks.onTogglePause(this.isPaused);
        };
      }

      // Mobile panel toggles
      const toggleL = this.container.querySelector('#hud-toggle-left');
      const toggleR = this.container.querySelector('#hud-toggle-right');
      if (toggleL) {
        toggleL.onclick = () => {
          this.leftPanelOpen = !this.leftPanelOpen;
          if (window.innerWidth < 768 && this.leftPanelOpen) this.rightPanelOpen = false;
          this._applyPanelVisibility();
        };
      }
      if (toggleR) {
        toggleR.onclick = () => {
          this.rightPanelOpen = !this.rightPanelOpen;
          if (window.innerWidth < 768 && this.rightPanelOpen) this.leftPanelOpen = false;
          this._applyPanelVisibility();
        };
      }

      // 3 Queue / Scheduling Mode buttons
      this.container.querySelectorAll('.hud-mode-btn').forEach((btn) => {
        btn.onclick = () => {
          const mode = btn.getAttribute('data-hud-mode');
          this.engine.setConfig({ mode });
          // Warm up 250 ms immediately so KPIs & chart reflect the new mode even while PAUSED
          const snap = this.engine.runBatch(250);
          this._syncStaticControls();
          this.update(snap);
          this.callbacks.onModeChange(mode, snap);
          this.callbacks.onConfigChange(snap);
          this.notifyToast(`Đã chuyển chế độ hàng đợi sang ${mode}.`, mode === 'FIFO' ? 'warn' : 'info');
        };
      });

      // 2 Standard Scenario preset buttons
      this.container.querySelectorAll('.hud-scen-btn').forEach((btn) => {
        btn.onclick = () => {
          const key = btn.getAttribute('data-hud-scenario');
          this._applyStandardScenario(key);
        };
      });

      // Capacity C Slider
      const capSlider = this.container.querySelector('#hud-slider-cap');
      if (capSlider) {
        capSlider.oninput = (e) => {
          const val = parseFloat(e.target.value);
          if (!Number.isFinite(val)) return;
          const snap = this.engine.setConfig({ capacityMbps: val });
          this._syncStaticControls();
          this.update(snap);
          this.callbacks.onConfigChange(snap);
        };
      }

      // Demo Trigger 1: Burst 3,000 IoT (1s shift change)
      const burstBtn = this.container.querySelector('#hud-trig-burst');
      if (burstBtn) {
        burstBtn.onclick = () => {
          const nextW = this.engine.config.sensorWindowSec === 1 ? 60 : 1;
          const snap = this.engine.setConfig({ sensorWindowSec: nextW });
          this._syncStaticControls();
          this.update(snap);
          this.callbacks.onTriggerIotBurst(nextW === 1, nextW);
          this.callbacks.onConfigChange(snap);
          this.notifyToast(
            nextW === 1
              ? 'BURST IoT: 3.000 cảm biến gửi dồn trong W = 1s (tải mMTC tăng 60× lên 2.40 Mbps)!'
              : 'Đã kết thúc đợt dồn IoT, trở về chu kỳ đều W = 60s.',
            nextW === 1 ? 'warn' : 'info'
          );
        };
      }

      // Demo Trigger 2a: Toggle Cross-DNN Isolation (ON vs OFF for SLA #7 breach verification)
      const dnnIsoBtn = this.container.querySelector('#hud-trig-dnn-iso');
      if (dnnIsoBtn) {
        dnnIsoBtn.onclick = () => {
          const nextIso = !this.engine.config.dnnIsolationEnabled;
          const snap = this.engine.setConfig({ dnnIsolationEnabled: nextIso });
          this._syncStaticControls();
          this.update(snap);
          this.callbacks.onConfigChange(snap);
          this.notifyToast(
            nextIso
              ? 'Đã BẬT cô lập DNN tại UPF/VLAN (reset E_access = 0).'
              : 'CẢNH BÁO: Đã TẮT cô lập DNN (Test lỗi) — bấm Test truy cập chéo để kiểm chứng vi phạm SLA #7!',
            nextIso ? 'success' : 'danger'
          );
        };
      }

      // Demo Trigger 2a-bis: Toggle Local UPF (Local MEC breakout vs Public MNO leak)
      const localUpfBtn = this.container.querySelector('#hud-trig-local-upf');
      if (localUpfBtn) {
        localUpfBtn.onclick = () => {
          this.localUpfEnabled = !this.localUpfEnabled;
          this._syncStaticControls();
          this.callbacks.onToggleLocalUpf(this.localUpfEnabled);
          this.notifyToast(
            this.localUpfEnabled
              ? 'Đã khôi phục Local UPF — Data A..D đi đúng luồng vào Server riêng tại Local MEC (khóa VLAN).'
              : 'CẢNH BÁO PUBLIC LEAK: Tắt luồng Local UPF — Data A..D đi thẳng ra Data Center nhà mạng (MNO) thay vì vào Local MEC!',
            this.localUpfEnabled ? 'success' : 'danger'
          );
        };
      }

      // Demo Trigger 2b: Cross-DNN Attack F1 -> F2
      const dnnBtn = this.container.querySelector('#hud-trig-dnn');
      if (dnnBtn) {
        dnnBtn.onclick = () => {
          const ev = this.engine.triggerCrossDnnAttack('factory_1', 'factory_2');
          this.update(this.engine.getSnapshot());
          this.callbacks.onTriggerCrossDnn('factory_1', 'factory_2', ev);
          this.notifyToast(formatFriendlyText(ev.message), ev.blocked ? 'warn' : 'danger');
        };
      }

      // Demo Trigger 3: Simulate p_sai > 0 (Admission Safety Lock)
      const psaiBtn = this.container.querySelector('#hud-trig-psai');
      if (psaiBtn) {
        psaiBtn.onclick = () => {
          const nextPSai = this.engine.config.simulatedPSai > 0 ? 0 : 0.05;
          const snap = this.engine.setConfig({ simulatedPSai: nextPSai });
          if (nextPSai > 0) {
            // Trigger evaluation message so CAC card immediately explains the lock
            const res = this.engine.evaluateAdmission({ factoryId: 'factory_1', addCameras: 1 });
            this.callbacks.onCacDecision(res);
          } else {
            this.engine.lastCacDecision = {
              decision: 'ACCEPT',
              reasonCode: 'TWIN_RECALIBRATED',
              suggestedBitrateMbps: null,
              message: 'Đã hiệu chỉnh lại Bản sao số (p_sai = 0). Mở khóa quy trình tiếp nhận CAC.',
              timestampMs: this.engine.simTimeMs,
            };
          }
          this._syncStaticControls();
          this.update(this.engine.getSnapshot());
          this.callbacks.onConfigChange(this.engine.getSnapshot());
          this.notifyToast(
            nextPSai > 0
              ? 'KHÓA AN TOÀN: p_sai = 5.0% > 0 — Dừng tiếp nhận thiết bị mới để hiệu chỉnh Bản sao số!'
              : 'Đã hiệu chỉnh Bản sao số về p_sai = 0 — Mở khóa CAC.',
            nextPSai > 0 ? 'danger' : 'success'
          );
        };
      }
    }

    /**
     * Apply Standard Scenario 1 (C=80 Mbps) or Scenario 2 (C=100 Mbps).
     */
    _applyStandardScenario(key) {
      this.activeScenario = key;
      if (key === 'sc1') {
        this.engine.setConfig({
          capacityMbps: 80,
          backgroundLoadMbps: 0,
          newCameraBitrateMbps: 10,
          sensorWindowSec: 60,
          simulatedPSai: 0,
          resetQueues: true,
          factories: {
            factory_1: { enabled: true, cameras: 2, cameraBitrateMbps: 10, agvs: 3, sensors: 750 },
            factory_2: { enabled: true, cameras: 2, cameraBitrateMbps: 10, agvs: 3, sensors: 750 },
            factory_3: { enabled: true, cameras: 1, cameraBitrateMbps: 10, agvs: 2, sensors: 750 },
            factory_4: { enabled: true, cameras: 1, cameraBitrateMbps: 10, agvs: 2, sensors: 750 },
          },
        });
        this.engine.runBatch(350);
        this.notifyToast('Kịch bản 1 (C=80, B=68 Mbps): 6 cam @ 10M, 10 AGV, 3.000 IoT → 60.84 Mbps.', 'success');
      } else if (key === 'sc2') {
        this.engine.setConfig({
          capacityMbps: 100,
          // 59.16 + 0.80 (10 AGVs) + 0.04 (3,000 IoT) = 60.00 Mbps exact baseline R0
          // + 3 cameras @ 8 Mbps = 84.00 Mbps exact (headroom H = +1.00 Mbps under B = 85.00 Mbps)
          backgroundLoadMbps: 59.16,
          newCameraBitrateMbps: 8,
          sensorWindowSec: 60,
          simulatedPSai: 0,
          resetQueues: true,
          factories: {
            factory_1: { enabled: true, cameras: 1, cameraBitrateMbps: 8, agvs: 3, sensors: 750 },
            factory_2: { enabled: true, cameras: 1, cameraBitrateMbps: 8, agvs: 3, sensors: 750 },
            factory_3: { enabled: true, cameras: 1, cameraBitrateMbps: 8, agvs: 2, sensors: 750 },
            factory_4: { enabled: true, cameras: 0, cameraBitrateMbps: 8, agvs: 2, sensors: 750 },
          },
        });
        this.engine.runBatch(350);
        this.notifyToast('Kịch bản 2 (C=100, B=85 Mbps): Nền 60.00M (R₀=59.16 + AGV/IoT 0.84) + 3 cam @ 8M = 84.00M (dư +1.00M).', 'info');
      }
      this.chartHistory = [];
      this._syncStaticControls();
      const snap = this.engine.getSnapshot();
      this.update(snap);
      this.callbacks.onConfigChange(snap);
    }

    /**
     * Sync button active states, slider values, and 4 factory rows from `engine.config`.
     */
    _syncStaticControls() {
      const cfg = this.engine.config;
      this.setActiveCameraPreset(this.activeCameraPreset);

      // Mode buttons
      this.container.querySelectorAll('.hud-mode-btn').forEach((btn) => {
        const m = btn.getAttribute('data-hud-mode');
        const active = m === cfg.mode;
        const activeStyle = m === 'FIFO'
          ? 'bg-rose-500/25 text-rose-200 border-rose-400/60 shadow-sm'
          : m === 'CAC'
            ? 'bg-amber-500/25 text-amber-200 border-amber-400/60 shadow-sm'
            : 'bg-cyan-500/25 text-cyan-200 border-cyan-400/60 shadow-sm';
        btn.className = `hud-mode-btn py-1.5 px-1.5 rounded-xl text-[11px] font-mono font-semibold border transition cursor-pointer text-center ${
          active ? activeStyle : 'bg-slate-900/70 text-slate-400 border-slate-800 hover:text-slate-200 hover:bg-slate-800'
        }`;
      });

      // Scenario buttons
      this.container.querySelectorAll('.hud-scen-btn').forEach((btn) => {
        const active = btn.getAttribute('data-hud-scenario') === this.activeScenario;
        btn.className = `hud-scen-btn py-1 px-2 rounded-xl border text-left transition cursor-pointer ${
          active
            ? 'bg-cyan-500/15 border-cyan-400/50'
            : 'bg-slate-900/70 border-slate-800 hover:bg-slate-800/80'
        }`;
      });

      // Capacity slider & hints
      const capSlider = this.container.querySelector('#hud-slider-cap');
      const capVal = this.container.querySelector('#hud-val-cap');
      const budgetHint = this.container.querySelector('#hud-budget-hint');
      if (capSlider) capSlider.value = cfg.capacityMbps;
      if (capVal) capVal.textContent = `${cfg.capacityMbps} Mbps`;
      if (budgetHint) budgetHint.textContent = `B = 0.85C = ${(cfg.capacityMbps * (1 - cfg.reserveRatio)).toFixed(1)} Mbps`;

      // Burst & p_sai trigger tags
      const burstTag = this.container.querySelector('#hud-trig-burst-tag');
      if (burstTag) {
        burstTag.textContent = cfg.sensorWindowSec === 1 ? 'BURST 1s' : 'W=60s';
        burstTag.className = cfg.sensorWindowSec === 1
          ? 'font-mono text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/30 text-emerald-200 font-bold'
          : 'font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-900 text-slate-400';
      }
      const psaiTag = this.container.querySelector('#hud-trig-psai-tag');
      if (psaiTag) {
        psaiTag.textContent = cfg.simulatedPSai > 0 ? 'LOCKED' : 'p_sai=0';
        psaiTag.className = cfg.simulatedPSai > 0
          ? 'font-mono text-[10px] px-1.5 py-0.5 rounded bg-rose-500/30 text-rose-200 font-bold'
          : 'font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-900 text-emerald-400';
      }
      const dnnIsoTag = this.container.querySelector('#hud-trig-dnn-iso-tag');
      if (dnnIsoTag) {
        dnnIsoTag.textContent = cfg.dnnIsolationEnabled ? 'BẬT' : 'TẮT';
        dnnIsoTag.className = cfg.dnnIsolationEnabled
          ? 'font-mono text-[9px] px-1 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold shrink-0'
          : 'font-mono text-[9px] px-1 py-0.5 rounded bg-rose-500/30 text-rose-200 font-bold shrink-0';
      }
      const localUpfTag = this.container.querySelector('#hud-trig-local-upf-tag');
      if (localUpfTag) {
        localUpfTag.textContent = this.localUpfEnabled ? 'MEC' : 'MNO LEAK';
        localUpfTag.className = this.localUpfEnabled
          ? 'font-mono text-[9px] px-1 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold shrink-0'
          : 'font-mono text-[9px] px-1 py-0.5 rounded bg-rose-500/35 text-rose-200 font-bold shrink-0';
      }

      this._renderFactoriesList();
    }

    /**
     * Render 4 SME factory control rows (ON/OFF, Camera/AGV/IoT +/- with CAC check).
     */
    _renderFactoriesList() {
      const box = this.container.querySelector('#hud-factories-box');
      if (!box) return;
      const snap = this.engine.getSnapshot();

      let totalCams = 0;
      let totalAgvs = 0;
      let totalSensors = 0;
      box.innerHTML = PARK5G_SPEC.FACTORY_IDS.map((fid, i) => {
        const f = snap.factories[fid];
        if (f.enabled) {
          totalCams += f.cameras;
          totalAgvs += f.agvs;
          totalSensors += f.sensors;
        }
        return `
          <div class="rounded-xl px-2 py-1 border transition ${
            f.enabled ? 'bg-slate-950/75 border-slate-700/80' : 'bg-slate-950/30 border-slate-800/60 opacity-55'
          }">
            <div class="flex items-center justify-between gap-1.5">
              <div class="flex items-center gap-1 min-w-0">
                <span class="w-2 h-2 rounded-full shrink-0 ${f.enabled ? 'bg-cyan-400' : 'bg-slate-600'}"></span>
                <span class="text-[11px] font-semibold text-white shrink-0">${FACTORY_DISPLAY[fid]?.name || ('Nhà máy ' + (i + 1))}</span>
                <span class="text-[8.5px] font-mono text-slate-500 truncate">${FACTORY_DISPLAY[fid]?.dnn || f.dnn}</span>
                <span class="text-[8.5px] font-mono text-cyan-400/80 shrink-0">@${f.cameraBitrateMbps}M</span>
              </div>
              <button data-hud-f-toggle="${fid}" class="px-1.5 py-0.5 rounded-md text-[9.5px] font-mono font-bold border transition cursor-pointer shrink-0 ${
                f.enabled
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/30'
                  : 'bg-slate-800 text-slate-400 border-slate-700 hover:text-white'
              }">
                ${f.enabled ? 'ON' : 'OFF'}
              </button>
            </div>
            <div class="grid grid-cols-3 gap-1 mt-1 text-[9.5px] font-mono">
              <div class="flex items-center justify-between gap-0.5 rounded bg-slate-900/70 px-1 py-0.5 border border-slate-800/80">
                <span class="text-cyan-400 text-[8.5px] shrink-0">Cam</span>
                <div class="flex items-center gap-0.5 shrink-0">
                  <button data-fid="${fid}" data-hud-dev="cameras" data-delta="-1" title="Giảm 1 Camera AI" class="w-4 h-4 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center justify-center cursor-pointer leading-none">-</button>
                  <span class="min-w-[12px] text-center font-bold text-cyan-300 tabular-nums">${f.cameras}</span>
                  <button data-fid="${fid}" data-hud-dev="cameras" data-delta="1" title="Thêm 1 Camera AI" class="w-4 h-4 rounded bg-cyan-500/20 hover:bg-cyan-500/35 text-cyan-200 border border-cyan-500/40 flex items-center justify-center cursor-pointer leading-none">+</button>
                </div>
              </div>
              <div class="flex items-center justify-between gap-0.5 rounded bg-slate-900/70 px-1 py-0.5 border border-slate-800/80">
                <span class="text-amber-400 text-[8.5px] shrink-0">AGV</span>
                <div class="flex items-center gap-0.5 shrink-0">
                  <button data-fid="${fid}" data-hud-dev="agvs" data-delta="-1" title="Giảm 1 Xe AGV" class="w-4 h-4 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center justify-center cursor-pointer leading-none">-</button>
                  <span class="min-w-[12px] text-center font-bold text-amber-300 tabular-nums">${f.agvs}</span>
                  <button data-fid="${fid}" data-hud-dev="agvs" data-delta="1" title="Thêm 1 Xe AGV" class="w-4 h-4 rounded bg-amber-500/20 hover:bg-amber-500/35 text-amber-200 border border-amber-500/40 flex items-center justify-center cursor-pointer leading-none">+</button>
                </div>
              </div>
              <div class="flex items-center justify-between gap-0.5 rounded bg-slate-900/70 px-1 py-0.5 border border-slate-800/80">
                <span class="text-emerald-400 text-[8.5px] shrink-0">IoT</span>
                <div class="flex items-center gap-0.5 shrink-0">
                  <button data-fid="${fid}" data-hud-dev="sensors" data-delta="-250" title="Giảm 250 cảm biến IoT" class="w-4 h-4 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center justify-center cursor-pointer leading-none">-</button>
                  <span class="min-w-[20px] text-center font-bold text-emerald-300 text-[8.5px] tabular-nums">${f.sensors}</span>
                  <button data-fid="${fid}" data-hud-dev="sensors" data-delta="250" title="Thêm 250 cảm biến IoT" class="w-4 h-4 rounded bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-200 border border-emerald-500/40 flex items-center justify-center cursor-pointer leading-none">+</button>
                </div>
              </div>
            </div>
          </div>
        `;
      }).join('');

      const totalCamsEl = this.container.querySelector('#hud-total-cams');
      if (totalCamsEl) totalCamsEl.textContent = `${totalCams}C · ${totalAgvs}A · ${totalSensors} IoT`;

      // Bind toggle ON/OFF (re-enabling OFF -> ON MUST pass through Admission Control in CAC mode)
      box.querySelectorAll('[data-hud-f-toggle]').forEach((btn) => {
        btn.onclick = () => {
          const fid = btn.getAttribute('data-hud-f-toggle');
          const cur = this.engine.config.factories[fid].enabled;

          if (!cur && this.engine.config.mode === 'CAC') {
            const res = this.engine.evaluateAdmission({ factoryId: fid, enableFactory: true });
            this.callbacks.onCacDecision(res);
            if (res.decision === 'ACCEPT') {
              this.engine.setConfig({ factories: { [fid]: { enabled: true } } });
              this.notifyToast(`CAC ACCEPT: Đã bật lại ${formatFactoryName(fid)} (đạt 7/7 SLA).`, 'success');
            } else if (res.decision === 'DEGRADE') {
              const updated = {};
              for (const id of PARK5G_SPEC.FACTORY_IDS) {
                updated[id] = { cameraBitrateMbps: res.suggestedBitrateMbps };
              }
              updated[fid].enabled = true;
              this.engine.setConfig({
                factories: updated,
                sensorWindowSec: res.deferIotToSec || this.engine.config.sensorWindowSec,
              });
              this.notifyToast(`CAC DEGRADE: Đã bật ${formatFactoryName(fid)} kèm hạ nén ${res.suggestedBitrateMbps} Mbps/cam để giữ 7/7 SLA.`, 'warn');
            } else {
              this.notifyToast(`CAC REJECT (${res.reasonCode}): Từ chối bật ${formatFactoryName(fid)} — ${formatFriendlyText(res.message)}`, 'danger');
            }
          } else {
            this.engine.setConfig({ factories: { [fid]: { enabled: !cur } } });
          }

          this._syncStaticControls();
          const snapNext = this.engine.getSnapshot();
          this.update(snapNext);
          this.callbacks.onConfigChange(snapNext);
        };
      });

      // Unified handler for Camera AI (±1), AGV (±1), and IoT (±250) with CAC enforcement
      const devLabels = { cameras: 'camera', agvs: 'AGV', sensors: 'IoT' };
      box.querySelectorAll('[data-hud-dev]').forEach((btn) => {
        btn.onclick = () => {
          const fid = btn.getAttribute('data-fid');
          const dev = btn.getAttribute('data-hud-dev');
          const delta = parseInt(btn.getAttribute('data-delta'), 10);
          if (!fid || !dev || !Number.isFinite(delta)) return;

          const curVal = this.engine.config.factories[fid][dev] || 0;
          const label = devLabels[dev] || dev;

          if (delta > 0 && this.engine.config.mode === 'CAC') {
            const proposal = {
              factoryId: fid,
              addCameras: dev === 'cameras' ? delta : 0,
              addAgvs: dev === 'agvs' ? delta : 0,
              addSensors: dev === 'sensors' ? delta : 0,
            };
            const res = this.engine.evaluateAdmission(proposal);
            this.callbacks.onCacDecision(res);

            if (res.decision === 'ACCEPT') {
              this.engine.setConfig({ factories: { [fid]: { enabled: true, [dev]: curVal + delta } } });
              this.notifyToast(`CAC ACCEPT: Đã thêm +${delta} ${label} vào ${formatFactoryName(fid)}.`, 'success');
            } else if (res.decision === 'DEGRADE') {
              const updated = {};
              for (const id of PARK5G_SPEC.FACTORY_IDS) {
                updated[id] = { cameraBitrateMbps: res.suggestedBitrateMbps };
              }
              updated[fid].enabled = true;
              updated[fid][dev] = curVal + delta;
              this.engine.setConfig({
                factories: updated,
                sensorWindowSec: res.deferIotToSec || this.engine.config.sensorWindowSec,
              });
              this.notifyToast(`CAC DEGRADE: Đã thêm +${delta} ${label} kèm hạ nén còn ${res.suggestedBitrateMbps} Mbps/cam để giữ 7/7 SLA.`, 'warn');
            } else {
              this.notifyToast(`CAC REJECT (${res.reasonCode}): Từ chối thêm +${delta} ${label} tại ${formatFactoryName(fid)} để bảo vệ SLA!`, 'danger');
            }
          } else {
            const nextVal = Math.max(0, curVal + delta);
            this.engine.setConfig({ factories: { [fid]: { [dev]: nextVal } } });
          }

          this._syncStaticControls();
          const nextSnap = this.engine.getSnapshot();
          this.update(nextSnap);
          this.callbacks.onConfigChange(nextSnap);
        };
      });
    }

    /**
     * Resize Canvas 2D line chart cleanly with devicePixelRatio for crisp rendering.
     */
    _resizeChartCanvas() {
      if (!this._chartCanvas) return;
      const rect = this._chartCanvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      this._chartCanvas.width = Math.round(rect.width * dpr);
      this._chartCanvas.height = Math.round(rect.height * dpr);
      if (this._chartCtx) {
        this._chartCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      this._drawLatencyChart();
    }

    /**
     * Lightweight Canvas 2D line plot for real-time AGV d95 latency with dashed red 20 ms SLA line.
     */
    _drawLatencyChart() {
      const canvas = this._chartCanvas;
      const ctx = this._chartCtx;
      if (!canvas || !ctx) return;

      const rect = canvas.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      if (w <= 0 || h <= 0) return;

      ctx.clearRect(0, 0, w, h);

      const padL = 28;
      const padR = 8;
      const padT = 10;
      const padB = 14;
      const plotW = Math.max(10, w - padL - padR);
      const plotH = Math.max(10, h - padT - padB);

      // Dynamic Y max (at least 30 ms, expands smoothly up to peak FIFO congestion)
      let peak = 28;
      for (let i = 0; i < this.chartHistory.length; i++) {
        if (this.chartHistory[i].d95 > peak) peak = this.chartHistory[i].d95;
      }
      const yMax = Math.ceil(peak / 10) * 10 + 5;
      const toY = (ms) => padT + plotH - (Math.min(yMax, Math.max(0, ms)) / yMax) * plotH;

      // Horizontal grid lines
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.45)';
      ctx.lineWidth = 1;
      ctx.font = '9px "JetBrains Mono", monospace';
      ctx.fillStyle = '#64748b';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';

      const yTicks = [0, 20, yMax];
      for (const tick of yTicks) {
        const y = toY(tick);
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(w - padR, y);
        ctx.stroke();
        ctx.fillText(`${tick}`, padL - 4, y);
      }

      // Dashed RED SLA threshold line at 20 ms
      const y20 = toY(20);
      ctx.save();
      ctx.strokeStyle = 'rgba(244, 63, 94, 0.9)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(padL, y20);
      ctx.lineTo(w - padR, y20);
      ctx.stroke();
      ctx.restore();

      // Threshold label
      ctx.fillStyle = 'rgba(251, 113, 133, 0.95)';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText('SLA 20ms', w - padR - 2, Math.max(padT + 9, y20 - 2));

      // Plot d95 curve
      const pts = this.chartHistory;
      if (pts.length < 2) return;

      const stepX = plotW / (this.maxChartPoints - 1);
      const startOffset = (this.maxChartPoints - pts.length) * stepX;

      // Subtle area fill under curve
      const latest = pts[pts.length - 1];
      const isLate = latest.d95 >= 20;
      const strokeColor = isLate ? '#fb7185' : '#34d399';
      const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
      grad.addColorStop(0, isLate ? 'rgba(244, 63, 94, 0.30)' : 'rgba(52, 211, 153, 0.25)');
      grad.addColorStop(1, 'rgba(15, 23, 42, 0.0)');

      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const x = padL + startOffset + i * stepX;
        const y = toY(pts[i].d95);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 2;
      ctx.stroke();

      // Fill under line
      ctx.lineTo(padL + startOffset + (pts.length - 1) * stepX, padT + plotH);
      ctx.lineTo(padL + startOffset, padT + plotH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Latest point marker
      const lx = padL + startOffset + (pts.length - 1) * stepX;
      const ly = toY(latest.d95);
      ctx.beginPath();
      ctx.arc(lx, ly, 3, 0, Math.PI * 2);
      ctx.fillStyle = strokeColor;
      ctx.fill();

      // Mode label bottom-left
      ctx.fillStyle = '#94a3b8';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`MODE: ${latest.mode}`, padL + 2, h - 1);
    }

    /**
     * Refresh all real-time HUD telemetry elements from an engine snapshot.
     * @param {object} snap Output from `engine.getSnapshot()`
     */
    update(snap) {
      if (!snap) return;

      // Top clock
      const clockEl = this.container.querySelector('#hud-top-clock');
      if (clockEl) clockEl.textContent = `Δ=1ms · t=${snap.simTimeMs.toLocaleString('en-US')}ms`;

      // Push latency chart point
      this.chartHistory.push({ d95: snap.agvD95Ms, mode: snap.mode });
      if (this.chartHistory.length > this.maxChartPoints) this.chartHistory.shift();
      this._drawLatencyChart();

      const d95Badge = this.container.querySelector('#hud-chart-d95-badge');
      if (d95Badge) {
        d95Badge.textContent = `${snap.agvD95Ms.toFixed(2)} ms`;
        d95Badge.className = `text-xs font-mono font-bold ${snap.agvD95Ms < 20 ? 'text-emerald-400' : 'text-rose-400'}`;
      }

      // Uplink bar R / C & Headroom H
      const rcEl = this.container.querySelector('#hud-kpi-rc');
      const hEl = this.container.querySelector('#hud-kpi-h');
      const barEl = this.container.querySelector('#hud-bar-uplink');
      if (rcEl) rcEl.textContent = `${snap.uplinkTotalMbps.toFixed(2)}/${snap.capacityMbps.toFixed(0)}`;
      if (hEl) {
        hEl.textContent = `${snap.headroomMbps >= 0 ? '+' : ''}${snap.headroomMbps.toFixed(2)}`;
        hEl.className = snap.headroomMbps >= 0 ? 'text-emerald-400' : 'text-rose-400';
      }
      if (barEl) {
        const pct = Math.min(100, (snap.uplinkTotalMbps / Math.max(1, snap.capacityMbps)) * 100);
        barEl.style.width = `${pct.toFixed(1)}%`;
        barEl.className = `h-full transition-all duration-150 ${
          snap.uplinkTotalMbps > snap.budgetMbps ? 'bg-rose-500' : pct > 75 ? 'bg-amber-400' : 'bg-cyan-500'
        }`;
      }

      const setTxt = (sel, txt) => {
        const node = this.container.querySelector(sel);
        if (node) node.textContent = txt;
      };
      setTxt('#hud-rv', snap.rVideoMbps.toFixed(1) + (snap.backgroundLoadMbps > 0 ? `M + R₀ ${snap.backgroundLoadMbps.toFixed(2)}` : ''));
      setTxt('#hud-ra', snap.rAgvMbps.toFixed(2));
      setTxt('#hud-rs', snap.rIotMbps.toFixed(2));
      setTxt('#hud-b', snap.budgetMbps.toFixed(1));

      // Compact KPI Tiles
      const agvEl = this.container.querySelector('#hud-kpi-agv');
      if (agvEl) {
        agvEl.textContent = `${snap.agvD95Ms.toFixed(1)} / ${snap.agvP99Ms.toFixed(1)} / ${snap.agvJitterMs.toFixed(1)}ms`;
        agvEl.className = `text-xs font-bold mt-0.5 ${snap.agvD95Ms < 20 ? 'text-emerald-400' : 'text-rose-400'}`;
      }

      const lossEl = this.container.querySelector('#hud-kpi-loss');
      if (lossEl) {
        lossEl.textContent = `${(snap.agvLossRate * 100).toFixed(2)}% / ${(snap.wilsonUpper95 * 100).toFixed(3)}%`;
        lossEl.className = `text-xs font-bold mt-0.5 ${snap.slaChecks.agvLossWilson ? 'text-emerald-400' : 'text-rose-400'}`;
      }

      const lossObsEl = this.container.querySelector('#hud-kpi-loss-obs');
      if (lossObsEl) {
        lossObsEl.textContent = `N_obs=${snap.agvWindowSent} (${snap.agvWindowSent >= 3838 ? 'đủ mẫu' : 'chưa đủ mẫu cho Wilson'})`;
      }

      const vidEl = this.container.querySelector('#hud-kpi-video');
      if (vidEl) {
        vidEl.textContent = `${snap.videoGoodputMbps.toFixed(1)}M / ${(snap.fQC * 100).toFixed(2)}%`;
        vidEl.className = `text-xs font-bold mt-0.5 ${(snap.slaChecks.videoGoodput && snap.slaChecks.aiFqc) ? 'text-cyan-300' : 'text-rose-400'}`;
      }

      const iotEl = this.container.querySelector('#hud-kpi-iot');
      if (iotEl) {
        iotEl.textContent = `${(snap.sensorOnTimeRatio * 100).toFixed(1)}% / E=${snap.eAccess}`;
        iotEl.className = `text-xs font-bold mt-0.5 ${(snap.slaChecks.sensorOnTime && snap.slaChecks.crossDnnIsolation) ? 'text-emerald-400' : 'text-rose-400'}`;
      }

      const dnnBadge = this.container.querySelector('#hud-trig-dnn-badge');
      if (dnnBadge) {
        dnnBadge.textContent = snap.eAccess > 0 ? `BREACH E=${snap.eAccess}` : 'E=0';
        dnnBadge.className = snap.eAccess > 0
          ? 'font-mono text-[10px] px-1.5 py-0.5 rounded bg-rose-500/35 text-rose-200 font-bold'
          : 'font-mono text-[10px] px-1.5 py-0.5 rounded bg-purple-950 text-purple-300';
      }

      const maeNote = this.container.querySelector('#hud-mae95-note');
      if (maeNote) {
        maeNote.textContent = `Twin MAE_95: ${snap.mae95.toFixed(2)} ms (Giả lập — chờ đối chứng Open5GS Vòng 2) · p_sai: ${(snap.pSai * 100).toFixed(1)}%`;
      }

      // Admission Control (CAC) Status Card
      const cacCard = this.container.querySelector('#hud-cac-card');
      const cacBadge = this.container.querySelector('#hud-cac-badge');
      const cacCode = this.container.querySelector('#hud-cac-code');
      const cacMsg = this.container.querySelector('#hud-cac-msg');

      if (cacCard && cacBadge && cacCode && cacMsg) {
        const dec = snap.lastCacDecision || { decision: 'ACCEPT', reasonCode: 'READY', message: '' };
        let statusLabel = dec.decision;
        let cardCls = 'bg-emerald-950/30 border-emerald-500/40';
        let badgeCls = 'bg-emerald-500/25 text-emerald-300 border border-emerald-400/40';

        if (snap.admissionLocked) {
          statusLabel = 'LOCKED';
          cardCls = 'bg-rose-950/40 border-rose-500/60';
          badgeCls = 'bg-rose-500/30 text-rose-200 border border-rose-400/60';
        } else if (dec.decision === 'DEGRADE') {
          statusLabel = 'DEGRADE / THROTTLE';
          cardCls = 'bg-amber-950/35 border-amber-500/50';
          badgeCls = 'bg-amber-500/25 text-amber-200 border border-amber-400/50';
        } else if (dec.decision === 'REJECT') {
          statusLabel = 'REJECT';
          cardCls = 'bg-rose-950/35 border-rose-500/50';
          badgeCls = 'bg-rose-500/25 text-rose-200 border border-rose-400/50';
        }

        cacCard.className = `rounded-xl border p-2 space-y-0.5 transition-colors ${cardCls}`;
        cacBadge.className = `px-2 py-0.5 rounded-md text-[10px] font-mono font-bold ${badgeCls}`;
        cacBadge.textContent = statusLabel;
        cacCode.textContent = `REASON: ${snap.pSai > 0 ? 'ADMISSION_LOCKED_PSAI' : dec.reasonCode}`;
        cacMsg.textContent = snap.pSai > 0
          ? `Khóa tiếp nhận mới do p_sai = ${(snap.pSai * 100).toFixed(1)}% > 0. Cần hiệu chỉnh lại Bản sao số.`
          : (snap.admissionLocked && !snap.slaChecks.allPassed
            ? 'Cấu hình nền đang vi phạm SLA (F(0)=∅). Tạm khóa tiếp nhận thiết bị mới.'
            : dec.message);
      }

      // 7 Mandatory SLA Indicator Lights
      const slaItems = [
        { ok: snap.slaChecks.uplinkBudget, label: '1. Ngân sách tải R ≤ 0.85C', val: `${snap.uplinkTotalMbps.toFixed(1)}/${snap.budgetMbps.toFixed(1)}M` },
        { ok: snap.slaChecks.agvLatency, label: '2. Độ trễ AGV d95 < 20ms', val: `${snap.agvD95Ms.toFixed(2)}ms` },
        { ok: snap.slaChecks.agvLossWilson, label: '3. Mất gói & Wilson p_U < 0.1%', val: snap.agvWindowSent < 3838 && snap.agvLossRate < 0.001 ? `loss ${(snap.agvLossRate * 100).toFixed(2)}% (N=${snap.agvWindowSent})` : `${(snap.wilsonUpper95 * 100).toFixed(3)}%` },
        { ok: snap.slaChecks.videoGoodput, label: '4. Thông lượng Video G_v ≥ G_min', val: `${snap.videoGoodputMbps.toFixed(1)}M` },
        { ok: snap.slaChecks.aiFqc, label: '5. Lỗi bỏ sót AI f_QC ≤ 3.0%', val: `${(snap.fQC * 100).toFixed(2)}%` },
        { ok: snap.slaChecks.sensorOnTime, label: '6. Cảm biến đúng hạn η_s ≥ 99%', val: `${(snap.sensorOnTimeRatio * 100).toFixed(1)}%` },
        { ok: snap.slaChecks.crossDnnIsolation, label: '7. Cách ly DNN E_access = 0', val: `E=${snap.eAccess} (Chặn ${snap.blockedCrossDnnCount})` },
      ];

      const passCount = slaItems.filter((x) => x.ok).length;
      const slaSum = this.container.querySelector('#hud-sla-summary');
      if (slaSum) {
        slaSum.textContent = `${passCount}/7 ${passCount === 7 ? 'ĐẠT' : 'VI PHẠM'}`;
        slaSum.className = `text-[10px] font-mono font-bold ${passCount === 7 ? 'text-emerald-400' : 'text-rose-400'}`;
      }

      const slaList = this.container.querySelector('#hud-sla-list');
      if (slaList) {
        slaList.innerHTML = slaItems.map((item) => `
          <div class="rounded-lg px-2 py-1 border flex items-center justify-between gap-2 text-[10px] ${
            item.ok
              ? 'bg-emerald-950/20 border-emerald-500/25 text-slate-200'
              : 'bg-rose-950/35 border-rose-500/45 text-rose-200'
          }">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="w-2 h-2 rounded-full shrink-0 ${item.ok ? 'bg-emerald-400' : 'bg-rose-500 led-fail'}"></span>
              <span class="truncate">${item.label}</span>
            </div>
            <span class="font-mono text-[9.5px] shrink-0 font-semibold ${item.ok ? 'text-emerald-300' : 'text-rose-300'}">${item.val}</span>
          </div>
        `).join('');
      }
    }
  }

  global.Park5GHUD = Park5GHUD;
})(window);
