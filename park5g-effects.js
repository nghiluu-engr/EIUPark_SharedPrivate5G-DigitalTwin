(function () {
  'use strict';

  var P5G = window.Park5G;
  var THREE = window.THREE;
  if (!P5G || !THREE) return;

  var FACTORIES = ['A', 'B', 'C', 'D'];
  var SLICES = ['embb', 'urllc', 'mmtc'];
  var STATE_RANK = { normal: 0, warning: 1, congested: 2 };

  var SLICE_BASE_COLOR = {
    embb: 0x00c8f0,
    urllc: 0xffa01a,
    mmtc: 0x1fd66d
  };

  var STATE_COLOR = {
    normal: 0x14d692,
    warning: 0xf5b700,
    congested: 0xff3333
  };

  var AGV_HALO_COLOR = {
    normal: 0x12d8b4,
    warning: 0xf5b700,
    congested: 0xff2f2f
  };

  /* Exact ground cable coordinates matching index.html */
  var MEC_CABLE_Z_START = -18;
  var MEC_CABLE_Z_END = 18;
  var MEC_CABLE_Y = 0.75;
  var MEC_LANE_X = { embb: -1.2, urllc: 0, mmtc: 1.2 };

  var MNO_CABLE_PTS = [
    new THREE.Vector3(0, 0.7, -18),
    new THREE.Vector3(7, 0.7, -30),
    new THREE.Vector3(7, 0.7, -54),
    new THREE.Vector3(19, 0.7, -54)
  ];

  /* Runtime visual state (controlled ONLY through public API, no network math) */
  var networkState = 'normal';
  var sliceStates = { embb: 'normal', urllc: 'normal', mmtc: 'normal' };
  var mode = 'PRIORITY';
  var localUpf = true;
  var iotBurst = false;
  var dataLabelsVisible = true;

  var elapsed = 0;
  var isOpen = false;
  var tmpVecA = new THREE.Vector3();
  var tmpVecB = new THREE.Vector3();
  var tmpVecC = new THREE.Vector3();
  var tmpVecD = new THREE.Vector3();
  var tmpDir = new THREE.Vector3();
  var upAxis = new THREE.Vector3(0, 1, 0);

  /* Utility helpers */
  function normalizeState(s) {
    return Object.prototype.hasOwnProperty.call(STATE_RANK, s) ? s : 'normal';
  }

  function worstState(a, b) {
    return STATE_RANK[a] >= STATE_RANK[b] ? a : b;
  }

  function effectiveSliceState(slice) {
    return worstState(networkState, sliceStates[slice] || 'normal');
  }

  function colorForSlice(slice) {
    var st = effectiveSliceState(slice);
    if (st === 'congested') {
      return (Math.sin(elapsed * 16) > 0) ? 0xff2b2b : 0xff7043;
    }
    if (st === 'warning') return STATE_COLOR.warning;
    return SLICE_BASE_COLOR[slice];
  }

  function deviceSlice(type) {
    if (type === 'agv') return 'urllc';
    if (type === 'iot') return 'mmtc';
    return 'embb'; /* cam & uav */
  }

  function polylineLengths(pts, closed) {
    var segs = [];
    var total = 0;
    var count = closed ? pts.length : pts.length - 1;
    for (var i = 0; i < count; i++) {
      var a = pts[i];
      var b = pts[(i + 1) % pts.length];
      var len = a.distanceTo(b);
      segs.push(len);
      total += len;
    }
    return { segs: segs, total: total || 1 };
  }

  function samplePolyline(pts, meta, u, closed, outPos, outDir) {
    var d = ((u % 1) + 1) % 1;
    if (!closed && u >= 1) d = 1;
    var dist = d * meta.total;
    var count = closed ? pts.length : pts.length - 1;
    var acc = 0;
    for (var i = 0; i < count; i++) {
      var len = meta.segs[i];
      if (dist <= acc + len || i === count - 1) {
        var t = len > 0 ? (dist - acc) / len : 0;
        var a = pts[i];
        var b = pts[(i + 1) % pts.length];
        outPos.lerpVectors(a, b, t);
        if (outDir) {
          outDir.subVectors(b, a).normalize();
        }
        return;
      }
      acc += len;
    }
  }

  /* Smooth superellipse point inside x in [-9.5, 9.5], z in [-2.5, 6.5] */
  function sampleUavLoop(u, outPos, outDir) {
    var theta = u * Math.PI * 2;
    var ct = Math.cos(theta);
    var st = Math.sin(theta);
    var p = 0.72;
    var rx = 9.5;
    var rz = 4.5;
    var cz = 2.0;

    function coord(t) {
      var c = Math.cos(t);
      var s = Math.sin(t);
      var sx = c < 0 ? -1 : 1;
      var sz = s < 0 ? -1 : 1;
      return {
        x: sx * Math.pow(Math.abs(c), p) * rx,
        z: cz + sz * Math.pow(Math.abs(s), p) * rz
      };
    }

    var cur = coord(theta);
    outPos.set(cur.x, 5.3 + Math.sin(theta * 2) * 0.25, cur.z);
    if (outDir) {
      var nxt = coord(theta + 0.02);
      outDir.set(nxt.x - cur.x, 0, nxt.z - cur.z).normalize();
    }
  }

  function quadBezierPoint(p0, p1, p2, t, out) {
    var it = 1 - t;
    out.set(
      it * it * p0.x + 2 * it * t * p1.x + t * t * p2.x,
      it * it * p0.y + 2 * it * t * p1.y + t * t * p2.y,
      it * it * p0.z + 2 * it * t * p1.z + t * t * p2.z
    );
  }

  function makeTextSprite(text, opts) {
    opts = opts || {};
    var fontSize = opts.fontSize || 34;
    var padX = opts.padX || 20;
    var padY = opts.padY || 12;
    var bg = opts.bg || 'rgba(12, 26, 34, 0.86)';
    var border = opts.border || '#22d3ee';
    var color = opts.color || '#f4fbff';
    var scale = opts.scale || 1;
    var radius = opts.radius || 14;

    var canvas = document.createElement('canvas');
    var ctx = canvas.getContext('2d');
    var font = '700 ' + fontSize + 'px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.font = font;
    var metrics = ctx.measureText(text);
    var w = Math.ceil(metrics.width + padX * 2);
    var h = Math.ceil(fontSize + padY * 2);
    canvas.width = w;
    canvas.height = h;

    ctx.font = font;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';

    var b = 4;
    var rx = b / 2;
    var ry = b / 2;
    var rw = w - b;
    var rh = h - b;
    ctx.beginPath();
    ctx.moveTo(rx + radius, ry);
    ctx.lineTo(rx + rw - radius, ry);
    ctx.quadraticCurveTo(rx + rw, ry, rx + rw, ry + radius);
    ctx.lineTo(rx + rw, ry + rh - radius);
    ctx.quadraticCurveTo(rx + rw, ry + rh, rx + rw - radius, ry + rh);
    ctx.lineTo(rx + radius, ry + rh);
    ctx.quadraticCurveTo(rx, ry + rh, rx, ry + rh - radius);
    ctx.lineTo(rx, ry + radius);
    ctx.quadraticCurveTo(rx, ry, rx + radius, ry);
    ctx.closePath();

    ctx.fillStyle = bg;
    ctx.fill();
    ctx.lineWidth = b;
    ctx.strokeStyle = border;
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.fillText(text, w / 2, h / 2 + 1);

    var tex = new THREE.CanvasTexture(canvas);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;

    var mat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthTest: false,
      depthWrite: false
    });
    var sprite = new THREE.Sprite(mat);
    var aspect = w / h;
    sprite.scale.set(scale * aspect, scale, 1);
    sprite.renderOrder = 20;
    return { sprite: sprite, texture: tex, material: mat };
  }

  function makeShieldTexture() {
    var canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 192;
    var ctx = canvas.getContext('2d');

    var grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
    grad.addColorStop(0, 'rgba(255, 56, 76, 0.34)');
    grad.addColorStop(0.5, 'rgba(255, 92, 64, 0.14)');
    grad.addColorStop(1, 'rgba(255, 56, 76, 0.34)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.strokeStyle = 'rgba(255, 110, 110, 0.55)';
    ctx.lineWidth = 2;
    for (var x = 32; x < canvas.width; x += 32) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, canvas.height);
      ctx.stroke();
    }
    for (var y = 32; y < canvas.height; y += 32) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(canvas.width, y);
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(255, 65, 65, 0.95)';
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, canvas.width - 10, canvas.height - 10);

    var tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  /* Track factory origins and initial open state */
  var factoryMeta = {};
  FACTORIES.forEach(function (k) {
    var root = P5G.get('Factory_' + k);
    var inside = P5G.get('interior_' + k);
    if (!root || !inside) return;
    var x = root.position.x;
    var z = root.position.z;
    var sx = x < 0 ? -1 : 1;
    var sz = z < 0 ? -1 : 1;
    var wifi = k >= 'C';
    factoryMeta[k] = {
      key: k,
      root: root,
      inside: inside,
      x: x,
      z: z,
      sx: sx,
      sz: sz,
      wifi: wifi,
      hx: -sx * 13,
      hz: -sz * 9.8,
      wz: sz * 9.8
    };
  });

  if (factoryMeta.A) {
    isOpen = !!factoryMeta.A.inside.visible;
  }

  /* Cached device presence derived from P5G.getConfig() */
  var sliceActiveInFactory = {};
  var factoryHasAny = {};
  var parkHasSlice = { embb: false, urllc: false, mmtc: false };
  var factoryCounts = {};

  function refreshPresenceCache() {
    var cfg = P5G.getConfig ? P5G.getConfig() : {};
    parkHasSlice.embb = false;
    parkHasSlice.urllc = false;
    parkHasSlice.mmtc = false;
    FACTORIES.forEach(function (k) {
      var c = cfg[k] || { cam: 0, agv: 0, iot: 0, uav: 0 };
      factoryCounts[k] = c;
      var hasEmbb = (c.cam || 0) + (c.uav || 0) > 0;
      var hasUrllc = (c.agv || 0) > 0;
      var hasMmtc = (c.iot || 0) > 0;
      sliceActiveInFactory[k] = { embb: hasEmbb, urllc: hasUrllc, mmtc: hasMmtc };
      factoryHasAny[k] = hasEmbb || hasUrllc || hasMmtc;
      if (hasEmbb) parkHasSlice.embb = true;
      if (hasUrllc) parkHasSlice.urllc = true;
      if (hasMmtc) parkHasSlice.mmtc = true;
    });
  }

  /* =====================================================================
   * A. INTERIOR FACTORY EFFECTS (strictly local to interior_A..D)
   * ===================================================================== */
  var factoryState = {};

  function disposeFactoryResources(k) {
    var st = factoryState[k];
    if (!st) return;

    for (var i = 0; i < st.attached.length; i++) {
      var rec = st.attached[i];
      if (rec.parent && rec.child && rec.child.parent === rec.parent) {
        rec.parent.remove(rec.child);
      }
    }
    if (st.fxGroup && st.fxGroup.parent) {
      st.fxGroup.parent.remove(st.fxGroup);
    }
    for (var g = 0; g < st.geos.length; g++) {
      st.geos[g].dispose();
    }
    for (var m = 0; m < st.mats.length; m++) {
      st.mats[m].dispose();
    }
    for (var t = 0; t < st.texs.length; t++) {
      st.texs[t].dispose();
    }
    delete factoryState[k];
  }

  function rebuildFactory(k) {
    var fm = factoryMeta[k];
    if (!fm) return;
    disposeFactoryResources(k);

    var geos = [];
    var mats = [];
    var texs = [];
    var attached = [];

    function trackGeo(g) { geos.push(g); return g; }
    function trackMat(m) { mats.push(m); return m; }
    function attachTo(parent, child) {
      parent.add(child);
      attached.push({ parent: parent, child: child });
      return child;
    }

    var fxGroup = new THREE.Group();
    fxGroup.name = 'fx_interior_' + k;
    fm.inside.add(fxGroup);

    var uavs = [];
    var agvsLocal = [];
    var cams = [];
    var iots = [];
    var radioRings = [];
    var indoorPackets = [];
    var cablePackets = [];

    /* Gather actual devices in factory k */
    var devs = [];
    for (var di = 0; di < P5G.devices.length; di++) {
      var dv = P5G.devices[di];
      if (dv.factory === k && dv.object) devs.push(dv);
    }

    var uavList = devs.filter(function (d) { return d.type === 'uav'; });
    var agvList = devs.filter(function (d) { return d.type === 'agv'; });
    var camList = devs.filter(function (d) { return d.type === 'cam'; });
    var iotList = devs.filter(function (d) { return d.type === 'iot'; });

    /* Local AGV loop path converted from P5G.paths[k] */
    var worldPath = P5G.paths[k] || [];
    var localLoopPts = worldPath.map(function (pt) {
      return new THREE.Vector3(pt.x - fm.x, 0, pt.z - fm.z);
    });
    var localLoopMeta = localLoopPts.length >= 2 ? polylineLengths(localLoopPts, true) : null;

    /* Shared per-factory geometries (disposed cleanly on rebuild) */
    var bladeGeoA = trackGeo(new THREE.BoxGeometry(0.86, 0.025, 0.08));
    var bladeGeoB = trackGeo(new THREE.BoxGeometry(0.08, 0.025, 0.86));
    var bladeMat = trackMat(new THREE.MeshBasicMaterial({ color: 0xe6f7ff, transparent: true, opacity: 0.9 }));
    var uavConeGeo = trackGeo(new THREE.ConeGeometry(1.55, 4.4, 20, 1, true));
    var uavRingGeo = trackGeo(new THREE.RingGeometry(1.32, 1.56, 24));
    uavRingGeo.rotateX(-Math.PI / 2);

    /* 1. Drones (uav): 4 spinning cross rotor pairs + cyan scan cone + loop flight */
    uavList.forEach(function (dv, idx) {
      var rotors = [];
      var signs = [[-0.8, -0.8], [-0.8, 0.8], [0.8, -0.8], [0.8, 0.8]];
      for (var s = 0; s < signs.length; s++) {
        var rGrp = new THREE.Group();
        rGrp.position.set(signs[s][0], 0.25, signs[s][1]);
        rGrp.add(new THREE.Mesh(bladeGeoA, bladeMat));
        rGrp.add(new THREE.Mesh(bladeGeoB, bladeMat));
        attachTo(dv.object, rGrp);
        rotors.push({ obj: rGrp, dir: ((s === 0 || s === 3) ? 1 : -1) });
      }
      var coneMat = trackMat(new THREE.MeshBasicMaterial({
        color: 0x00d8ff,
        transparent: true,
        opacity: 0.16,
        side: THREE.DoubleSide,
        depthWrite: false
      }));
      var cone = new THREE.Mesh(uavConeGeo, coneMat);
      cone.position.set(0, -2.35, 0);
      attachTo(dv.object, cone);

      var scanRingMat = trackMat(new THREE.MeshBasicMaterial({
        color: 0x22e8ff,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
        depthWrite: false
      }));
      var scanRing = new THREE.Mesh(uavRingGeo, scanRingMat);
      scanRing.position.set(0, -4.5, 0);
      attachTo(dv.object, scanRing);

      var phaseOffset = (k.charCodeAt(0) - 65) * 0.17;
      var u0 = ((idx / Math.max(1, uavList.length)) + phaseOffset) % 1;
      uavs.push({
        dev: dv,
        rotors: rotors,
        coneMat: coneMat,
        scanRingMat: scanRingMat,
        u: u0,
        speed: 0.055
      });
    });

    /* 2. AGVs: follow P5G.paths[k] + halo ring under chassis + beacon dot on top */
    var agvHaloGeo = trackGeo(new THREE.RingGeometry(1.42, 1.76, 28));
    agvHaloGeo.rotateX(-Math.PI / 2);
    var agvBeaconGeo = trackGeo(new THREE.SphereGeometry(0.24, 12, 10));
    var agvStemGeo = trackGeo(new THREE.CylinderGeometry(0.05, 0.05, 0.25, 8));
    var agvStemMat = trackMat(new THREE.MeshBasicMaterial({ color: 0x26343c }));

    agvList.forEach(function (dv, idx) {
      var haloMat = trackMat(new THREE.MeshBasicMaterial({
        color: AGV_HALO_COLOR.normal,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false
      }));
      var halo = new THREE.Mesh(agvHaloGeo, haloMat);
      halo.position.set(0, 0.41, 0);
      attachTo(dv.object, halo);

      var stem = new THREE.Mesh(agvStemGeo, agvStemMat);
      stem.position.set(0, 2.22, 0);
      attachTo(dv.object, stem);

      var beaconMat = trackMat(new THREE.MeshBasicMaterial({
        color: AGV_HALO_COLOR.normal
      }));
      var beacon = new THREE.Mesh(agvBeaconGeo, beaconMat);
      beacon.position.set(0, 2.42, 0);
      attachTo(dv.object, beacon);

      var u0 = idx / Math.max(1, agvList.length);
      agvsLocal.push({
        dev: dv,
        haloMat: haloMat,
        beaconMat: beaconMat,
        halo: halo,
        u: u0,
        speed: 0.085,
        yaw: 0,
        initialized: false,
        stutterPhase: idx * 1.9
      });
    });

    /* 3. Camera AI (cam): oscillating cyan scan cone + blinking LED dot */
    var camConeGeo = trackGeo(new THREE.ConeGeometry(1.2, 2.45, 18, 1, true));
    var camLedGeo = trackGeo(new THREE.SphereGeometry(0.09, 8, 6));

    camList.forEach(function (dv, idx) {
      var pivot = new THREE.Group();
      pivot.position.set(0, -0.42, 0);
      var coneMat = trackMat(new THREE.MeshBasicMaterial({
        color: 0x00d2ff,
        transparent: true,
        opacity: 0.2,
        side: THREE.DoubleSide,
        depthWrite: false
      }));
      var cone = new THREE.Mesh(camConeGeo, coneMat);
      cone.position.set(0, -1.22, 0);
      pivot.add(cone);
      attachTo(dv.object, pivot);

      var ledMat = trackMat(new THREE.MeshBasicMaterial({ color: 0x00f0b5 }));
      var led = new THREE.Mesh(camLedGeo, ledMat);
      led.position.set(0.26, 0.14, 0.43);
      attachTo(dv.object, led);

      cams.push({
        dev: dv,
        pivot: pivot,
        coneMat: coneMat,
        ledMat: ledMat,
        phase: idx * 1.15 + (k.charCodeAt(0) - 65) * 0.7
      });
    });

    /* 4. IoT sensors (iot): expanding green pulse rings around sensor head */
    var iotRingGeo = trackGeo(new THREE.RingGeometry(0.45, 0.56, 22));
    iotRingGeo.rotateX(-Math.PI / 2);

    iotList.forEach(function (dv, idx) {
      var rings = [];
      for (var r = 0; r < 2; r++) {
        var rMat = trackMat(new THREE.MeshBasicMaterial({
          color: 0x20e070,
          transparent: true,
          opacity: 0.65,
          side: THREE.DoubleSide,
          depthWrite: false
        }));
        var ring = new THREE.Mesh(iotRingGeo, rMat);
        ring.position.set(0, 0.02, 0);
        attachTo(dv.object, ring);
        rings.push({
          mesh: ring,
          mat: rMat,
          phase: ((idx * 0.19 + r * 0.5) % 1)
        });
      }
      iots.push({ dev: dv, rings: rings });
    });

    /* 5. Thin radio wave rings around 5G CPE (A, B) or Wi-Fi + 5G Gateway (C, D) */
    var radioRingGeo = trackGeo(new THREE.RingGeometry(0.88, 0.98, 28));
    radioRingGeo.rotateX(-Math.PI / 2);

    function addRadioEmitter(lx, ly, lz, colorHex, maxScale, count) {
      for (var r = 0; r < count; r++) {
        var mat = trackMat(new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: 0.5,
          side: THREE.DoubleSide,
          depthWrite: false
        }));
        var mesh = new THREE.Mesh(radioRingGeo, mat);
        mesh.position.set(lx, ly, lz);
        fxGroup.add(mesh);
        radioRings.push({
          mesh: mesh,
          mat: mat,
          phase: r / count,
          maxScale: maxScale,
          baseColor: colorHex
        });
      }
    }

    var totalDevs = devs.length;
    if (totalDevs > 0) {
      addRadioEmitter(fm.hx, 5.2, fm.hz, 0x22d3ee, 3.2, 2);
      if (fm.wifi) {
        addRadioEmitter(0, 4.85, fm.wz, 0x22e0c8, 2.8, 2);
      }
    }

    /* B.1 Intra-factory packets (strictly inside interior_k, zero static lines) */
    var pktGeo = trackGeo(new THREE.SphereGeometry(0.22, 8, 6));
    var targetPos = fm.wifi
      ? new THREE.Vector3(0, 4.3, fm.wz)
      : new THREE.Vector3(fm.hx, 4.5, fm.hz);

    var pktCountPerDev = 1;
    devs.forEach(function (dv, idx) {
      var sl = deviceSlice(dv.type);
      var count = dv.type === 'iot' ? 2 : pktCountPerDev;
      for (var p = 0; p < count; p++) {
        var mat = trackMat(new THREE.MeshBasicMaterial({ color: SLICE_BASE_COLOR[sl] }));
        var mesh = new THREE.Mesh(pktGeo, mat);
        fxGroup.add(mesh);
        indoorPackets.push({
          mesh: mesh,
          mat: mat,
          dev: dv,
          slice: sl,
          target: targetPos,
          t: ((idx * 0.27 + p * 0.5) % 1),
          speed: dv.type === 'agv' ? 0.55 : (dv.type === 'iot' ? 0.42 : 0.62),
          arcHeight: dv.type === 'iot' ? 2.4 : (dv.type === 'uav' ? 1.6 : 2.6),
          burstOnly: (dv.type === 'iot' && p > 0)
        });
      }
    });

    /* C, D extra wired floor cable packets: (0,0.4,wz) -> (hx,0.4,wz) -> (hx,0.4,hz) -> (hx,4.5,hz) */
    var localCableMeta = null;
    var localCablePts = null;
    if (fm.wifi && totalDevs > 0) {
      localCablePts = [
        new THREE.Vector3(0, 4.3, fm.wz),
        new THREE.Vector3(0, 0.52, fm.wz),
        new THREE.Vector3(fm.hx, 0.52, fm.wz),
        new THREE.Vector3(fm.hx, 0.52, fm.hz),
        new THREE.Vector3(fm.hx, 4.5, fm.hz)
      ];
      localCableMeta = polylineLengths(localCablePts, false);
      var activeSlices = SLICES.filter(function (sl) {
        return devs.some(function (d) { return deviceSlice(d.type) === sl; });
      });
      var numCablePkts = Math.min(12, Math.max(4, activeSlices.length * 3));
      for (var cp = 0; cp < numCablePkts; cp++) {
        var slc = activeSlices[cp % activeSlices.length];
        var cMat = trackMat(new THREE.MeshBasicMaterial({ color: SLICE_BASE_COLOR[slc] }));
        var cMesh = new THREE.Mesh(pktGeo, cMat);
        cMesh.scale.setScalar(0.95);
        fxGroup.add(cMesh);
        cablePackets.push({
          mesh: cMesh,
          mat: cMat,
          slice: slc,
          t: cp / numCablePkts,
          speed: 0.34
        });
      }
    }

    factoryState[k] = {
      fxGroup: fxGroup,
      geos: geos,
      mats: mats,
      texs: texs,
      attached: attached,
      uavs: uavs,
      agvs: agvsLocal,
      cams: cams,
      iots: iots,
      radioRings: radioRings,
      indoorPackets: indoorPackets,
      cablePackets: cablePackets,
      localCablePts: localCablePts,
      localCableMeta: localCableMeta,
      localLoopPts: localLoopPts,
      localLoopMeta: localLoopMeta
    };
  }

  /* =====================================================================
   * B. WORLD-SPACE EFFECTS (wireless arcs -> gNB, ground cables, MEC, MNO, Cross-DNN)
   * ===================================================================== */
  var fxWorld = new THREE.Group();
  fxWorld.name = 'fx_world';
  P5G.scene.add(fxWorld);

  var worldPktGeo = new THREE.SphereGeometry(0.42, 10, 8);
  var worldPktSmallGeo = new THREE.SphereGeometry(0.32, 8, 6);
  var worldRingGeo = new THREE.RingGeometry(0.85, 1.0, 40);
  worldRingGeo.rotateX(-Math.PI / 2);

  /* gNB radio wave rings at anchors.gNB (0, 23.5, -18) */
  var gnbAnchor = P5G.anchors.gNB || new THREE.Vector3(0, 23.5, -18);
  var gnbRings = [];
  for (var gr = 0; gr < 3; gr++) {
    var grMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    var grMesh = new THREE.Mesh(worldRingGeo, grMat);
    grMesh.position.copy(gnbAnchor);
    fxWorld.add(grMesh);
    gnbRings.push({ mesh: grMesh, mat: grMat, phase: gr / 3 });
  }

  /* Wireless arcs from CPE/Gateway -> gNB (NO static lines!) */
  var wirelessPackets = {};
  var dataLabels = {};
  var dataLabelPackets = {};
  var wirelessCtrlOffset = {
    A: new THREE.Vector3(-4, 15, 0),
    B: new THREE.Vector3(4, 15, 0),
    C: new THREE.Vector3(-6, 17, 0),
    D: new THREE.Vector3(6, 17, 0)
  };
  var dataLabelBorder = {
    A: '#22d3ee',
    B: '#f59e0b',
    C: '#10b981',
    D: '#e879f9'
  };

  FACTORIES.forEach(function (k) {
    var pool = [];
    for (var i = 0; i < 18; i++) {
      var mat = new THREE.MeshBasicMaterial({ color: 0x00c8f0 });
      var mesh = new THREE.Mesh(worldPktGeo, mat);
      mesh.visible = false;
      fxWorld.add(mesh);
      pool.push({
        mesh: mesh,
        mat: mat,
        slice: 'embb',
        t: i / 18,
        speed: 0.28 + (i % 3) * 0.04,
        active: false,
        burstOnly: false
      });
    }
    wirelessPackets[k] = pool;

    var lbl = makeTextSprite('Data ' + k, {
      fontSize: 30,
      padX: 16,
      padY: 9,
      border: dataLabelBorder[k],
      bg: 'rgba(10, 22, 30, 0.88)',
      color: '#ffffff',
      scale: 2.35
    });
    lbl.sprite.visible = false;
    fxWorld.add(lbl.sprite);
    dataLabels[k] = lbl;
    dataLabelPackets[k] = { t: 0.22 + (k.charCodeAt(0) - 65) * 0.19, speed: 0.22 };
  });

  function rebuildWirelessAssignments() {
    FACTORIES.forEach(function (k) {
      var pool = wirelessPackets[k];
      var activeSlices = SLICES.filter(function (sl) {
        return sliceActiveInFactory[k] && sliceActiveInFactory[k][sl];
      });
      if (activeSlices.length === 0) {
        pool.forEach(function (p) {
          p.active = false;
          p.mesh.visible = false;
        });
        dataLabels[k].sprite.visible = false;
        return;
      }
      /* Allocate up to 4 normal particles per active slice + extra burst-only mMTC particles */
      var slotCount = Math.min(pool.length, activeSlices.length * 4);
      var hasMmtc = activeSlices.indexOf('mmtc') !== -1;
      for (var i = 0; i < pool.length; i++) {
        var p = pool[i];
        if (i < slotCount) {
          p.active = true;
          p.burstOnly = false;
          p.slice = activeSlices[i % activeSlices.length];
          p.t = i / slotCount;
        } else if (hasMmtc && i < slotCount + 6) {
          p.active = true;
          p.burstOnly = true;
          p.slice = 'mmtc';
          p.t = (i - slotCount) / 6;
        } else {
          p.active = false;
          p.burstOnly = false;
          p.mesh.visible = false;
        }
      }
    });
  }

  function getFactoryUplinkAnchor(k) {
    var fm = factoryMeta[k];
    if (!fm) return null;
    var key = k + (fm.wifi ? '.gateway' : '.cpe');
    return P5G.anchors[key] || null;
  }

  /* B.3 gNB -> Local MEC ground cable streams (orange cable [0,0.3,-18] -> [0,0.3,18]) */
  var mecStreams = { embb: [], urllc: [], mmtc: [] };
  SLICES.forEach(function (sl) {
    var count = sl === 'mmtc' ? 14 : 8;
    for (var i = 0; i < count; i++) {
      var mat = new THREE.MeshBasicMaterial({ color: SLICE_BASE_COLOR[sl] });
      var mesh = new THREE.Mesh(worldPktSmallGeo, mat);
      mesh.visible = false;
      fxWorld.add(mesh);
      mecStreams[sl].push({
        mesh: mesh,
        mat: mat,
        t: i / count,
        speed: sl === 'urllc' ? 0.36 : (sl === 'embb' ? 0.30 : 0.24),
        burstOnly: (sl === 'mmtc' && i >= 7)
      });
    }
  });

  var fifoStream = [];
  for (var fi = 0; fi < 14; fi++) {
    var fMat = new THREE.MeshBasicMaterial({ color: 0xff4526 });
    var fMesh = new THREE.Mesh(worldPktSmallGeo, fMat);
    fMesh.scale.setScalar(1.15);
    fMesh.visible = false;
    fxWorld.add(fMesh);
    fifoStream.push({
      mesh: fMesh,
      mat: fMat,
      t: fi / 14,
      speed: 0.20
    });
  }

  /* Local MEC base halo ring, 3 slice load columns, and VLAN LOCKED sprite */
  var mecHaloMat = new THREE.MeshBasicMaterial({
    color: STATE_COLOR.normal,
    transparent: true,
    opacity: 0.72,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  var mecHalo = new THREE.Mesh(worldRingGeo, mecHaloMat);
  mecHalo.position.set(0, 0.35, 18);
  mecHalo.scale.set(7.6, 1, 6.2);
  fxWorld.add(mecHalo);

  var mecBarGeo = new THREE.BoxGeometry(1.1, 1, 1.1);
  var mecBars = {};
  var mecBarOffset = { embb: -2.4, urllc: 0, mmtc: 2.4 };
  SLICES.forEach(function (sl) {
    var bMat = new THREE.MeshBasicMaterial({
      color: SLICE_BASE_COLOR[sl],
      transparent: true,
      opacity: 0.9
    });
    var bMesh = new THREE.Mesh(mecBarGeo, bMat);
    bMesh.position.set(mecBarOffset[sl], 5.0, 18 + 2.2);
    fxWorld.add(bMesh);
    mecBars[sl] = { mesh: bMesh, mat: bMat };
  });

  var mecLabel = makeTextSprite('Server A|B|C|D · VLAN LOCKED', {
    fontSize: 30,
    padX: 18,
    padY: 10,
    border: '#14d692',
    bg: 'rgba(10, 28, 28, 0.90)',
    color: '#eafff7',
    scale: 2.15
  });
  mecLabel.sprite.position.set(0, 1.8, 25.4);
  fxWorld.add(mecLabel.sprite);

  /* B.4 gNB -> MNO purple cable leak particles (setLocalUpf(false)) */
  var mnoCableMeta = polylineLengths(MNO_CABLE_PTS, false);
  var mnoLeakStream = [];
  for (var mi = 0; mi < 16; mi++) {
    var mMat = new THREE.MeshBasicMaterial({ color: 0xff3b1f });
    var mMesh = new THREE.Mesh(worldPktGeo, mMat);
    mMesh.scale.setScalar(0.9);
    mMesh.visible = false;
    fxWorld.add(mMesh);
    mnoLeakStream.push({
      mesh: mMesh,
      mat: mMat,
      t: mi / 16,
      speed: 0.24
    });
  }

  var mnoHaloMat = new THREE.MeshBasicMaterial({
    color: 0xff2e2e,
    transparent: true,
    opacity: 0.8,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  var mnoHalo = new THREE.Mesh(worldRingGeo, mnoHaloMat);
  mnoHalo.position.set(27, 0.35, -54);
  mnoHalo.scale.set(9.8, 1, 6.8);
  mnoHalo.visible = false;
  fxWorld.add(mnoHalo);

  var mnoLeakLabel = makeTextSprite('PUBLIC LEAK! Data → MNO', {
    fontSize: 30,
    padX: 18,
    padY: 10,
    border: '#ff3b3b',
    bg: 'rgba(42, 10, 10, 0.94)',
    color: '#ffecec',
    scale: 2.35
  });
  mnoLeakLabel.sprite.position.set(27, 2.2, -43.5);
  mnoLeakLabel.sprite.renderOrder = 30;
  mnoLeakLabel.sprite.visible = false;
  fxWorld.add(mnoLeakLabel.sprite);

  /* B.5 Cross-DNN laser & VLAN firewall shield rig */
  var crossGroup = new THREE.Group();
  crossGroup.name = 'fx_cross_dnn';
  crossGroup.visible = false;
  fxWorld.add(crossGroup);

  var beamCoreGeo = new THREE.CylinderGeometry(0.18, 0.18, 1, 10);
  var beamGlowGeo = new THREE.CylinderGeometry(0.45, 0.45, 1, 10);
  var beamCoreMat = new THREE.MeshBasicMaterial({ color: 0xff3b3b });
  var beamGlowMat = new THREE.MeshBasicMaterial({
    color: 0xff1e1e,
    transparent: true,
    opacity: 0.36,
    depthWrite: false
  });
  var beamCore = new THREE.Mesh(beamCoreGeo, beamCoreMat);
  var beamGlow = new THREE.Mesh(beamGlowGeo, beamGlowMat);
  crossGroup.add(beamCore);
  crossGroup.add(beamGlow);

  var shieldTex = makeShieldTexture();
  var shieldGeo = new THREE.PlaneGeometry(7.6, 5.4);
  var shieldMat = new THREE.MeshBasicMaterial({
    map: shieldTex,
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  var shieldMesh = new THREE.Mesh(shieldGeo, shieldMat);
  crossGroup.add(shieldMesh);

  var impactRingGeo = new THREE.RingGeometry(0.55, 0.85, 28);
  var impactRingMat = new THREE.MeshBasicMaterial({
    color: 0xff4040,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  var impactRing = new THREE.Mesh(impactRingGeo, impactRingMat);
  crossGroup.add(impactRing);

  var breachRingMat = new THREE.MeshBasicMaterial({
    color: 0xff2222,
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  var breachRing = new THREE.Mesh(worldRingGeo, breachRingMat);
  crossGroup.add(breachRing);

  var blockedLabel = makeTextSprite('BLOCKED (VLAN)', {
    fontSize: 32,
    padX: 18,
    padY: 10,
    border: '#ff4242',
    bg: 'rgba(38, 10, 14, 0.94)',
    color: '#ffe5e5',
    scale: 2.55
  });
  blockedLabel.sprite.renderOrder = 30;
  crossGroup.add(blockedLabel.sprite);

  var breachLabel = makeTextSprite('BREACH!', {
    fontSize: 34,
    padX: 20,
    padY: 10,
    border: '#ff1f1f',
    bg: 'rgba(56, 8, 8, 0.94)',
    color: '#ffdddd',
    scale: 2.75
  });
  breachLabel.sprite.renderOrder = 30;
  crossGroup.add(breachLabel.sprite);

  var crossState = {
    active: false,
    from: null,
    to: null,
    blocked: true,
    remaining: 0,
    elapsed: 0
  };

  function updateCrossDnnVisual(dt) {
    if (!crossState.active) return;
    crossState.remaining -= dt;
    crossState.elapsed += dt;
    if (crossState.remaining <= 0) {
      crossState.active = false;
      crossGroup.visible = false;
      return;
    }

    var fromAnchor = getFactoryUplinkAnchor(crossState.from);
    var toAnchor = getFactoryUplinkAnchor(crossState.to);
    if (!fromAnchor || !toAnchor) {
      crossState.active = false;
      crossGroup.visible = false;
      return;
    }

    var beamY = isOpen ? 5.2 : 9.1;
    tmpVecA.set(fromAnchor.x, beamY, fromAnchor.z);
    tmpVecB.set(toAnchor.x, beamY, toAnchor.z);
    tmpDir.subVectors(tmpVecB, tmpVecA);
    var fullLen = tmpDir.length();
    if (fullLen < 0.1) return;
    tmpDir.divideScalar(fullLen);

    var endPt;
    if (crossState.blocked) {
      /* Firewall shield stands near the destination factory border, clear of gNB */
      var shieldOffset = Math.min(5.8, fullLen * 0.25);
      tmpVecC.copy(tmpVecB).addScaledVector(tmpDir, -shieldOffset);
      endPt = tmpVecC;
    } else {
      endPt = tmpVecB;
    }

    var beamLen = tmpVecA.distanceTo(endPt);
    tmpVecD.addVectors(tmpVecA, endPt).multiplyScalar(0.5);

    beamCore.position.copy(tmpVecD);
    beamCore.scale.set(1, beamLen, 1);
    beamCore.quaternion.setFromUnitVectors(upAxis, tmpDir);

    beamGlow.position.copy(tmpVecD);
    var glowPulse = 0.85 + Math.sin(crossState.elapsed * 22) * 0.35;
    beamGlow.scale.set(glowPulse, beamLen, glowPulse);
    beamGlow.quaternion.copy(beamCore.quaternion);

    var flash = Math.sin(crossState.elapsed * 26) > 0;
    beamCoreMat.color.setHex(flash ? 0xff4b4b : 0xff1616);

    var fadeOut = crossState.remaining < 0.6 ? (crossState.remaining / 0.6) : 1;
    beamGlowMat.opacity = 0.38 * fadeOut;

    if (crossState.blocked) {
      shieldMesh.visible = true;
      shieldMesh.position.copy(endPt);
      shieldMesh.lookAt(tmpVecA);
      shieldMat.opacity = (0.78 + Math.sin(crossState.elapsed * 14) * 0.16) * fadeOut;

      impactRing.visible = true;
      impactRing.position.copy(endPt).addScaledVector(tmpDir, -0.2);
      impactRing.lookAt(tmpVecA);
      var impPhase = (crossState.elapsed * 2.2) % 1;
      impactRing.scale.setScalar(0.6 + impPhase * 2.8);
      impactRingMat.opacity = (1 - impPhase) * 0.95 * fadeOut;

      breachRing.visible = false;
      breachLabel.sprite.visible = false;

      blockedLabel.sprite.visible = true;
      blockedLabel.sprite.position.set(endPt.x, endPt.y + 4.0, endPt.z);
    } else {
      shieldMesh.visible = false;
      impactRing.visible = false;
      blockedLabel.sprite.visible = false;

      var toMeta = factoryMeta[crossState.to];
      breachRing.visible = true;
      breachRing.position.set(toMeta.x, 0.45, toMeta.z);
      var bPhase = (crossState.elapsed * 1.6) % 1;
      breachRing.scale.setScalar(4 + bPhase * 15);
      breachRingMat.opacity = (1 - bPhase) * 0.9 * fadeOut;

      breachLabel.sprite.visible = true;
      breachLabel.sprite.position.set(toMeta.x, isOpen ? 9.5 : 13.5, toMeta.z);
    }
  }

  /* =====================================================================
   * MAIN UPDATE LOOP (piggybacks on P5G.onUpdate — no extra rAF!)
   * ===================================================================== */
  function lerpAngle(a, b, alpha) {
    var diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
    if (diff < -Math.PI) diff += Math.PI * 2;
    return a + diff * alpha;
  }

  function update(rawDt) {
    var dt = Math.min(Math.max(rawDt || 0, 0), 0.1);
    elapsed += dt;

    var embbState = effectiveSliceState('embb');
    var urllcState = effectiveSliceState('urllc');
    var mmtcState = effectiveSliceState('mmtc');

    var embbColor = colorForSlice('embb');
    var urllcColor = colorForSlice('urllc');
    var mmtcColor = colorForSlice('mmtc');
    var iotSpeedMul = iotBurst ? 2.4 : 1.0;

    /* 1. Update interior effects for each factory */
    FACTORIES.forEach(function (k) {
      var st = factoryState[k];
      var fm = factoryMeta[k];
      if (!st || !fm) return;

      /* Drones: keep moving smoothly even while roof opens/closes so transitions feel alive */
      for (var ui = 0; ui < st.uavs.length; ui++) {
        var u = st.uavs[ui];
        u.u = (u.u + dt * u.speed) % 1;
        sampleUavLoop(u.u, tmpVecA, tmpDir);
        u.dev.object.position.copy(tmpVecA);
        u.dev.object.rotation.y = Math.atan2(-tmpDir.z, tmpDir.x);

        for (var ri = 0; ri < u.rotors.length; ri++) {
          u.rotors[ri].obj.rotation.y += dt * 30 * u.rotors[ri].dir;
        }
        u.coneMat.color.setHex(embbState === 'normal' ? 0x00d8ff : embbColor);
        u.scanRingMat.color.setHex(embbState === 'normal' ? 0x22e8ff : embbColor);
        u.coneMat.opacity = 0.13 + Math.sin(elapsed * 4 + ui) * 0.04;
      }

      /* AGVs: follow local path converted from P5G.paths[k] */
      if (st.localLoopMeta) {
        var agvSpeedMul = urllcState === 'warning' ? 0.62 : (urllcState === 'congested' ? 0.25 : 1.0);
        var haloCol = urllcState === 'congested'
          ? (Math.sin(elapsed * 16) > 0 ? 0xff2222 : 0x551111)
          : AGV_HALO_COLOR[urllcState];

        for (var ai = 0; ai < st.agvs.length; ai++) {
          var ag = st.agvs[ai];
          var moveMul = agvSpeedMul;
          if (urllcState === 'congested') {
            /* Visible stop-and-go stutter when congested */
            moveMul = Math.sin(elapsed * 6.5 + ag.stutterPhase) > 0.15 ? 0.7 : 0.0;
          }
          ag.u = (ag.u + dt * ag.speed * moveMul) % 1;
          samplePolyline(st.localLoopPts, st.localLoopMeta, ag.u, true, tmpVecA, tmpDir);
          ag.dev.object.position.set(tmpVecA.x, 0, tmpVecA.z);

          var targetYaw = Math.atan2(-tmpDir.z, tmpDir.x);
          if (!ag.initialized) {
            ag.yaw = targetYaw;
            ag.initialized = true;
          } else {
            ag.yaw = lerpAngle(ag.yaw, targetYaw, Math.min(1, dt * 10));
          }
          ag.dev.object.rotation.y = ag.yaw;

          ag.haloMat.color.setHex(haloCol);
          ag.beaconMat.color.setHex(haloCol);
          ag.haloMat.opacity = urllcState === 'congested'
            ? (Math.sin(elapsed * 16) > 0 ? 0.92 : 0.25)
            : 0.72;
        }
      }

      /* Remaining interior visuals only need full updates while roof is open */
      if (!isOpen) return;

      /* Camera AI scanning cone swing + blinking LED */
      for (var ci = 0; ci < st.cams.length; ci++) {
        var cm = st.cams[ci];
        cm.pivot.rotation.z = Math.sin(elapsed * 1.45 + cm.phase) * 0.24;
        cm.pivot.rotation.x = Math.cos(elapsed * 0.95 + cm.phase) * 0.09;
        cm.coneMat.color.setHex(embbState === 'normal' ? 0x00d2ff : embbColor);
        var blink = Math.sin(elapsed * (embbState === 'congested' ? 14 : 5) + cm.phase) > -0.2;
        cm.ledMat.color.setHex(blink ? (embbState === 'normal' ? 0x10f0a0 : embbColor) : 0x102830);
      }

      /* IoT pulse rings */
      var iotRingSpeed = 0.55 * iotSpeedMul;
      for (var ii = 0; ii < st.iots.length; ii++) {
        var io = st.iots[ii];
        for (var ir = 0; ir < io.rings.length; ir++) {
          var rg = io.rings[ir];
          rg.phase = (rg.phase + dt * iotRingSpeed) % 1;
          var sc = 0.9 + rg.phase * (iotBurst ? 3.4 : 2.3);
          rg.mesh.scale.set(sc, 1, sc);
          rg.mat.color.setHex(mmtcState === 'normal' ? 0x20e070 : mmtcColor);
          rg.mat.opacity = (1 - rg.phase) * (iotBurst ? 0.85 : 0.62);
        }
      }

      /* Thin radio wave rings at CPE / Wi-Fi / Gateway */
      var radioCol = networkState === 'congested'
        ? (Math.sin(elapsed * 16) > 0 ? 0xff3030 : 0xff7744)
        : (networkState === 'warning' ? STATE_COLOR.warning : null);

      for (var rr = 0; rr < st.radioRings.length; rr++) {
        var rrg = st.radioRings[rr];
        rrg.phase = (rrg.phase + dt * 0.65) % 1;
        var rScale = 0.6 + rrg.phase * rrg.maxScale;
        rrg.mesh.scale.set(rScale, 1, rScale);
        rrg.mat.color.setHex(radioCol !== null ? radioCol : rrg.baseColor);
        rrg.mat.opacity = (1 - rrg.phase) * 0.52;
      }

      /* Intra-factory packets: device -> CPE (A,B) or device -> Wi-Fi (C,D) */
      for (var pi = 0; pi < st.indoorPackets.length; pi++) {
        var pk = st.indoorPackets[pi];
        if (pk.burstOnly && !iotBurst) {
          pk.mesh.visible = false;
          continue;
        }
        pk.mesh.visible = true;
        var spdMul = pk.slice === 'mmtc' ? iotSpeedMul : 1.0;
        if (effectiveSliceState(pk.slice) === 'congested') spdMul *= 0.45;
        pk.t = (pk.t + dt * pk.speed * spdMul) % 1;

        var pos = pk.dev.object.position;
        tmpVecA.set(pos.x, pk.dev.type === 'agv' ? 1.85 : pos.y, pos.z);
        tmpVecB.copy(pk.target);
        tmpVecC.lerpVectors(tmpVecA, tmpVecB, 0.5);
        tmpVecC.y += pk.arcHeight;
        quadBezierPoint(tmpVecA, tmpVecC, tmpVecB, pk.t, tmpVecD);
        pk.mesh.position.copy(tmpVecD);

        var pCol = pk.slice === 'embb' ? embbColor : (pk.slice === 'urllc' ? urllcColor : mmtcColor);
        pk.mat.color.setHex(pCol);
        var pScale = (pk.slice === 'mmtc' && iotBurst) ? 1.35 : 1.0;
        pk.mesh.scale.setScalar(pScale);
      }

      /* C, D wired floor cable packets: Wi-Fi -> floor cable -> Gateway */
      if (st.localCableMeta) {
        for (var cpi = 0; cpi < st.cablePackets.length; cpi++) {
          var cpk = st.cablePackets[cpi];
          var cMul = cpk.slice === 'mmtc' ? iotSpeedMul : 1.0;
          if (effectiveSliceState(cpk.slice) === 'congested') cMul *= 0.5;
          cpk.t = (cpk.t + dt * cpk.speed * cMul) % 1;
          samplePolyline(st.localCablePts, st.localCableMeta, cpk.t, false, tmpVecA);
          cpk.mesh.position.copy(tmpVecA);
          cpk.mat.color.setHex(
            cpk.slice === 'embb' ? embbColor : (cpk.slice === 'urllc' ? urllcColor : mmtcColor)
          );
        }
      }
    });

    /* 2. gNB emission rings */
    var gnbCol = networkState === 'congested'
      ? (Math.sin(elapsed * 16) > 0 ? 0xff2b2b : 0xff6b45)
      : (networkState === 'warning' ? STATE_COLOR.warning : 0x22d3ee);
    for (var gi = 0; gi < gnbRings.length; gi++) {
      var g = gnbRings[gi];
      g.phase = (g.phase + dt * (networkState === 'congested' ? 0.95 : 0.55)) % 1;
      var gs = 1.4 + g.phase * 7.5;
      g.mesh.scale.set(gs, 1, gs);
      g.mat.color.setHex(gnbCol);
      g.mat.opacity = (1 - g.phase) * (networkState === 'congested' ? 0.85 : 0.55);
    }

    /* 3. Wireless uplink packets: CPE/Gateway -> gNB + Data A..D sprites */
    FACTORIES.forEach(function (k) {
      var upAnchor = getFactoryUplinkAnchor(k);
      var lbl = dataLabels[k];
      var hasAny = !!factoryHasAny[k];
      if (!upAnchor || !hasAny) {
        lbl.sprite.visible = false;
        return;
      }

      var ctrl = wirelessCtrlOffset[k];
      tmpVecA.copy(upAnchor);
      tmpVecB.copy(gnbAnchor);
      tmpVecC.lerpVectors(tmpVecA, tmpVecB, 0.5).add(ctrl);

      var pool = wirelessPackets[k];
      for (var wi = 0; wi < pool.length; wi++) {
        var wp = pool[wi];
        if (!wp.active || (wp.burstOnly && !iotBurst)) {
          wp.mesh.visible = false;
          continue;
        }
        wp.mesh.visible = true;
        var wMul = wp.slice === 'mmtc' ? iotSpeedMul : 1.0;
        if (effectiveSliceState(wp.slice) === 'congested') wMul *= 0.5;
        wp.t = (wp.t + dt * wp.speed * wMul) % 1;
        quadBezierPoint(tmpVecA, tmpVecC, tmpVecB, wp.t, tmpVecD);
        wp.mesh.position.copy(tmpVecD);

        var wCol = wp.slice === 'embb' ? embbColor : (wp.slice === 'urllc' ? urllcColor : mmtcColor);
        wp.mat.color.setHex(wCol);
        wp.mesh.scale.setScalar((wp.slice === 'mmtc' && iotBurst) ? 1.45 : 1.0);
      }

      if (dataLabelsVisible) {
        var lp = dataLabelPackets[k];
        lp.t = (lp.t + dt * lp.speed) % 1;
        quadBezierPoint(tmpVecA, tmpVecC, tmpVecB, lp.t, tmpVecD);
        lbl.sprite.position.set(tmpVecD.x, tmpVecD.y + 1.85, tmpVecD.z);
        lbl.sprite.visible = true;
      } else {
        lbl.sprite.visible = false;
      }
    });

    /* 4. Ground cable streams: gNB -> Local MEC OR leak to MNO */
    var anyParkActive = parkHasSlice.embb || parkHasSlice.urllc || parkHasSlice.mmtc;
    var mecFlashRed = networkState === 'congested' && Math.sin(elapsed * 16) > 0;

    if (localUpf) {
      /* Hide MNO leak visuals */
      for (var mli = 0; mli < mnoLeakStream.length; mli++) mnoLeakStream[mli].mesh.visible = false;
      mnoHalo.visible = false;
      mnoLeakLabel.sprite.visible = false;

      mecLabel.sprite.visible = true;
      mecHaloMat.color.setHex(
        networkState === 'congested' ? (mecFlashRed ? 0xff2b2b : 0x771414) : STATE_COLOR[networkState]
      );
      mecHaloMat.opacity = networkState === 'congested'
        ? (mecFlashRed ? 0.92 : 0.35)
        : 0.72 + Math.sin(elapsed * 3) * 0.1;

      if (mode === 'PRIORITY') {
        for (var fsi = 0; fsi < fifoStream.length; fsi++) fifoStream[fsi].mesh.visible = false;

        SLICES.forEach(function (sl) {
          var lane = mecStreams[sl];
          var active = parkHasSlice[sl];
          var stColor = sl === 'embb' ? embbColor : (sl === 'urllc' ? urllcColor : mmtcColor);
          var slState = effectiveSliceState(sl);
          var sMul = sl === 'mmtc' ? iotSpeedMul : 1.0;
          if (slState === 'congested') sMul *= 0.48;
          else if (slState === 'warning') sMul *= 0.72;

          for (var i = 0; i < lane.length; i++) {
            var pkt = lane[i];
            var showPkt = active && (!pkt.burstOnly || iotBurst);
            pkt.mesh.visible = showPkt;
            if (!showPkt) continue;
            pkt.t = (pkt.t + dt * pkt.speed * sMul) % 1;
            var z = MEC_CABLE_Z_START + pkt.t * (MEC_CABLE_Z_END - MEC_CABLE_Z_START);
            pkt.mesh.position.set(MEC_LANE_X[sl], MEC_CABLE_Y, z);
            pkt.mat.color.setHex(stColor);
            pkt.mesh.scale.setScalar((sl === 'mmtc' && iotBurst) ? 1.45 : 1.0);
          }
        });
      } else {
        /* FIFO mode: single shared red/orange stream down the center of the orange cable */
        SLICES.forEach(function (sl) {
          var lane = mecStreams[sl];
          for (var i = 0; i < lane.length; i++) lane[i].mesh.visible = false;
        });

        var fifoCol = Math.sin(elapsed * 10) > 0 ? 0xff4522 : 0xff7b1f;
        for (var q = 0; q < fifoStream.length; q++) {
          var fp = fifoStream[q];
          fp.mesh.visible = anyParkActive;
          if (!anyParkActive) continue;
          fp.t = (fp.t + dt * fp.speed * (iotBurst ? 1.35 : 1.0)) % 1;
          var fz = MEC_CABLE_Z_START + fp.t * (MEC_CABLE_Z_END - MEC_CABLE_Z_START);
          fp.mesh.position.set(0, MEC_CABLE_Y, fz);
          fp.mat.color.setHex(fifoCol);
        }
      }

      /* 3 slice load indicator columns on Local MEC roof */
      SLICES.forEach(function (sl) {
        var bar = mecBars[sl];
        var slState = effectiveSliceState(sl);
        var active = parkHasSlice[sl];
        if (!active) {
          bar.mesh.scale.set(1, 0.12, 1);
          bar.mesh.position.y = 4.56;
          bar.mat.color.setHex(0x3a4d54);
          bar.mat.opacity = 0.35;
          return;
        }
        var baseH = slState === 'congested' ? 2.8 : (slState === 'warning' ? 1.9 : 1.15);
        if (sl === 'mmtc' && iotBurst) baseH = Math.min(3.1, baseH + 1.0);
        var h = Math.max(0.25, baseH + Math.sin(elapsed * (slState === 'congested' ? 10 : 3.2) + mecBarOffset[sl]) * 0.25);
        bar.mesh.scale.set(1, h, 1);
        bar.mesh.position.y = 4.5 + h / 2;
        bar.mat.color.setHex(sl === 'embb' ? embbColor : (sl === 'urllc' ? urllcColor : mmtcColor));
        bar.mat.opacity = 0.92;
      });
    } else {
      /* PUBLIC LEAK mode: disable MEC flow & VLAN label, redirect along purple cable to MNO */
      SLICES.forEach(function (sl) {
        var lane = mecStreams[sl];
        for (var i = 0; i < lane.length; i++) lane[i].mesh.visible = false;
        var bar = mecBars[sl];
        bar.mesh.scale.set(1, 0.15, 1);
        bar.mesh.position.y = 4.575;
        bar.mat.color.setHex(0x463038);
        bar.mat.opacity = 0.4;
      });
      for (var fsj = 0; fsj < fifoStream.length; fsj++) fifoStream[fsj].mesh.visible = false;

      mecLabel.sprite.visible = false;
      mecHaloMat.color.setHex(0x525f66);
      mecHaloMat.opacity = 0.28;

      var leakFlash = Math.sin(elapsed * 16) > 0;
      for (var li = 0; li < mnoLeakStream.length; li++) {
        var lpkt = mnoLeakStream[li];
        lpkt.mesh.visible = anyParkActive;
        if (!anyParkActive) continue;
        lpkt.t = (lpkt.t + dt * lpkt.speed * (iotBurst ? 1.45 : 1.0)) % 1;
        samplePolyline(MNO_CABLE_PTS, mnoCableMeta, lpkt.t, false, tmpVecA);
        lpkt.mesh.position.copy(tmpVecA);
        lpkt.mat.color.setHex(leakFlash ? 0xff2b1f : 0xff7722);
      }

      mnoHalo.visible = true;
      mnoHaloMat.color.setHex(leakFlash ? 0xff2424 : 0xcc2222);
      mnoHaloMat.opacity = leakFlash ? 0.9 : 0.42;
      var mScalePulse = 1 + Math.sin(elapsed * 8) * 0.04;
      mnoHalo.scale.set(9.8 * mScalePulse, 1, 6.8 * mScalePulse);
      mnoLeakLabel.sprite.visible = true;
    }

    /* 5. Cross-DNN laser & shield animation */
    updateCrossDnnVisual(dt);
  }

  /* =====================================================================
   * REBUILD & HOOKS
   * ===================================================================== */
  function rebuildAll() {
    refreshPresenceCache();
    FACTORIES.forEach(rebuildFactory);
    rebuildWirelessAssignments();
  }

  function rebuildOne(k) {
    refreshPresenceCache();
    if (factoryMeta[k]) {
      rebuildFactory(k);
    } else {
      FACTORIES.forEach(rebuildFactory);
    }
    rebuildWirelessAssignments();
  }

  P5G.onViewChange(function (ev) {
    if (ev && typeof ev.open === 'boolean') {
      isOpen = ev.open;
    }
  });

  P5G.onConfigChange(function (_cfg, info) {
    if (info && info.factory && factoryMeta[info.factory]) {
      rebuildOne(info.factory);
    } else {
      rebuildAll();
    }
  });

  P5G.onUpdate(update);

  /* =====================================================================
   * C. PUBLIC API (pure visual controls, zero simulation/math logic)
   * ===================================================================== */
  window.Park5GEffects = {
    setNetworkState: function (state) {
      networkState = normalizeState(state);
    },
    setSliceState: function (slice, state) {
      if (typeof slice !== 'string') return;
      var sl = slice.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(sliceStates, sl)) {
        sliceStates[sl] = normalizeState(state);
      }
    },
    setMode: function (nextMode) {
      if (typeof nextMode !== 'string') return;
      var m = nextMode.toUpperCase();
      if (m === 'PRIORITY' || m === 'FIFO') {
        mode = m;
      }
    },
    setLocalUpf: function (enabled) {
      localUpf = !!enabled;
    },
    setIotBurst: function (active) {
      iotBurst = !!active;
    },
    triggerCrossDnn: function (fromLetter, toLetter, blocked) {
      if (!fromLetter || !toLetter) return;
      var f = String(fromLetter).toUpperCase();
      var t = String(toLetter).toUpperCase();
      if (!factoryMeta[f] || !factoryMeta[t] || f === t) return;
      crossState.active = true;
      crossState.from = f;
      crossState.to = t;
      crossState.blocked = blocked !== false;
      crossState.remaining = 4.5;
      crossState.elapsed = 0;
      crossGroup.visible = true;
      updateCrossDnnVisual(0);
    },
    setDataLabelsVisible: function (visible) {
      dataLabelsVisible = !!visible;
      if (!dataLabelsVisible) {
        FACTORIES.forEach(function (k) {
          if (dataLabels[k]) dataLabels[k].sprite.visible = false;
        });
      }
    },
    rebuild: function () {
      rebuildAll();
    }
  };
})();
