/* ============================================================================
 * park5g-effects.js — Adapter & Scaled 3D Effects for Park-5G Digital Twin
 * Plain browser script (no ESM import/export), 100% Three.js r128 compatible.
 * Connects directly to teammate's real scene via `window.Park5G`.
 * Requires: window.THREE, window.Park5G, window.PARK5G_SPEC,
 *           window.Park5GEngine, window.Park5GHUD
 * ============================================================================ */
(function (global) {
  'use strict';

  const THREE = global.THREE;
  const P5G = global.Park5G;
  const Park5GEngine = global.Park5GEngine;
  const Park5GHUD = global.Park5GHUD;

  if (!THREE || !P5G || !Park5GEngine || !Park5GHUD) {
    console.error('[park5g-effects] Missing required globals (THREE / Park5G / Park5GEngine / Park5GHUD).');
    return;
  }

  // Mapping between Engine factory IDs and teammate's 3D scene factory letters
  const FACTORY_MAP = Object.freeze({
    factory_1: 'A',
    factory_2: 'B',
    factory_3: 'C',
    factory_4: 'D',
  });
  const FACTORY_IDS = Object.keys(FACTORY_MAP);

  // Camera presets tuned to real industrial park map (170 x 150)
  const CAMERA_PRESETS = Object.freeze({
    overview: {
      pos: new THREE.Vector3(0, 86, 108),
      target: new THREE.Vector3(0, 2, -6),
    },
    agv_focus: {
      pos: new THREE.Vector3(-37, 26, 12),
      target: new THREE.Vector3(-37, 1, -16),
    },
    core_bottleneck: {
      pos: new THREE.Vector3(32, 24, 34),
      target: new THREE.Vector3(0, 6, 4),
    },
    factory_pair: {
      pos: new THREE.Vector3(-20, 32, 42),
      target: new THREE.Vector3(2, 6, -18),
    },
  });

  // ---------------------------------------------------------------------------
  // Helpers (Three.js r128 safe)
  // ---------------------------------------------------------------------------

  function drawRoundedRect(ctx, x, y, w, h, r) {
    if (typeof ctx.roundRect === 'function') {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      return;
    }
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function createEffectBadgeSprite(text, bgRgba, borderHex, textHex) {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 140;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = bgRgba;
    ctx.strokeStyle = borderHex;
    ctx.lineWidth = 8;
    drawRoundedRect(ctx, 10, 10, 620, 120, 22);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = textHex;
    ctx.font = '700 38px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 320, 70);

    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    const mat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthTest: false,
      opacity: 1,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.renderOrder = 999;
    return sprite;
  }

  function disposeObjectResources(obj) {
    if (!obj) return;
    if (obj.geometry && typeof obj.geometry.dispose === 'function') {
      obj.geometry.dispose();
    }
    if (obj.material) {
      if (Array.isArray(obj.material)) {
        obj.material.forEach((m) => {
          if (m && m.map) m.map.dispose();
          if (m && typeof m.dispose === 'function') m.dispose();
        });
      } else {
        if (obj.material.map) obj.material.map.dispose();
        if (typeof obj.material.dispose === 'function') obj.material.dispose();
      }
    }
  }

  function buildSceneAdapter() {
    const gnbObj = P5G.get('gNB');
    const mecObj = P5G.get('LocalMEC');
    const mnoObj = P5G.get('MNO');
    const gnbTop = P5G.anchors.gNB ? P5G.anchors.gNB.clone() : new THREE.Vector3(0, 23.5, -18);
    const mecTop = P5G.anchors.MEC ? P5G.anchors.MEC.clone() : new THREE.Vector3(0, 4.5, 18);
    const mecBase = mecObj ? mecObj.position.clone() : new THREE.Vector3(0, 0, 18);
    const mnoBase = mnoObj ? mnoObj.position.clone() : new THREE.Vector3(27, 0, -54);
    const mnoTop = P5G.anchors.MNO ? P5G.anchors.MNO.clone() : new THREE.Vector3(27, 11, -54);

    const factories = {};
    for (const fid of FACTORY_IDS) {
      const letter = FACTORY_MAP[fid];
      const root = P5G.get('Factory_' + letter);
      const shell = P5G.get('shell_' + letter);
      const interior = P5G.get('interior_' + letter);
      const rootPos = root ? root.position.clone() : new THREE.Vector3();
      const sx = Math.sign(rootPos.x) || 1;
      const sz = Math.sign(rootPos.z) || 1;

      // Real Box3 from factory shell (remains consistent regardless of roof visibility)
      const bounds = new THREE.Box3();
      if (shell) {
        shell.updateMatrixWorld(true);
        bounds.setFromObject(shell);
      } else if (root) {
        root.updateMatrixWorld(true);
        bounds.setFromObject(root);
      }

      // Compute clean roof-level anchors (visible when roofs are closed)
      const roofCam = rootPos.clone().add(new THREE.Vector3(-sx * 8.0, 9.6, -sz * 4.0));
      const roofAgv = rootPos.clone().add(new THREE.Vector3(-sx * 11.5, 9.4, 0));
      const roofIot = rootPos.clone().add(new THREE.Vector3(-sx * 4.5, 9.6, sz * 6.0));

      // Interior relay anchors (CPE for A/B; Wi-Fi -> 5G Gateway for C/D)
      const isWifiSite = letter >= 'C';
      const cpeKey = letter + (isWifiSite ? '.gateway' : '.cpe');
      const cpeAnchor = P5G.anchors[cpeKey]
        ? P5G.anchors[cpeKey].clone()
        : rootPos.clone().add(new THREE.Vector3(-sx * 13, 4.5, -sz * 9.8));
      const wifiKey = letter + '.wifi';
      const wifiAnchor = isWifiSite
        ? (P5G.anchors[wifiKey]
            ? P5G.anchors[wifiKey].clone()
            : rootPos.clone().add(new THREE.Vector3(0, 4.3, sz * 9.8)))
        : null;
      const interiorCam = rootPos.clone().add(new THREE.Vector3(0, 4.5, -5.5));
      const interiorIot = rootPos.clone().add(new THREE.Vector3(0, 3.6, sz * 9.2));

      factories[fid] = {
        fid,
        letter,
        isWifiSite,
        root,
        shell,
        interior,
        bounds,
        center: rootPos.clone().add(new THREE.Vector3(0, 4.5, 0)),
        cpeAnchor,
        wifiAnchor,
        roofAnchors: { video: roofCam, agv: roofAgv, iot: roofIot },
        interiorAnchors: { video: interiorCam, agv: cpeAnchor, iot: interiorIot },
        agvPath: Array.isArray(P5G.paths[letter])
          ? P5G.paths[letter].map((p) => p.clone())
          : [],
      };
    }

    return {
      factories,
      infra: {
        gnb: { group: gnbObj, antennaTop: gnbTop },
        mec: { group: mecObj, base: mecBase, top: mecTop },
        mno: { group: mnoObj, base: mnoBase, top: mnoTop },
      },
      cameraPresets: CAMERA_PRESETS,
    };
  }

  const lastSyncedSignatures = {};

  function syncDevicesToScene(engine) {
    if (!engine || !engine.config || !engine.config.factories) return false;
    if (typeof P5G.syncFactoryDevices !== 'function') return false;

    let changed = false;
    for (const fid of FACTORY_IDS) {
      const letter = FACTORY_MAP[fid];
      const f = engine.config.factories[fid];
      const enabled = !!(f && f.enabled);
      const counts = enabled
        ? {
            cam: Math.min(8, Math.max(0, Math.round(f.cameras || 0))),
            agv: Math.min(6, Math.max(0, Math.round(f.agvs || 0))),
            iot: f.sensors > 0 ? Math.min(12, Math.max(2, Math.round(f.sensors / 150))) : 0,
            uav: letter === 'D' ? 1 : 0,
          }
        : { cam: 0, agv: 0, iot: 0, uav: 0 };

      const sig = `${enabled ? 1 : 0}:${counts.cam}:${counts.agv}:${counts.iot}:${counts.uav}`;
      if (lastSyncedSignatures[letter] !== sig) {
        lastSyncedSignatures[letter] = sig;
        P5G.syncFactoryDevices(letter, counts);
        changed = true;
      }
    }
    return changed;
  }

  // ---------------------------------------------------------------------------
  // 1) Traffic Flows Effect (Scaled for 170 x 150 industrial park)
  // ---------------------------------------------------------------------------

  class TrafficFlowsEffect {
    constructor(scene, adapter) {
      this.scene = scene;
      this.adapter = adapter;
      this.group = new THREE.Group();
      this.group.name = 'park5g_traffic_flows';
      this.scene.add(this.group);

      this.colors = {
        videoNormal: new THREE.Color(0x22d3ee),
        videoDegraded: new THREE.Color(0x38bdf8),
        agvOk: new THREE.Color(0x2dd4bf),
        agvWarn: new THREE.Color(0xfbbf24),
        agvCongested: new THREE.Color(0xf43f5e),
        iotNormal: new THREE.Color(0x34d399),
        iotBurst: new THREE.Color(0x6ee7b7),
        mnoLeak: new THREE.Color(0xff4d2a),
        mnoLeakAlt: new THREE.Color(0xfb7185),
      };

      this.burstBoostTimer = 0;
      this.accessCurves = {};
      this.guideLines = {};
      this.packets = [];
      this._curveSegs = 28;
      this._tmpVec = new THREE.Vector3();
      this._tmpPt = new THREE.Vector3();
      this._isOpen = false;
      this.localUpfEnabled = true;

      this._buildBackhaulCurves();
      this._buildAccessPaths();
      this._buildRadioPulseRings();
      this._initPacketPools();
    }

    setRoofOpen(open) {
      this._isOpen = !!open;
    }

    setLocalUpfEnabled(enabled) {
      this.localUpfEnabled = !!enabled;
    }

    _buildBackhaulCurves() {
      const pGnb = this.adapter.infra.gnb.antennaTop.clone();
      const pMec = this.adapter.infra.mec.top.clone();

      // Perpendicular unit vector along horizontal plane (for gNB -> MEC along Z, perp is X)
      const dir = pMec.clone().sub(pGnb);
      dir.y = 0;
      if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
      dir.normalize();
      const perp = new THREE.Vector3(-dir.z, 0, dir.x);
      const laneSpacing = 2.0; // Clearly separated parallel S-NSSAI lanes

      // Midpoint elevated above ground so curves stay visible and clean
      const makeBackhaulCurve = (latOffset) => {
        const off = perp.clone().multiplyScalar(latOffset);
        const p0 = pGnb.clone().add(off.clone().multiplyScalar(0.35));
        const p1 = pGnb.clone().lerp(pMec, 0.35).add(off).add(new THREE.Vector3(0, 1.8, 0));
        const p2 = pGnb.clone().lerp(pMec, 0.7).add(off).add(new THREE.Vector3(0, 2.2, 0));
        const p3 = pMec.clone().add(off).add(new THREE.Vector3(0, 0.4, 0));
        return new THREE.CatmullRomCurve3([p0, p1, p2, p3]);
      };

      // 1 unified FIFO pipe
      this.backhaulShared = makeBackhaulCurve(0);
      this.fifoBackhaulLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(this.backhaulShared.getPoints(36)),
        new THREE.LineBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.75 })
      );
      this.fifoBackhaulLine.visible = false;
      this.group.add(this.fifoBackhaulLine);

      // Subtle glowing red pipe mesh for FIFO clarity at overview distance
      this.fifoTube = new THREE.Mesh(
        new THREE.TubeGeometry(this.backhaulShared, 32, 0.55, 8, false),
        new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.24 })
      );
      this.fifoTube.visible = false;
      this.group.add(this.fifoTube);

      // 3 separated S-NSSAI lanes (video / agv / iot)
      this.backhaulSliced = {};
      this.backhaulGuideLines = {};
      this.backhaulTubes = {};
      const laneOffsets = { video: -laneSpacing, agv: 0, iot: laneSpacing };
      const laneColors = { video: 0x22d3ee, agv: 0xfbbf24, iot: 0x34d399 };

      for (const slice of ['video', 'agv', 'iot']) {
        const curve = makeBackhaulCurve(laneOffsets[slice]);
        this.backhaulSliced[slice] = curve;

        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(curve.getPoints(36)),
          new THREE.LineBasicMaterial({ color: laneColors[slice], transparent: true, opacity: 0.65 })
        );
        this.group.add(line);
        this.backhaulGuideLines[slice] = line;

        const tube = new THREE.Mesh(
          new THREE.TubeGeometry(curve, 28, 0.22, 6, false),
          new THREE.MeshBasicMaterial({ color: laneColors[slice], transparent: true, opacity: 0.16 })
        );
        this.group.add(tube);
        this.backhaulTubes[slice] = tube;
      }

      // Public MNO leak backhaul curve following purple fiber cable gNB -> MNO Data Center
      const pMno = this.adapter.infra.mno.top.clone();
      this.backhaulMnoLeak = new THREE.CatmullRomCurve3([
        pGnb.clone(),
        new THREE.Vector3(7, 17.5, -30),
        new THREE.Vector3(7, 13.8, -54),
        new THREE.Vector3(19, 12.2, -54),
        pMno,
      ]);

      this.mnoLeakLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(this.backhaulMnoLeak.getPoints(44)),
        new THREE.LineBasicMaterial({ color: 0xff4d2a, transparent: true, opacity: 0.9 })
      );
      this.mnoLeakLine.visible = false;
      this.group.add(this.mnoLeakLine);

      this.mnoLeakTube = new THREE.Mesh(
        new THREE.TubeGeometry(this.backhaulMnoLeak, 40, 0.52, 8, false),
        new THREE.MeshBasicMaterial({ color: 0xff4d2a, transparent: true, opacity: 0.34 })
      );
      this.mnoLeakTube.visible = false;
      this.group.add(this.mnoLeakTube);
    }

    _buildAccessPaths() {
      const gnbTop = this.adapter.infra.gnb.antennaTop;
      const archHeights = { video: 0.18, agv: 0.12, iot: 0.24 };
      const colors = { video: 0x22d3ee, agv: 0xfbbf24, iot: 0x34d399 };
      const opacities = { video: 0.32, agv: 0.28, iot: 0.26 };

      for (const fid of FACTORY_IDS) {
        const f = this.adapter.factories[fid];
        this.accessCurves[fid] = {};
        this.guideLines[fid] = {};

        for (const slice of ['video', 'agv', 'iot']) {
          const start = f.roofAnchors[slice].clone();
          const arch = Math.max(4.0, start.distanceTo(gnbTop) * archHeights[slice]);
          // Pre-allocate exact control point count for in-place updates:
          // - A, B (4 pts): device -> cpe -> midAir -> gNB
          // - C, D (5 pts): device -> wifi -> gateway -> midAir -> gNB
          const pts = f.isWifiSite
            ? [
                start.clone(),
                start.clone().lerp(gnbTop, 0.25).add(new THREE.Vector3(0, arch * 0.65, 0)),
                start.clone().lerp(gnbTop, 0.5).add(new THREE.Vector3(0, arch, 0)),
                start.clone().lerp(gnbTop, 0.75).add(new THREE.Vector3(0, arch * 0.72, 0)),
                gnbTop.clone(),
              ]
            : [
                start.clone(),
                start.clone().lerp(gnbTop, 0.33).add(new THREE.Vector3(0, arch * 0.85, 0)),
                start.clone().lerp(gnbTop, 0.67).add(new THREE.Vector3(0, arch * 0.82, 0)),
                gnbTop.clone(),
              ];
          const curve = new THREE.CatmullRomCurve3(pts);
          this.accessCurves[fid][slice] = curve;

          const line = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(curve.getPoints(this._curveSegs)),
            new THREE.LineBasicMaterial({
              color: colors[slice],
              transparent: true,
              opacity: opacities[slice],
            })
          );
          this.group.add(line);
          this.guideLines[fid][slice] = line;
        }
      }
    }

    _buildRadioPulseRings() {
      const gnbTop = this.adapter.infra.gnb.antennaTop;
      this.radioRings = [];
      for (let i = 0; i < 2; i++) {
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(0.88, 1.0, 48),
          new THREE.MeshBasicMaterial({
            color: 0x38bdf8,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.32,
          })
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.copy(gnbTop);
        this.group.add(ring);
        this.radioRings.push({ mesh: ring, phase: i * 0.5, maxRadius: 28 });
      }
    }

    _initPacketPools() {
      // Balanced packet sizes for both overview and close-up AGV view
      const videoGeo = new THREE.SphereGeometry(0.48, 10, 10);
      const agvGeo = new THREE.OctahedronGeometry(0.54, 0);
      const iotGeo = new THREE.BoxGeometry(0.50, 0.50, 0.50);

      const spawnPool = (fid, slice, count, geo, baseSpeed) => {
        for (let i = 0; i < count; i++) {
          const mat = new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.95,
          });
          const mesh = new THREE.Mesh(geo, mat);
          mesh.visible = false;
          this.group.add(mesh);

          this.packets.push({
            fid,
            slice,
            slotIndex: i,
            poolSize: count,
            t: (i / count) + Math.random() * 0.08,
            speed: baseSpeed * (0.9 + Math.random() * 0.2),
            mesh,
            mat,
          });
        }
      };

      for (const fid of FACTORY_IDS) {
        spawnPool(fid, 'video', 10, videoGeo, 0.68);
        spawnPool(fid, 'agv', 4, agvGeo, 1.0);
        spawnPool(fid, 'iot', 14, iotGeo, 0.56);
      }
    }

    triggerIotBurstWave(isActive) {
      this.burstBoostTimer = isActive ? 2.4 : 0;
    }

    _flushCurveLineInPlace(fid, slice) {
      const curve = this.accessCurves[fid][slice];
      curve.updateArcLengths();
      // Update pre-allocated BufferAttribute IN PLACE (no setFromPoints per frame)
      const posAttr = this.guideLines[fid][slice].geometry.attributes.position;
      const segs = this._curveSegs;
      for (let s = 0; s <= segs; s++) {
        curve.getPoint(s / segs, this._tmpPt);
        posAttr.setXYZ(s, this._tmpPt.x, this._tmpPt.y, this._tmpPt.z);
      }
      posAttr.needsUpdate = true;
    }

    _updateCurveClosedInPlace(fid, slice, startWorld, archFactor) {
      const gnbTop = this.adapter.infra.gnb.antennaTop;
      const curve = this.accessCurves[fid][slice];
      const pts = curve.points;
      const arch = Math.max(4.0, startWorld.distanceTo(gnbTop) * archFactor);

      if (pts.length === 5) {
        pts[0].copy(startWorld);
        pts[1].copy(startWorld).lerp(gnbTop, 0.25);
        pts[1].y += arch * 0.65;
        pts[2].copy(startWorld).lerp(gnbTop, 0.5);
        pts[2].y += arch;
        pts[3].copy(startWorld).lerp(gnbTop, 0.75);
        pts[3].y += arch * 0.72;
        pts[4].copy(gnbTop);
      } else {
        pts[0].copy(startWorld);
        pts[1].copy(startWorld).lerp(gnbTop, 0.33);
        pts[1].y += arch * 0.85;
        pts[2].copy(startWorld).lerp(gnbTop, 0.67);
        pts[2].y += arch * 0.82;
        pts[3].copy(gnbTop);
      }
      this._flushCurveLineInPlace(fid, slice);
    }

    _updateCurveOpenInPlace(fid, slice, deviceWorld, fAd, archFactor) {
      const gnbTop = this.adapter.infra.gnb.antennaTop;
      const curve = this.accessCurves[fid][slice];
      const pts = curve.points;
      const cpe = fAd.cpeAnchor;

      if (fAd.isWifiSite && fAd.wifiAnchor && pts.length === 5) {
        // C, D: device -> Wi-Fi -> 5G Gateway -> midAir -> gNB
        pts[0].copy(deviceWorld);
        pts[1].copy(fAd.wifiAnchor);
        pts[2].copy(cpe);
        pts[3].copy(cpe).lerp(gnbTop, 0.5);
        pts[3].y += Math.max(4.0, cpe.distanceTo(gnbTop) * archFactor);
        pts[4].copy(gnbTop);
      } else {
        // A, B: device -> 5G CPE -> midAir -> gNB
        pts[0].copy(deviceWorld);
        pts[1].copy(cpe);
        pts[2].copy(cpe).lerp(gnbTop, 0.5);
        pts[2].y += Math.max(4.0, cpe.distanceTo(gnbTop) * archFactor);
        pts[3].copy(gnbTop);
      }
      this._flushCurveLineInPlace(fid, slice);
    }

    update(dt, elapsed, snapshot) {
      if (!snapshot) return;

      if (this.burstBoostTimer > 0) {
        this.burstBoostTimer = Math.max(0, this.burstBoostTimer - dt);
      }

      const isFifo = snapshot.mode === 'FIFO';
      const isMnoLeak = !this.localUpfEnabled;
      const isAgvCongested = !snapshot.slaChecks.agvLatency || !snapshot.slaChecks.agvLossWilson;
      const isIotBurst = snapshot.sensorWindowSec === 1 || this.burstBoostTimer > 0;
      const leakFlash = 0.5 + 0.5 * Math.sin(elapsed * 14);

      // Toggle backhaul visuals: Public MNO Leak vs FIFO pipe vs 3 separated S-NSSAI lanes
      this.mnoLeakLine.visible = isMnoLeak;
      this.mnoLeakTube.visible = isMnoLeak;
      if (isMnoLeak) {
        this.mnoLeakLine.material.opacity = 0.55 + 0.45 * leakFlash;
        this.mnoLeakTube.material.opacity = 0.18 + 0.28 * leakFlash;
        this.fifoBackhaulLine.visible = false;
        this.fifoTube.visible = false;
        for (const slice of ['video', 'agv', 'iot']) {
          this.backhaulGuideLines[slice].visible = false;
          this.backhaulTubes[slice].visible = false;
        }
      } else {
        this.fifoBackhaulLine.visible = isFifo;
        this.fifoTube.visible = isFifo;
        for (const slice of ['video', 'agv', 'iot']) {
          this.backhaulGuideLines[slice].visible = !isFifo;
          this.backhaulTubes[slice].visible = !isFifo;
        }
      }

      // Animate gNB radio pulse rings
      for (const r of this.radioRings) {
        r.phase = (r.phase + dt * 0.32) % 1;
        const rad = 2.0 + r.phase * r.maxRadius;
        r.mesh.scale.set(rad, rad, 1);
        r.mesh.material.opacity = (1 - r.phase) * 0.30;
        r.mesh.material.color.setHex(
          isMnoLeak ? 0xff4d2a : (snapshot.isCongested ? 0xf43f5e : 0x38bdf8)
        );
      }

      // Map first live AGV object per factory letter for live open-roof tracking
      const firstAgvByLetter = {};
      if (Array.isArray(P5G.agvs)) {
        for (let i = 0; i < P5G.agvs.length; i++) {
          const item = P5G.agvs[i];
          if (item && item.factory && !firstAgvByLetter[item.factory]) {
            firstAgvByLetter[item.factory] = item.object;
          }
        }
      }

      // Update access guide lines & endpoints (roof CPE when closed, device -> relay -> gNB when open)
      for (const fid of FACTORY_IDS) {
        const fSnap = snapshot.factories[fid];
        const fAd = this.adapter.factories[fid];
        if (!fSnap || !fAd) continue;

        const enabled = fSnap.enabled;
        this.guideLines[fid].video.visible = enabled && fSnap.cameras > 0;
        this.guideLines[fid].agv.visible = enabled && fSnap.agvs > 0;
        this.guideLines[fid].iot.visible = enabled && fSnap.sensors > 0;

        if (!enabled) continue;

        if (this._isOpen) {
          this._updateCurveOpenInPlace(fid, 'video', fAd.interiorAnchors.video, fAd, 0.18);
          this._updateCurveOpenInPlace(fid, 'iot', fAd.interiorAnchors.iot, fAd, 0.24);

          const liveAgv = firstAgvByLetter[fAd.letter];
          if (liveAgv) {
            liveAgv.getWorldPosition(this._tmpVec);
            this._tmpVec.y += 1.6;
            this._updateCurveOpenInPlace(fid, 'agv', this._tmpVec, fAd, 0.12);
          } else {
            this._updateCurveOpenInPlace(fid, 'agv', fAd.interiorAnchors.agv, fAd, 0.12);
          }
        } else {
          this._updateCurveClosedInPlace(fid, 'video', fAd.roofAnchors.video, 0.18);
          this._updateCurveClosedInPlace(fid, 'agv', fAd.roofAnchors.agv, 0.12);
          this._updateCurveClosedInPlace(fid, 'iot', fAd.roofAnchors.iot, 0.24);
        }

        this.guideLines[fid].agv.material.color.copy(
          isAgvCongested ? this.colors.agvCongested : this.colors.agvWarn
        );
      }

      const flashFactor = leakFlash;

      // Advance packet particles
      for (const p of this.packets) {
        const fSnap = snapshot.factories[p.fid];
        if (!fSnap || !fSnap.enabled) {
          p.mesh.visible = false;
          continue;
        }

        let activeSlots = 0;
        let speedMult = 1.0;
        let scale = 1.0;

        if (p.slice === 'video') {
          if (fSnap.cameras <= 0) {
            p.mesh.visible = false;
            continue;
          }
          const isDegraded = fSnap.cameraBitrateMbps < 9.8;
          activeSlots = Math.min(p.poolSize, Math.max(1, Math.round(fSnap.cameras * (isDegraded ? 1.5 : 2.5))));
          scale = isDegraded ? 0.7 : 1.05;
          speedMult = isDegraded ? 0.85 : 1.0;
          p.mat.color.copy(isDegraded ? this.colors.videoDegraded : this.colors.videoNormal);
          p.mat.opacity = isDegraded ? 0.72 : 0.95;
        } else if (p.slice === 'agv') {
          if (fSnap.agvs <= 0) {
            p.mesh.visible = false;
            continue;
          }
          activeSlots = Math.min(p.poolSize, Math.max(1, fSnap.agvs));
          if (isAgvCongested) {
            p.mat.color.copy(this.colors.agvCongested);
            p.mat.opacity = 0.4 + 0.6 * flashFactor;
            speedMult = 0.28;
            scale = 1.05 + 0.35 * flashFactor;
          } else {
            p.mat.color.copy(this.colors.agvOk).lerp(this.colors.agvWarn, 0.35);
            p.mat.opacity = 0.95;
            speedMult = 1.15;
            scale = 0.95;
          }
        } else if (p.slice === 'iot') {
          if (fSnap.sensors <= 0) {
            p.mesh.visible = false;
            continue;
          }
          activeSlots = isIotBurst ? p.poolSize : 2;
          speedMult = isIotBurst ? 1.65 : 0.65;
          scale = isIotBurst ? 1.12 : 0.76;
          p.mat.color.copy(isIotBurst ? this.colors.iotBurst : this.colors.iotNormal);
          p.mat.opacity = isIotBurst ? 0.95 : 0.78;
        }

        if (p.slotIndex >= activeSlots) {
          p.mesh.visible = false;
          continue;
        }

        p.mesh.visible = true;
        const congestionDrag = isFifo && p.t >= 1.0 && snapshot.isCongested ? 0.42 : 1.0;
        p.t = (p.t + dt * p.speed * speedMult * congestionDrag) % 2.0;

        let pos;
        if (p.t < 1.0) {
          pos = this.accessCurves[p.fid][p.slice].getPointAt(p.t);
        } else if (isMnoLeak) {
          pos = this.backhaulMnoLeak.getPointAt(p.t - 1.0);
          p.mat.color.copy(this.colors.mnoLeak).lerp(this.colors.mnoLeakAlt, flashFactor);
          p.mat.opacity = 0.55 + 0.45 * flashFactor;
          scale = 1.25;
        } else {
          const backCurve = isFifo ? this.backhaulShared : this.backhaulSliced[p.slice];
          pos = backCurve.getPointAt(p.t - 1.0);
        }

        p.mesh.position.copy(pos);
        p.mesh.scale.setScalar(scale);
        if (p.slice === 'agv' || p.slice === 'iot') {
          p.mesh.rotation.y += dt * 3.0;
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 2) AGV Fleet Controller (LOCAL COORDINATES inside interior_k — NO scene.attach!)
  // ---------------------------------------------------------------------------

  class AgvFleetController {
    constructor(adapter) {
      this.adapter = adapter;
      this.agents = [];
      this._letterToFid = {};
      for (const fid of FACTORY_IDS) {
        this._letterToFid[FACTORY_MAP[fid]] = fid;
      }
      this._ringGeo = new THREE.RingGeometry(1.5, 2.05, 32);
      this._dotGeo = new THREE.SphereGeometry(0.32, 10, 10);
      this.rebuild();
    }

    _clearAgents() {
      for (let i = 0; i < this.agents.length; i++) {
        const a = this.agents[i];
        if (a.haloRing) {
          if (a.haloRing.parent) a.haloRing.parent.remove(a.haloRing);
          if (a.haloRing.material) a.haloRing.material.dispose();
        }
        if (a.statusDot) {
          if (a.statusDot.parent) a.statusDot.parent.remove(a.statusDot);
          if (a.statusDot.material) a.statusDot.material.dispose();
        }
      }
      this.agents = [];
    }

    rebuild() {
      this._clearAgents();
      if (!Array.isArray(P5G.agvs)) return;

      // Group AGVs by factory letter so multiple AGVs spread evenly on the loop
      const byLetter = {};
      for (let i = 0; i < P5G.agvs.length; i++) {
        const item = P5G.agvs[i];
        if (!item || !item.factory || !item.object) continue;
        if (!byLetter[item.factory]) byLetter[item.factory] = [];
        byLetter[item.factory].push(item);
      }

      for (const letter in byLetter) {
        const fid = this._letterToFid[letter];
        const fAd = fid ? this.adapter.factories[fid] : null;
        if (!fAd || !fAd.root || !fAd.interior || fAd.agvPath.length < 2) continue;

        const factoryPos = fAd.root.position;
        // Convert world loop points once into LOCAL coordinates relative to Factory_k.position
        const localPts = fAd.agvPath.map((wp) => wp.clone().sub(factoryPos));
        const segLengths = [];
        let totalLength = 0;
        for (let i = 0; i < localPts.length; i++) {
          const next = localPts[(i + 1) % localPts.length];
          const len = localPts[i].distanceTo(next);
          segLengths.push(len);
          totalLength += len;
        }
        totalLength = Math.max(0.1, totalLength);

        const list = byLetter[letter];
        for (let idx = 0; idx < list.length; idx++) {
          const entry = list[idx];

          // Attach alert ring & status dot directly to interior_k so they auto-hide with the roof
          const haloRing = new THREE.Mesh(
            this._ringGeo,
            new THREE.MeshBasicMaterial({
              color: 0x34d399,
              side: THREE.DoubleSide,
              transparent: true,
              opacity: 0.85,
            })
          );
          haloRing.rotation.x = -Math.PI / 2;
          fAd.interior.add(haloRing);

          const statusDot = new THREE.Mesh(
            this._dotGeo,
            new THREE.MeshBasicMaterial({ color: 0x2dd4bf })
          );
          fAd.interior.add(statusDot);

          this.agents.push({
            fid,
            letter,
            mesh: entry.object,
            localPts,
            segLengths,
            totalLength,
            distAlong: (idx / list.length) * totalLength,
            baseSpeed: Math.max(5.5, totalLength * 0.16),
            haloRing,
            statusDot,
          });
        }
      }
    }

    _sampleLoop(agent, dist) {
      let d = ((dist % agent.totalLength) + agent.totalLength) % agent.totalLength;
      for (let i = 0; i < agent.localPts.length; i++) {
        const segLen = agent.segLengths[i];
        if (d <= segLen || i === agent.localPts.length - 1) {
          const p0 = agent.localPts[i];
          const p1 = agent.localPts[(i + 1) % agent.localPts.length];
          const frac = segLen > 1e-5 ? d / segLen : 0;
          return {
            pos: p0.clone().lerp(p1, frac),
            next: p1,
          };
        }
        d -= segLen;
      }
      return { pos: agent.localPts[0].clone(), next: agent.localPts[1] };
    }

    update(dt, elapsed, snapshot) {
      if (!snapshot) return;

      const agvViolated = !snapshot.slaChecks.agvLatency || !snapshot.slaChecks.agvLossWilson;
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 12);

      for (let i = 0; i < this.agents.length; i++) {
        const a = this.agents[i];
        const fSnap = snapshot.factories[a.fid];
        const active = fSnap && fSnap.enabled && fSnap.agvs > 0;

        if (!active) {
          a.haloRing.material.color.setHex(0x475569);
          a.haloRing.material.opacity = 0.25;
          a.statusDot.material.color.setHex(0x475569);
          continue;
        }

        // Fail-safe stutter / halt when d95 >= 20 ms or loss exceeds SLA
        let speedMult = 1.0;
        if (agvViolated) {
          const stutterWave = Math.sin(elapsed * 5.2 + i * 1.4);
          speedMult = stutterWave > 0.55 ? 0.2 : 0.0;
        }

        a.distAlong = (a.distAlong + dt * a.baseSpeed * speedMult) % a.totalLength;
        const { pos, next } = this._sampleLoop(a, a.distAlong);

        // Apply LOCAL position inside interior_k (never reparented to scene!)
        a.mesh.position.set(pos.x, 0, pos.z);
        const dx = next.x - pos.x;
        const dz = next.z - pos.z;
        if (dx * dx + dz * dz > 1e-5) {
          // Teammate's AGV body length (2.4) lies along local X axis
          a.mesh.rotation.y = Math.atan2(-dz, dx);
        }

        // Position ring & floating dot right in interior_k local space
        a.haloRing.position.set(pos.x, 0.55, pos.z);
        a.statusDot.position.set(pos.x, 2.85, pos.z);

        if (agvViolated) {
          a.haloRing.material.color.setHex(0xf43f5e);
          a.haloRing.material.opacity = 0.45 + 0.55 * pulse;
          const alertScale = 1.05 + 0.35 * pulse;
          a.haloRing.scale.set(alertScale, alertScale, 1);
          a.statusDot.material.color.setHex(0xf43f5e);
          a.statusDot.scale.setScalar(1.25 + 0.35 * pulse);
        } else {
          a.haloRing.material.color.setHex(0x34d399);
          a.haloRing.material.opacity = 0.72;
          a.haloRing.scale.set(1, 1, 1);
          a.statusDot.material.color.setHex(0x2dd4bf);
          a.statusDot.scale.setScalar(1);
        }
      }
    }

    dispose() {
      this._clearAgents();
      this._ringGeo.dispose();
      this._dotGeo.dispose();
    }
  }

  // ---------------------------------------------------------------------------
  // 3) Security, LocalMEC Queue Monitor & Cross-DNN Shield Effect
  // ---------------------------------------------------------------------------

  class SecurityAndAlertsEffect {
    constructor(scene, adapter) {
      this.scene = scene;
      this.adapter = adapter;
      this.group = new THREE.Group();
      this.group.name = 'park5g_security_and_alerts';
      this.scene.add(this.group);

      this.localUpfEnabled = true;

      this._buildBottleneckMonitor();
      this._buildLocalMecVlanLabel();
      this._buildMnoLeakAlert();
      this._buildCacRipple();
      this._buildCrossDnnShieldSystem();
    }

    setLocalUpfEnabled(enabled) {
      this.localUpfEnabled = !!enabled;
    }

    _buildLocalMecVlanLabel() {
      const mecBase = this.adapter.infra.mec.base;
      this.mecVlanSprite = createEffectBadgeSprite(
        'Server A|B|C|D · VLAN LOCKED',
        'rgba(6, 78, 59, 0.88)',
        '#34d399',
        '#d1fae5'
      );
      this.mecVlanSprite.scale.set(17.5, 3.3, 1);
      this.mecVlanSprite.position.set(mecBase.x, this.barBaseY + this.barMaxHeight + 2.8, mecBase.z);
      this.group.add(this.mecVlanSprite);
    }

    _buildMnoLeakAlert() {
      const mnoBase = this.adapter.infra.mno.base;
      const mnoTop = this.adapter.infra.mno.top;

      this.mnoLeakGroup = new THREE.Group();
      this.mnoLeakGroup.visible = false;

      this.mnoAlertRing = new THREE.Mesh(
        new THREE.RingGeometry(12.2, 14.2, 56),
        new THREE.MeshBasicMaterial({
          color: 0xff4d2a,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.88,
        })
      );
      this.mnoAlertRing.rotation.x = -Math.PI / 2;
      this.mnoAlertRing.position.set(mnoBase.x, 0.45, mnoBase.z);
      this.mnoLeakGroup.add(this.mnoAlertRing);

      this.mnoPulseRing = new THREE.Mesh(
        new THREE.RingGeometry(14.3, 15.9, 56),
        new THREE.MeshBasicMaterial({
          color: 0xf43f5e,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.5,
        })
      );
      this.mnoPulseRing.rotation.x = -Math.PI / 2;
      this.mnoPulseRing.position.set(mnoBase.x, 0.5, mnoBase.z);
      this.mnoLeakGroup.add(this.mnoPulseRing);

      this.mnoLeakSprite = createEffectBadgeSprite(
        'PUBLIC LEAK! Data → MNO Data Center',
        'rgba(127, 29, 29, 0.94)',
        '#ff6b4a',
        '#ffe4e6'
      );
      this.mnoLeakSprite.scale.set(28, 5.2, 1);
      this.mnoLeakSprite.position.set(mnoBase.x, mnoTop.y + 6.5, mnoBase.z);
      this.mnoLeakGroup.add(this.mnoLeakSprite);

      this.group.add(this.mnoLeakGroup);
    }

    _buildBottleneckMonitor() {
      const mecBase = this.adapter.infra.mec.base; // (0, 0, 18)

      // Energy ring around LocalMEC (radius ~ 9.5)
      this.upfRing = new THREE.Mesh(
        new THREE.RingGeometry(8.2, 9.5, 56),
        new THREE.MeshBasicMaterial({
          color: 0x34d399,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.72,
        })
      );
      this.upfRing.rotation.x = -Math.PI / 2;
      this.upfRing.position.set(mecBase.x, 0.25, mecBase.z);
      this.group.add(this.upfRing);

      // Outer overload warning pulse ring
      this.upfPulseRing = new THREE.Mesh(
        new THREE.RingGeometry(9.6, 10.7, 56),
        new THREE.MeshBasicMaterial({
          color: 0xf43f5e,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0,
        })
      );
      this.upfPulseRing.rotation.x = -Math.PI / 2;
      this.upfPulseRing.position.set(mecBase.x, 0.3, mecBase.z);
      this.group.add(this.upfPulseRing);

      // Linux tc Queue Columns sitting above LocalMEC roof (y from 5.5 up to 15.5, width ~ 1.4)
      this.barBaseY = 5.5;
      this.barMaxHeight = 10.0;
      const barW = 1.4;

      const makeBar = (offsetX, colorHex) => {
        const mesh = new THREE.Mesh(
          new THREE.BoxGeometry(barW, 1, barW),
          new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.9 })
        );
        mesh.position.set(mecBase.x + offsetX, this.barBaseY + 0.5, mecBase.z);
        this.group.add(mesh);
        return mesh;
      };

      this.fifoBar = makeBar(0, 0xf43f5e);
      this.fifoBar.scale.x = 2.4;
      this.sliceBars = {
        video: makeBar(-2.2, 0x22d3ee),
        agv: makeBar(0, 0xfbbf24),
        iot: makeBar(2.2, 0x34d399),
      };
    }

    _buildCacRipple() {
      const mecBase = this.adapter.infra.mec.base;
      this.cacRipple = new THREE.Mesh(
        new THREE.RingGeometry(8.5, 9.8, 56),
        new THREE.MeshBasicMaterial({
          color: 0x34d399,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0,
        })
      );
      this.cacRipple.rotation.x = -Math.PI / 2;
      this.cacRipple.position.set(mecBase.x, 0.35, mecBase.z);
      this.group.add(this.cacRipple);
      this.cacRippleTimer = 0;
    }

    _buildCrossDnnShieldSystem() {
      this.dnnAttack = {
        active: false,
        blocked: true,
        elapsed: 0,
        duration: 4.5,
      };

      // Red attack beam (radius 0.45)
      this.attackBeam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.45, 0.45, 1, 12),
        new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0 })
      );
      this.attackBeam.visible = false;
      this.group.add(this.attackBeam);

      // Firewall Shield Group (size ~ 24 x 14)
      this.shieldGroup = new THREE.Group();
      this.shieldGroup.visible = false;

      this.shieldPlane = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 0.35),
        new THREE.MeshBasicMaterial({
          color: 0xa855f7,
          transparent: true,
          opacity: 0.38,
        })
      );
      this.shieldGroup.add(this.shieldPlane);

      this.shieldWire = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 0.38),
        new THREE.MeshBasicMaterial({
          color: 0xf43f5e,
          wireframe: true,
          transparent: true,
          opacity: 0.85,
        })
      );
      this.shieldGroup.add(this.shieldWire);

      this.impactRing = new THREE.Mesh(
        new THREE.RingGeometry(0.9, 1.5, 32),
        new THREE.MeshBasicMaterial({
          color: 0xfb7185,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.9,
        })
      );
      this.shieldGroup.add(this.impactRing);

      // Large crisp floating sprite (22 x 4.8)
      this.blockedSprite = createEffectBadgeSprite(
        'BLOCKED (E_access = 0)',
        'rgba(69, 10, 26, 0.92)',
        '#fb7185',
        '#fecdd3'
      );
      this.blockedSprite.scale.set(22, 4.8, 1);
      this.shieldGroup.add(this.blockedSprite);

      this.group.add(this.shieldGroup);

      // Breach Indicator Group (shown when DNN isolation is disabled)
      this.breachGroup = new THREE.Group();
      this.breachGroup.visible = false;

      this.breachSprite = createEffectBadgeSprite(
        'BREACH! (E_access > 0)',
        'rgba(127, 29, 29, 0.95)',
        '#f43f5e',
        '#ffe4e6'
      );
      this.breachSprite.scale.set(22, 4.8, 1);
      this.breachGroup.add(this.breachSprite);

      this.breachTargetRing = new THREE.Mesh(
        new THREE.RingGeometry(4.0, 5.4, 40),
        new THREE.MeshBasicMaterial({
          color: 0xf43f5e,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.95,
        })
      );
      this.breachTargetRing.rotation.x = -Math.PI / 2;
      this.breachGroup.add(this.breachTargetRing);

      this.group.add(this.breachGroup);

      this.dnnBoxHelpers = [];
    }

    _clearDnnBoxHelpers() {
      for (let i = 0; i < this.dnnBoxHelpers.length; i++) {
        const h = this.dnnBoxHelpers[i];
        this.group.remove(h);
        if (h.geometry) h.geometry.dispose();
        if (h.material) h.material.dispose();
      }
      this.dnnBoxHelpers = [];
    }

    triggerCacPulse(decision) {
      const hex = decision === 'ACCEPT' ? 0x34d399 : decision === 'DEGRADE' ? 0xf59e0b : 0xf43f5e;
      this.cacRipple.material.color.setHex(hex);
      this.cacRippleTimer = 1.0;
    }

    triggerCrossDnnBlocked(fromFactoryId, toFactoryId, securityEvent) {
      const fFrom = this.adapter.factories[fromFactoryId];
      const fTo = this.adapter.factories[toFactoryId];
      if (!fFrom || !fTo) return;

      const isBlocked = securityEvent ? securityEvent.blocked !== false : true;
      this._clearDnnBoxHelpers();

      // Measure real Box3 of Factory_A and Factory_B
      const fromBounds = fFrom.bounds && !fFrom.bounds.isEmpty()
        ? fFrom.bounds
        : new THREE.Box3().setFromObject(fFrom.root);
      const toBounds = fTo.bounds && !fTo.bounds.isEmpty()
        ? fTo.bounds
        : new THREE.Box3().setFromObject(fTo.root);

      const helperFrom = new THREE.Box3Helper(fromBounds, 0xf43f5e);
      const helperTo = new THREE.Box3Helper(toBounds, isBlocked ? 0x38bdf8 : 0xf43f5e);
      this.group.add(helperFrom, helperTo);
      this.dnnBoxHelpers.push(helperFrom, helperTo);

      const fromCenter = fFrom.center.clone();
      const toCenter = fTo.center.clone();
      fromCenter.y = 6.0;
      toCenter.y = 6.0;

      // Unit direction from source to target in XZ plane
      const dir = toCenter.clone().sub(fromCenter);
      dir.y = 0;
      if (dir.lengthSq() < 1e-6) dir.set(1, 0, 0);
      dir.normalize();

      // Place shield near target factory perimeter (clear of gNB at x = 0)
      const toSize = toBounds.getSize(new THREE.Vector3());
      const halfWidth = Math.abs(dir.x) * (toSize.x * 0.5) + Math.abs(dir.z) * (toSize.z * 0.5);
      const shieldPos = toCenter.clone().addScaledVector(dir, -(halfWidth + 7));
      const midPoint = fromCenter.clone().lerp(toCenter, 0.5);

      const shieldWidth = 24;
      const shieldHeight = 14;
      const shieldY = shieldHeight * 0.5 + 0.5;

      const hitPos = isBlocked
        ? new THREE.Vector3(shieldPos.x, 6.0, shieldPos.z)
        : toCenter.clone();

      const beamVec = hitPos.clone().sub(fromCenter);
      const beamLen = Math.max(0.5, beamVec.length());
      const beamMid = fromCenter.clone().lerp(hitPos, 0.5);
      this.attackBeam.position.copy(beamMid);
      this.attackBeam.scale.set(isBlocked ? 1 : 1.35, beamLen, isBlocked ? 1 : 1.35);
      this.attackBeam.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        beamVec.clone().normalize()
      );
      this.attackBeam.visible = true;

      if (isBlocked) {
        this.shieldGroup.position.set(shieldPos.x, shieldY, shieldPos.z);
        this.shieldGroup.lookAt(toCenter.x, shieldY, toCenter.z);
        this.shieldPlane.scale.set(shieldWidth, shieldHeight, 1);
        this.shieldWire.scale.set(shieldWidth, shieldHeight, 1);
        this.impactRing.position.set(0, hitPos.y - shieldY, -0.22);
        this.blockedSprite.position.set(0, shieldHeight * 0.5 + 3.2, 0);
        this.shieldGroup.visible = true;
        this.breachGroup.visible = false;
      } else {
        this.shieldGroup.visible = false;
        this.breachGroup.visible = true;
        this.breachSprite.position.set(midPoint.x, shieldY + shieldHeight * 0.5 + 3.2, midPoint.z);
        this.breachTargetRing.position.set(toCenter.x, 0.45, toCenter.z);
      }

      this.dnnAttack.active = true;
      this.dnnAttack.blocked = isBlocked;
      this.dnnAttack.elapsed = 0;
    }

    update(dt, elapsed, snapshot) {
      if (!snapshot) return;

      const isFifo = snapshot.mode === 'FIFO';
      const loadRatio = snapshot.uplinkTotalMbps / Math.max(1, snapshot.capacityMbps);
      const isOverloaded =
        snapshot.uplinkTotalMbps > snapshot.budgetMbps ||
        snapshot.isCongested ||
        snapshot.queues.fifoPct > 45;
      const isWarning = !isOverloaded && loadRatio > 0.72;
      const flash = 0.5 + 0.5 * Math.sin(elapsed * 11);

      if (isOverloaded) {
        this.upfRing.material.color.setHex(0xf43f5e);
        this.upfRing.material.opacity = 0.55 + 0.45 * flash;
        const p = (elapsed * 1.35) % 1;
        const s = 1.0 + 0.55 * p;
        this.upfPulseRing.scale.set(s, s, 1);
        this.upfPulseRing.material.opacity = (1 - p) * 0.78;
      } else if (isWarning) {
        this.upfRing.material.color.setHex(0xf59e0b);
        this.upfRing.material.opacity = 0.75;
        this.upfPulseRing.material.opacity = 0;
      } else {
        this.upfRing.material.color.setHex(0x34d399);
        this.upfRing.material.opacity = 0.65;
        this.upfPulseRing.material.opacity = 0;
      }

      const setBarFill = (bar, pct) => {
        const h = Math.max(0.5, (Math.min(100, pct) / 100) * this.barMaxHeight);
        bar.scale.y = h;
        bar.position.y = this.barBaseY + h * 0.5;
      };

      this.fifoBar.visible = isFifo;
      this.sliceBars.video.visible = !isFifo;
      this.sliceBars.agv.visible = !isFifo;
      this.sliceBars.iot.visible = !isFifo;

      if (isFifo) {
        const visualPct = Math.max(snapshot.queues.fifoPct, loadRatio * 75);
        setBarFill(this.fifoBar, visualPct);
        this.fifoBar.material.color.setHex(isOverloaded ? 0xf43f5e : isWarning ? 0xf59e0b : 0x38bdf8);
      } else {
        setBarFill(
          this.sliceBars.video,
          Math.max(snapshot.queues.videoPct, (snapshot.rVideoMbps / Math.max(1, snapshot.capacityMbps)) * 95)
        );
        setBarFill(this.sliceBars.agv, Math.max(snapshot.queues.agvPct, snapshot.agvD95Ms > 18 ? 70 : 18));
        setBarFill(this.sliceBars.iot, Math.max(snapshot.queues.iotPct, snapshot.sensorWindowSec === 1 ? 85 : 14));
      }

      // Local MEC VLAN label (hidden if Local UPF is off or DNN isolation breached)
      if (this.mecVlanSprite) {
        this.mecVlanSprite.visible = this.localUpfEnabled && snapshot.eAccess === 0;
      }

      // Public MNO Leak warning ring & sprite when Local UPF is turned OFF
      if (this.mnoLeakGroup) {
        this.mnoLeakGroup.visible = !this.localUpfEnabled;
        if (!this.localUpfEnabled) {
          const leakFlash = 0.5 + 0.5 * Math.sin(elapsed * 12);
          this.mnoAlertRing.material.opacity = 0.55 + 0.45 * leakFlash;
          const p = (elapsed * 1.15) % 1;
          const s = 1.0 + 0.48 * p;
          this.mnoPulseRing.scale.set(s, s, 1);
          this.mnoPulseRing.material.opacity = (1 - p) * 0.8;
          this.mnoLeakSprite.material.opacity = 0.8 + 0.2 * leakFlash;
        }
      }

      // Animate CAC ripple
      if (this.cacRippleTimer > 0) {
        this.cacRippleTimer = Math.max(0, this.cacRippleTimer - dt * 1.15);
        const progress = 1 - this.cacRippleTimer;
        const rScale = 1.0 + progress * 2.4;
        this.cacRipple.scale.set(rScale, rScale, 1);
        this.cacRipple.material.opacity = this.cacRippleTimer * 0.85;
      } else {
        this.cacRipple.material.opacity = 0;
      }

      // Animate Cross-DNN attack beam & firewall shield / breach
      if (this.dnnAttack.active) {
        this.dnnAttack.elapsed += dt;
        const t = this.dnnAttack.elapsed;
        const dur = this.dnnAttack.duration;

        if (t >= dur) {
          this.dnnAttack.active = false;
          this.attackBeam.visible = false;
          this.shieldGroup.visible = false;
          this.breachGroup.visible = false;
          this._clearDnnBoxHelpers();
        } else {
          const fadeOut = t > dur - 0.8 ? Math.max(0, (dur - t) / 0.8) : 1.0;
          const beamPulse = 0.65 + 0.35 * Math.sin(t * 28);
          this.attackBeam.material.opacity = fadeOut * beamPulse;

          const ripPhase = (t * 2.2) % 1;
          const ripScale = 0.8 + ripPhase * 3.0;

          if (this.dnnAttack.blocked) {
            this.shieldPlane.material.opacity = fadeOut * (0.28 + 0.14 * Math.sin(t * 14));
            this.shieldWire.material.opacity = fadeOut * 0.85;
            this.blockedSprite.material.opacity = fadeOut;
            this.impactRing.scale.set(ripScale, ripScale, 1);
            this.impactRing.material.opacity = fadeOut * (1 - ripPhase) * 0.95;
          } else {
            this.breachSprite.material.opacity = fadeOut * (0.75 + 0.25 * Math.sin(t * 16));
            this.breachTargetRing.scale.set(ripScale * 1.4, ripScale * 1.4, 1);
            this.breachTargetRing.material.opacity = fadeOut * (1 - ripPhase) * 0.95;
          }
        }
      }
    }

    dispose() {
      this._clearDnnBoxHelpers();
      this.group.traverse((o) => disposeObjectResources(o));
      if (this.group.parent) this.group.parent.remove(this.group);
    }
  }

  // ---------------------------------------------------------------------------
  // 4) Two-way Camera Preset Controller
  // ---------------------------------------------------------------------------

  class CameraPresetController {
    constructor(camera, controls, presets) {
      this.camera = camera;
      this.controls = controls;
      this.presets = presets;

      this.active = false;
      this.elapsed = 0;
      this.duration = 0.8;

      this.startPos = new THREE.Vector3();
      this.endPos = new THREE.Vector3();
      this.startTarget = new THREE.Vector3();
      this.endTarget = new THREE.Vector3();

      this._onUserStart = () => {
        this.active = false;
      };
      if (this.controls) {
        this.controls.addEventListener('start', this._onUserStart);
      }
    }

    cancel() {
      this.active = false;
    }

    goTo(presetName, immediate) {
      const preset = this.presets[presetName];
      if (!preset || !preset.pos || !preset.target) return;

      // Always cancel teammate's built-in fly() first so cameras never fight
      if (typeof P5G.cancelFly === 'function') {
        P5G.cancelFly();
      }

      if (immediate) {
        this.active = false;
        this.camera.position.copy(preset.pos);
        if (this.controls) {
          this.controls.target.copy(preset.target);
          this.controls.update();
        } else {
          this.camera.lookAt(preset.target);
        }
        return;
      }

      this.startPos.copy(this.camera.position);
      this.endPos.copy(preset.pos);
      if (this.controls) {
        this.startTarget.copy(this.controls.target);
      } else {
        this.startTarget.set(0, 0, 0);
      }
      this.endTarget.copy(preset.target);
      this.elapsed = 0;
      this.active = true;
    }

    update(dt) {
      if (!this.active) return;
      this.elapsed += dt;
      const rawT = Math.min(1, this.elapsed / this.duration);
      const ease = 1 - Math.pow(1 - rawT, 3);

      this.camera.position.lerpVectors(this.startPos, this.endPos, ease);
      if (this.controls) {
        this.controls.target.lerpVectors(this.startTarget, this.endTarget, ease);
      } else {
        this.camera.lookAt(this.endTarget);
      }

      if (rawT >= 1) {
        this.active = false;
      }
    }

    dispose() {
      if (this.controls) {
        this.controls.removeEventListener('start', this._onUserStart);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Bootstrap into teammate's live scene (`P5G.onUpdate`, NO second RAF/Renderer)
  // ---------------------------------------------------------------------------

  function initPark5GEffects() {
    const adapter = buildSceneAdapter();
    const engine = new Park5GEngine({ mode: 'PRIORITY', capacityMbps: 80 });
    engine.runBatch(400);

    // Sync initial 3D devices inside Factory_A..D to match engine baseline
    syncDevicesToScene(engine);

    const trafficFlows = new TrafficFlowsEffect(P5G.scene, adapter);
    const agvFleet = new AgvFleetController(adapter);
    const securityAndAlerts = new SecurityAndAlertsEffect(P5G.scene, adapter);
    const cameraCtrl = new CameraPresetController(P5G.camera, P5G.controls, adapter.cameraPresets);

    // Snap initial overview camera
    cameraCtrl.goTo('overview', true);

    let isPaused = false;
    let hudAccumMs = 0;
    let elapsedSeconds = 0;
    let suppressNavCancel = false;
    let lastViewOpen = false;
    let lastViewFactory = null;

    const hudRoot = document.getElementById('hud-root');
    const hud = hudRoot
      ? new Park5GHUD(hudRoot, engine, {
          onSelectCameraPreset: (presetName) => {
            if (presetName === 'agv_focus') {
              suppressNavCancel = true;
              P5G.setOpen(true);
              suppressNavCancel = false;
            }
            cameraCtrl.goTo(presetName, false);
          },
          onTriggerCrossDnn: (fromFactory, toFactory, securityEvent) => {
            securityAndAlerts.triggerCrossDnnBlocked(fromFactory, toFactory, securityEvent);
          },
          onTriggerIotBurst: (isActive) => {
            trafficFlows.triggerIotBurstWave(isActive);
          },
          onModeChange: (mode) => {
            securityAndAlerts.triggerCacPulse(mode === 'FIFO' ? 'REJECT' : 'ACCEPT');
          },
          onCacDecision: (res) => {
            securityAndAlerts.triggerCacPulse(res.decision);
          },
          onConfigChange: () => {
            if (syncDevicesToScene(engine)) {
              agvFleet.rebuild();
            }
          },
          onTogglePause: (paused) => {
            isPaused = paused;
          },
          onToggleLocalUpf: (enabled) => {
            trafficFlows.setLocalUpfEnabled(enabled);
            securityAndAlerts.setLocalUpfEnabled(enabled);
          },
        })
      : null;

    // Two-way sync with teammate's <nav> buttons (via P5G.onViewChange)
    P5G.onViewChange((info) => {
      const openState = !!(info && info.open);
      const factoryState = info ? info.factory : null;

      trafficFlows.setRoofOpen(openState);

      if (!suppressNavCancel) {
        const onlyToggledRoof = factoryState === lastViewFactory && openState !== lastViewOpen;
        if (!onlyToggledRoof) {
          cameraCtrl.cancel();
          if (hud) hud.setActiveCameraPreset(null);
        }
      }

      lastViewOpen = openState;
      lastViewFactory = factoryState;
    });

    // Hook into teammate's single requestAnimationFrame loop
    P5G.onUpdate((deltaSeconds) => {
      const dt = Math.min(0.05, Math.max(0, deltaSeconds || 0));
      elapsedSeconds += dt;

      cameraCtrl.update(dt);

      if (!isPaused) {
        const dtMs = dt * 1000;
        engine.step(dtMs);

        hudAccumMs += dtMs;
        if (hud && hudAccumMs >= 100) {
          hudAccumMs = 0;
          hud.update(engine.getSnapshot());
        }
      }

      const snap = engine.getSnapshot();
      const simDt = isPaused ? 0 : dt;
      trafficFlows.update(simDt, elapsedSeconds, snap);
      agvFleet.update(simDt, elapsedSeconds, snap);
      securityAndAlerts.update(simDt, elapsedSeconds, snap);
    });

    global.Park5GEffectsRuntime = {
      engine,
      hud,
      adapter,
      trafficFlows,
      agvFleet,
      securityAndAlerts,
      cameraCtrl,
    };
  }

  initPark5GEffects();
})(window);
