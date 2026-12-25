// CrashBeacon 3D Digital Twin — Live WebGL Holographic Vehicle & Rollover Visualizer (Three.js r160)
// Syncs directly to the 50 Hz IMU physics stream: speed scrolls the road, breakers bounce suspension,
// approaching humps sweep an amber AR warning cone, and crashes fire red shockwaves + live 0-165 deg roll.

export class CrashHologram3D {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ok = false;
    this.mode = 'chase'; // 'chase' | 'side' | 'top'
    this.wireframeOnly = false;
    this.orbitYaw = -0.58;
    this.orbitPitch = 0.34;
    this.orbitDist = 7.4;
    this.dragging = false;
    this.lastX = 0;
    this.lastY = 0;

    this.speedKmh = 0;
    this.linG = 0;
    this.tiltDeg = 0;
    this.pitchDeg = 0;
    this.warningActive = false;
    this.crashState = 'NORMAL';
    this.breakerDistM = null;
    this.shockwavePhase = 0;
    this.scrollOffset = 0;
    this.time = 0;
    this.vehicleProfile = 'car';

    if (typeof window === 'undefined' || !window.THREE) {
      return;
    }
    this.THREE = window.THREE;
    try {
      this._init();
    } catch (e) {
      this.ok = false;
      console.warn('WebGL 3D twin unavailable:', e);
    }
  }

  _init() {
    const T = this.THREE;
    const w = this.canvas.clientWidth || 560;
    const h = this.canvas.clientHeight || 300;

    this.scene = new T.Scene();
    this.scene.background = new T.Color(0x090b0e);
    this.scene.fog = new T.FogExp2(0x090b0e, 0.048);

    this.camera = new T.PerspectiveCamera(40, w / h, 0.1, 100);
    this._updateCamera();

    this.renderer = new T.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);

    // Studio Lighting (high-contrast automotive rim lighting)
    this.scene.add(new T.AmbientLight(0x94a3b8, 1.15));
    const key = new T.DirectionalLight(0xe0f2fe, 1.75);
    key.position.set(6, 10, 8);
    this.scene.add(key);
    this.rimLight = new T.DirectionalLight(0x00d4ff, 1.65);
    this.rimLight.position.set(-7, 4, -6);
    this.scene.add(this.rimLight);

    // Infinite Scrolling Asphalt Grid + Lane Markings
    this.grid = new T.GridHelper(48, 36, 0x2a3b52, 0x16202e);
    this.grid.position.y = 0;
    this.scene.add(this.grid);

    const roadMat = new T.MeshStandardMaterial({ color: 0x0e1116, roughness: 0.9, metalness: 0.1 });
    const road = new T.Mesh(new T.PlaneGeometry(7.2, 60), roadMat);
    road.rotation.x = -Math.PI / 2;
    road.position.y = -0.01;
    this.scene.add(road);

    // Lane dashes
    this.laneDashes = [];
    const dashMat = new T.MeshBasicMaterial({ color: 0x475569, transparent: true, opacity: 0.65 });
    for (let i = -10; i <= 14; i++) {
      const dash = new T.Mesh(new T.PlaneGeometry(0.11, 1.4), dashMat);
      dash.rotation.x = -Math.PI / 2;
      dash.position.set(0, 0.005, -i * 2.8);
      this.scene.add(dash);
      this.laneDashes.push(dash);
    }

    // Road shoulders
    const edgeMat = new T.MeshBasicMaterial({ color: 0x334155 });
    for (const sx of [-3.35, 3.35]) {
      const edge = new T.Mesh(new T.PlaneGeometry(0.08, 60), edgeMat);
      edge.rotation.x = -Math.PI / 2;
      edge.position.set(sx, 0.005, 0);
      this.scene.add(edge);
    }

    // Speed-breaker 3D mesh (moves toward vehicle when warningActive or approaching)
    const humpGeo = new T.CylinderGeometry(0.28, 0.34, 6.8, 16, 1, false, 0, Math.PI);
    this.humpMat = new T.MeshStandardMaterial({
      color: 0xff9f0a,
      emissive: 0xff9f0a,
      emissiveIntensity: 0.5,
      transparent: true,
      opacity: 0.78,
    });
    this.hump = new T.Mesh(humpGeo, this.humpMat);
    this.hump.rotation.z = Math.PI / 2;
    this.hump.scale.set(0.45, 1, 1.45);
    this.hump.position.set(0, 0.02, -16);
    this.hump.visible = false;
    this.scene.add(this.hump);

    // Build Hologram Vehicle Group
    this.carGroup = new T.Group();
    this.carGroup.position.y = 0.42;
    this.scene.add(this.carGroup);

    this.shellMat = new T.MeshStandardMaterial({
      color: 0x162436,
      emissive: 0x004d66,
      emissiveIntensity: 0.45,
      metalness: 0.45,
      roughness: 0.25,
      transparent: true,
      opacity: 0.68,
    });
    this.edgeMat = new T.LineBasicMaterial({ color: 0x00d4ff, transparent: true, opacity: 0.92 });

    // Sculpted aerodynamic SUV profile extruded across width (sleek raked windshield & curved roofline)
    const shape = new T.Shape();
    shape.moveTo(-2.12, 0.08);
    shape.lineTo(-2.06, 0.46);
    shape.quadraticCurveTo(-1.95, 0.64, -1.62, 0.68); // sloped hood nose
    shape.lineTo(-0.88, 0.72);                        // hood to windshield base
    shape.lineTo(-0.34, 1.24);                        // raked windshield
    shape.lineTo(0.88, 1.28);                         // sleek roofline
    shape.quadraticCurveTo(1.42, 1.24, 1.78, 0.80);   // fastback hatch
    shape.lineTo(2.08, 0.66);                         // rear spoiler lip
    shape.lineTo(2.12, 0.16);
    shape.lineTo(1.96, 0.04);
    shape.lineTo(-1.96, 0.04);
    shape.closePath();

    const bodyGeo = new T.ExtrudeGeometry(shape, {
      depth: 1.72,
      bevelEnabled: true,
      bevelThickness: 0.09,
      bevelSize: 0.06,
      bevelSegments: 2,
    });
    bodyGeo.translate(0, 0, -0.86);
    bodyGeo.rotateY(-Math.PI / 2); // Align nose along -Z road direction

    const bodyMesh = new T.Mesh(bodyGeo, this.shellMat);
    this.carGroup.add(bodyMesh);
    const bodyEdges = new T.LineSegments(new T.EdgesGeometry(bodyGeo, 20), this.edgeMat);
    this.carGroup.add(bodyEdges);

    // Subtle cabin glass tint band
    const glassMat = new T.MeshBasicMaterial({ color: 0x00d4ff, transparent: true, opacity: 0.14 });
    const glassSide = new T.Mesh(new T.BoxGeometry(1.78, 0.34, 2.05), glassMat);
    glassSide.position.set(0, 0.96, 0.36);
    this.carGroup.add(glassSide);

    // Wheels
    this.wheels = [];
    const wheelGeo = new T.CylinderGeometry(0.38, 0.38, 0.26, 20);
    const wheelMat = new T.MeshStandardMaterial({ color: 0x181c24, roughness: 0.7 });
    const rimGeo = new T.CylinderGeometry(0.22, 0.22, 0.28, 8);
    const rimMat = new T.MeshBasicMaterial({ color: 0x00d4ff, wireframe: true });
    for (const [wx, wz] of [[-0.96, -1.28], [0.96, -1.28], [-0.96, 1.28], [0.96, 1.28]]) {
      const wg = new T.Group();
      wg.position.set(wx, 0.02, wz);
      const tire = new T.Mesh(wheelGeo, wheelMat);
      tire.rotation.z = Math.PI / 2;
      const rim = new T.Mesh(rimGeo, rimMat);
      rim.rotation.z = Math.PI / 2;
      wg.add(tire, rim);
      this.carGroup.add(wg);
      this.wheels.push(wg);
    }

    // Also nudge headlights/taillight to fit sleek body nose/tail
    const headMat = new T.MeshBasicMaterial({ color: 0xe0f2fe });
    for (const hx of [-0.62, 0.62]) {
      const hl = new T.Mesh(new T.BoxGeometry(0.42, 0.08, 0.08), headMat);
      hl.position.set(hx, 0.42, -2.13);
      this.carGroup.add(hl);
    }
    const tailMat = new T.MeshBasicMaterial({ color: 0xff3b30 });
    const tl = new T.Mesh(new T.BoxGeometry(1.56, 0.07, 0.08), tailMat);
    tl.position.set(0, 0.58, 2.14);
    this.carGroup.add(tl);

    // Translucent forward AR warning cone on road
    const coneGeo = new T.CircleGeometry(7.2, 24, -Math.PI / 2 - 0.34, 0.68);
    this.coneMat = new T.MeshBasicMaterial({
      color: 0x00d4ff,
      transparent: true,
      opacity: 0.14,
      side: T.DoubleSide,
    });
    this.cone = new T.Mesh(coneGeo, this.coneMat);
    this.cone.rotation.x = -Math.PI / 2;
    this.cone.position.set(0, 0.02, -1.9);
    this.scene.add(this.cone);

    // Gyroscope rollover halo ring around chassis
    const haloGeo = new T.TorusGeometry(2.55, 0.025, 10, 64);
    this.haloMat = new T.MeshBasicMaterial({ color: 0x00d084, transparent: true, opacity: 0.45 });
    this.halo = new T.Mesh(haloGeo, this.haloMat);
    this.halo.rotation.x = Math.PI / 2;
    this.halo.position.y = 0.08;
    this.scene.add(this.halo);

    // Shockwave ring for crash impact
    this.shockRings = [];
    for (let i = 0; i < 2; i++) {
      const sr = new T.Mesh(
        new T.RingGeometry(1.8, 1.98, 48),
        new T.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0, side: T.DoubleSide })
      );
      sr.rotation.x = -Math.PI / 2;
      sr.position.y = 0.05;
      this.scene.add(sr);
      this.shockRings.push(sr);
    }

    // IMU G-Force vector arrow
    this.forceArrow = new T.ArrowHelper(new T.Vector3(0, 1, 0), new T.Vector3(0, 1.35, 0), 0.1, 0xff3b30, 0.35, 0.22);
    this.forceArrow.visible = false;
    this.scene.add(this.forceArrow);

    // Pointer orbit handlers
    this.canvas.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    });
    window.addEventListener('pointerup', () => { this.dragging = false; });
    window.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.orbitYaw -= (e.clientX - this.lastX) * 0.008;
      this.orbitPitch = Math.max(0.12, Math.min(1.25, this.orbitPitch + (e.clientY - this.lastY) * 0.006));
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this._updateCamera();
    });

    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.ok = true;
    this.renderer.render(this.scene, this.camera);
    this._loop();
  }

  setView(mode) {
    this.mode = mode;
    if (mode === 'chase') { this.orbitYaw = -0.58; this.orbitPitch = 0.34; this.orbitDist = 7.4; }
    else if (mode === 'side') { this.orbitYaw = 1.56; this.orbitPitch = 0.18; this.orbitDist = 7.6; }
    else if (mode === 'top') { this.orbitYaw = 0.0; this.orbitPitch = 1.24; this.orbitDist = 9.5; }
    if (this.ok) this._updateCamera();
  }

  toggleWireframe() {
    this.wireframeOnly = !this.wireframeOnly;
    if (this.shellMat) this.shellMat.opacity = this.wireframeOnly ? 0.10 : 0.72;
    return this.wireframeOnly;
  }

  updateTelemetry({ speedKmh = 0, linG = 0, linX = 0, linY = 0, linZ = 0, tiltDeg = 0, warningActive = false, crashState = 'NORMAL', breakerDistM = null }) {
    this.speedKmh = speedKmh;
    this.linG = linG;
    this.linX = linX;
    this.linY = linY;
    this.linZ = linZ;
    this.tiltDeg = tiltDeg;
    this.warningActive = warningActive;
    this.crashState = crashState;
    this.breakerDistM = breakerDistM;
  }

  resize() {
    if (!this.renderer || !this.canvas) return;
    const parent = this.canvas.parentElement;
    const w = (parent && parent.clientWidth) ? parent.clientWidth : 484;
    const h = (parent && parent.clientHeight && parent.clientHeight >= 280) ? parent.clientHeight : 365;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  _updateCamera() {
    const r = this.orbitDist;
    const cx = r * Math.sin(this.orbitYaw) * Math.cos(this.orbitPitch);
    const cy = Math.max(0.55, r * Math.sin(this.orbitPitch) + 0.5);
    const cz = r * Math.cos(this.orbitYaw) * Math.cos(this.orbitPitch);
    this.camera.position.set(cx, cy, cz);
    this.camera.lookAt(0, 0.72, -0.4);
  }

  _loop() {
    if (!this.ok) return;
    requestAnimationFrame(() => this._loop());
    this.time += 0.016;

    // Scroll road dashes & rotate wheels proportionally to speed
    const mps = this.speedKmh / 3.6;
    const step = mps * 0.016 * 0.35;
    this.scrollOffset += step;
    for (const dash of this.laneDashes) {
      dash.position.z += step;
      if (dash.position.z > 16) dash.position.z -= 67.2;
    }
    this.grid.position.z = (this.scrollOffset % 1.33);
    for (const wg of this.wheels) {
      wg.rotation.x -= step * 1.15;
    }

    // Speed-breaker hump visual cue when warning is active
    if (this.warningActive && this.breakerDistM !== null && this.breakerDistM < 180) {
      this.hump.visible = true;
      this.hump.position.z = -Math.max(1.5, Math.min(18, this.breakerDistM * 0.12));
    } else if (this.crashState === 'NORMAL' && this.speedKmh > 5) {
      this.hump.visible = false;
    }

    // Ensure danger state defined before hump visibility check
    const isDanger = this.crashState === 'COUNTDOWN' || this.crashState === 'DISPATCHED';
    const targetRoll = (this.tiltDeg * Math.PI) / 180;
    this.carGroup.rotation.z += (targetRoll - this.carGroup.rotation.z) * 0.12;
    const bounce = this.speedKmh > 5 ? Math.sin(this.time * 9) * 0.012 : 0;
    const heave = Math.min(0.45, Math.max(0, (this.linG - 0.6) * 0.08));
    // Hide hump once past / during post-crash rollover rest; lift SUV properly around cabin center so roof rests ON tarmac
    if (isDanger) {
      this.hump.visible = false;
    }
    const liftForRoll = (1 - Math.cos(this.carGroup.rotation.z)) * 0.86;
    this.carGroup.position.y = 0.42 + bounce + heave + liftForRoll;

    // Dynamic color states (strict automotive semantic palette)
    if (isDanger || this.linG >= 4.2) {
      this.shellMat.color.setHex(0x3a1114);
      this.shellMat.emissive.setHex(0xff3b30);
      this.shellMat.emissiveIntensity = 0.6 + Math.sin(this.time * 12) * 0.25;
      this.edgeMat.color.setHex(0xff3b30);
      this.haloMat.color.setHex(0xff3b30);
      this.haloMat.opacity = 0.85;
      this.coneMat.color.setHex(0xff3b30);
      this.coneMat.opacity = 0.24;
      this.rimLight.color.setHex(0xff3b30);
    } else if (this.warningActive || this.crashState === 'VERIFYING') {
      this.shellMat.color.setHex(0x282012);
      this.shellMat.emissive.setHex(0xff9f0a);
      this.shellMat.emissiveIntensity = 0.45 + Math.sin(this.time * 8) * 0.18;
      this.edgeMat.color.setHex(0xff9f0a);
      this.haloMat.color.setHex(0xff9f0a);
      this.haloMat.opacity = 0.72;
      this.coneMat.color.setHex(0xff9f0a);
      this.coneMat.opacity = 0.26 + Math.sin(this.time * 8) * 0.08;
      this.rimLight.color.setHex(0xff9f0a);
    } else {
      this.shellMat.color.setHex(0x162436);
      this.shellMat.emissive.setHex(0x004d66);
      this.shellMat.emissiveIntensity = 0.42;
      this.edgeMat.color.setHex(0x00d4ff);
      this.haloMat.color.setHex(0x00d084);
      this.haloMat.opacity = 0.42;
      this.coneMat.color.setHex(0x00d4ff);
      this.coneMat.opacity = 0.14;
      this.rimLight.color.setHex(0x00d4ff);
    }

    // Expanding red shockwaves during impact / SOS
    for (let i = 0; i < this.shockRings.length; i++) {
      const sr = this.shockRings[i];
      if (isDanger || this.linG >= 3.2) {
        const ph = (this.time * 0.9 + i * 0.5) % 1;
        sr.scale.setScalar(0.8 + ph * 3.1);
        sr.material.opacity = (1 - ph) * 0.75;
      } else {
        sr.material.opacity = 0;
      }
    }

    // IMU force vector arrow
    if (this.linG >= 1.2) {
      const v = new this.THREE.Vector3(this.linX || 0, Math.abs(this.linZ || 0) + 0.2, -(this.linY || 0));
      if (v.length() > 0.05) {
        this.forceArrow.visible = true;
        this.forceArrow.setDirection(v.clone().normalize());
        this.forceArrow.setLength(Math.min(3.0, this.linG * 0.32), 0.38, 0.22);
      }
    } else {
      this.forceArrow.visible = false;
    }

    // Gentle camera shake on high G
    const shake = this.linG > 3.5 ? (Math.random() - 0.5) * 0.12 : 0;
    this.camera.position.x += shake;
    this.renderer.render(this.scene, this.camera);
    this.camera.position.x -= shake;
  }
}
