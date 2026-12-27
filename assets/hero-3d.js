import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';

export function initHero3D(containerId = 'hero3dCanvasWrap') {
  const container = document.getElementById(containerId);
  if (!container) return;

  // Initialize physical RectAreaLight LTC lookup tables (from mrdoob/three.js GitHub addons)
  RectAreaLightUniformsLib.init();

  const scene = new THREE.Scene();

  const camera = new THREE.PerspectiveCamera(
    34,
    container.clientWidth / Math.max(1, container.clientHeight),
    0.1,
    100
  );
  camera.position.set(0, 1.38, 8.6);
  camera.lookAt(0, -0.35, 0);

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance'
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.24;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);

  // Physically-based metallic reflections via RoomEnvironment PMREM
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;
  scene.environmentIntensity = 0.72;

  // ------------------------------------------------------------------
  // 1. STUDIO + NEON PHYSICAL LIGHTING RIG
  // ------------------------------------------------------------------
  const keyLight = new THREE.DirectionalLight(0xf6f4ea, 2.35);
  keyLight.position.set(-1.5, 6.5, 4.8);
  scene.add(keyLight);

  const rimTop = new THREE.DirectionalLight(0xd8e2cf, 1.15);
  rimTop.position.set(3.5, 4.2, -3.5);
  scene.add(rimTop);

  // Physical Area Light sitting along the floor neon arc, illuminating the underside bevels of the spinning GPU
  const neonRectCenter = new THREE.RectAreaLight(0xc2f510, 8.2, 5.4, 0.38);
  neonRectCenter.position.set(0.0, -1.26, 0.92);
  neonRectCenter.lookAt(0.0, -0.35, 0.15);
  scene.add(neonRectCenter);

  const neonRectLeft = new THREE.RectAreaLight(0xaee80a, 5.2, 2.6, 0.35);
  neonRectLeft.position.set(-2.3, -1.2, 0.55);
  neonRectLeft.lookAt(-0.8, -0.45, 0.0);
  scene.add(neonRectLeft);

  // Orbiting physical point light that glides softly along the neon arc
  const pulsePoint = new THREE.PointLight(0xd4ff1f, 3.6, 8.5, 1.8);
  pulsePoint.position.set(-0.9, -1.16, 1.25);
  scene.add(pulsePoint);

  const wingLightL = new THREE.PointLight(0xb8ee0e, 4.2, 7.5, 1.5);
  wingLightL.position.set(-5.2, -0.55, 1.2);
  scene.add(wingLightL);

  const wingLightR = new THREE.PointLight(0xb8ee0e, 4.2, 7.5, 1.5);
  wingLightR.position.set(5.2, -0.55, 1.2);
  scene.add(wingLightR);

  // ------------------------------------------------------------------
  // 2. CODED NEON LIGHT PHYSICS (GLSL ENERGY ARCS + WET FLOOR SCATTER)
  // ------------------------------------------------------------------
  const neonGroup = new THREE.Group();
  neonGroup.position.set(0, -1.24, 0.15);
  scene.add(neonGroup);

  const neonUniforms = {
    uTime: { value: 0 },
    uSpinBoost: { value: 0 }
  };

  function createNeonArcShader(coreColor, glowColor, intensity, speed, phaseOffset) {
    return new THREE.ShaderMaterial({
      uniforms: {
        uTime: neonUniforms.uTime,
        uSpinBoost: neonUniforms.uSpinBoost,
        uCoreColor: { value: new THREE.Color(coreColor) },
        uGlowColor: { value: new THREE.Color(glowColor) },
        uIntensity: { value: intensity },
        uSpeed: { value: speed },
        uPhase: { value: phaseOffset }
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uSpinBoost;
        uniform vec3 uCoreColor;
        uniform vec3 uGlowColor;
        uniform float uIntensity;
        uniform float uSpeed;
        uniform float uPhase;
        varying vec2 vUv;

        void main() {
          // Taper cleanly to 0 at both tips of the sweeping arc
          float edgeFade = smoothstep(0.0, 0.16, vUv.x) * smoothstep(1.0, 0.84, vUv.x);
          // Radial falloff across tube/ribbon thickness
          float crossDist = abs(vUv.y - 0.5) * 2.0;
          float core = exp(-crossDist * crossDist * 14.0);
          float halo = exp(-crossDist * crossDist * 2.8);

          // Traveling plasma photon pulse along the neon arc
          float travel = 0.72 + 0.28 * sin(vUv.x * 10.0 - uTime * uSpeed + uPhase);
          float hotspot = exp(-pow((vUv.x - 0.44), 2.0) * 7.5) * 0.65 + 0.55;

          vec3 col = mix(uGlowColor, uCoreColor, core * 0.88);
          float alpha = (core * 1.15 + halo * 0.52) * edgeFade * travel * hotspot * (uIntensity + uSpinBoost * 0.35);
          gl_FragColor = vec4(col * (1.2 + core * 0.9), clamp(alpha, 0.0, 1.0));
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide
    });
  }

  function addSweepingRibbon(points, width, coreHex, glowHex, intensity, speed, phase, yOffset = 0) {
    const curve = new THREE.CatmullRomCurve3(points);
    const segments = 128;
    const positions = [];
    const uvs = [];
    const indices = [];

    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const p = curve.getPoint(t);
      const tangent = curve.getTangent(t).normalize();
      // Horizontal floor-hugging normal perpendicular to tangent
      const side = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
      const halfW = width * (0.35 + 0.65 * Math.sin(t * Math.PI));

      const left = p.clone().addScaledVector(side, -halfW);
      const right = p.clone().addScaledVector(side, halfW);
      positions.push(left.x, left.y + yOffset, left.z);
      positions.push(right.x, right.y + yOffset, right.z);

      uvs.push(t, 0, t, 1);

      if (i < segments) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geom.setIndex(indices);

    const mat = createNeonArcShader(coreHex, glowHex, intensity, speed, phase);
    const mesh = new THREE.Mesh(geom, mat);
    neonGroup.add(mesh);
    return curve;
  }

  // Exact curved light-arc geometry matching the reference image (wrapping under the blade from left CTA to right wing)
  const mainArcPoints = [
    new THREE.Vector3(-4.15, 0.24, -0.95),
    new THREE.Vector3(-2.65, 0.04, 0.45),
    new THREE.Vector3(-1.25, -0.02, 1.18),
    new THREE.Vector3(0.35, -0.03, 1.32),
    new THREE.Vector3(2.15, 0.03, 0.85),
    new THREE.Vector3(3.85, 0.22, -0.55)
  ];

  const outerArcPoints = [
    new THREE.Vector3(-4.75, 0.28, -0.65),
    new THREE.Vector3(-3.05, 0.03, 0.72),
    new THREE.Vector3(-1.15, -0.05, 1.48),
    new THREE.Vector3(0.85, -0.05, 1.56),
    new THREE.Vector3(2.75, 0.04, 1.02),
    new THREE.Vector3(4.55, 0.26, -0.42)
  ];

  const innerHotPoints = [
    new THREE.Vector3(-3.35, 0.14, -0.35),
    new THREE.Vector3(-1.85, 0.01, 0.85),
    new THREE.Vector3(-0.35, -0.01, 1.24),
    new THREE.Vector3(1.25, 0.01, 1.12),
    new THREE.Vector3(2.95, 0.12, 0.15)
  ];

  // Primary sharp neon core + soft atmospheric bloom ribbon + mirrored wet-floor reflection ribbon
  const mainCurve = addSweepingRibbon(mainArcPoints, 0.13, '#F4FFAC', '#C4F60E', 1.35, 1.7, 0.0, 0.02);
  addSweepingRibbon(mainArcPoints, 0.62, '#B6EE0A', '#4F7A00', 0.46, 1.7, 0.0, 0.01);
  // Secondary parallel outer arc
  addSweepingRibbon(outerArcPoints, 0.08, '#E6FF84', '#A8E20A', 0.92, 1.3, 1.4, 0.0);
  addSweepingRibbon(outerArcPoints, 0.48, '#95CC08', '#335200', 0.32, 1.3, 1.4, -0.01);
  // Crisp inner filament directly kissing the front-bottom chassis corner
  addSweepingRibbon(innerHotPoints, 0.065, '#FAFFD1', '#CEFF1A', 1.25, 2.2, 2.6, 0.04);

  // Soft wet-obsidian floor green scatter pool (GLSL elliptical radial shader)
  const floorGlowMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: neonUniforms.uTime,
      uSpinBoost: neonUniforms.uSpinBoost
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uSpinBoost;
      varying vec2 vUv;
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        p.x *= 0.85;
        float r = length(p);
        float pool = exp(-r * r * 3.4);
        float ring = exp(-pow(r - 0.58, 2.0) * 22.0) * 0.42;
        float breathe = 0.88 + 0.12 * sin(uTime * 1.8);
        vec3 col = vec3(0.58, 0.84, 0.04) * (pool * 0.42 + ring) * breathe * (1.0 + uSpinBoost * 0.25);
        float a = clamp((pool * 0.34 + ring * 0.55) * breathe, 0.0, 0.72);
        gl_FragColor = vec4(col, a);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });
  const floorPool = new THREE.Mesh(new THREE.PlaneGeometry(9.2, 3.6), floorGlowMat);
  floorPool.rotation.x = -Math.PI / 2;
  floorPool.position.set(0, -0.04, 0.55);
  neonGroup.add(floorPool);

  // ------------------------------------------------------------------
  // 3. LOAD 3D GLB MODELS (SPINNABLE GPU + MIRROR REFLECTION + HOVER WINGS)
  // ------------------------------------------------------------------
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);

  // GPU pivot (interactive 360° drag spin) + synchronized floor mirror pivot
  const gpuPivot = new THREE.Group();
  gpuPivot.position.set(0.24, -0.68, 0.28);
  gpuPivot.rotation.set(0.14, -0.30, 0.0);
  scene.add(gpuPivot);

  const gpuMirrorPivot = new THREE.Group();
  gpuMirrorPivot.position.set(0.24, -1.86, 0.28);
  gpuMirrorPivot.scale.set(1, -0.65, 1);
  gpuMirrorPivot.rotation.set(-0.14, -0.30, 0.0);
  scene.add(gpuMirrorPivot);

  // Wing pivots framed cleanly at far left/right edges so WHAT'S NEXT. is 100% readable (hover-only horizontal shift!)
  const WING_LEFT_BASE_X = -5.55;
  const WING_RIGHT_BASE_X = 5.55;

  const leftWingPivot = new THREE.Group();
  leftWingPivot.position.set(WING_LEFT_BASE_X, -0.25, -0.45);
  scene.add(leftWingPivot);

  const rightWingPivot = new THREE.Group();
  rightWingPivot.position.set(WING_RIGHT_BASE_X, -0.25, -0.45);
  scene.add(rightWingPivot);

  function normalizeModel(root, targetMaxDim) {
    const box = new THREE.Box3().setFromObject(root);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const scale = targetMaxDim / maxDim;
    root.scale.setScalar(scale);
    root.position.sub(center.multiplyScalar(scale));
    return { size: size.multiplyScalar(scale), scale };
  }

  // Load Center GPU Blade + Real-Time Floor Reflection Clone
  gltfLoader.load(
    'assets/models/gpu-blade-opt.glb',
    (gltf) => {
      const model = gltf.scene;
      normalizeModel(model, 3.85);

      model.traverse((obj) => {
        if (obj.isMesh && obj.material) {
          obj.material.envMapIntensity = 1.15;
          if (obj.material.metalness !== undefined) {
            obj.material.metalness = Math.max(obj.material.metalness, 0.65);
            obj.material.roughness = Math.min(obj.material.roughness, 0.42);
          }
        }
      });
      gpuPivot.add(model);

      // Physical dark glossy reflection clone underneath the neon floor
      const mirrorClone = model.clone(true);
      mirrorClone.traverse((obj) => {
        if (obj.isMesh && obj.material) {
          const m = obj.material.clone();
          m.transparent = true;
          m.opacity = 0.26;
          m.depthWrite = false;
          if (m.color) m.color.multiplyScalar(0.55);
          obj.material = m;
        }
      });
      gpuMirrorPivot.add(mirrorClone);
    },
    undefined,
    (err) => console.warn('GPU GLB load error:', err)
  );

  // Helper to style obsidian crystal wings with subtle lime edge sheen
  function styleWing(model, targetSize, rotY) {
    normalizeModel(model, targetSize);
    model.rotation.y = rotY;
    model.traverse((obj) => {
      if (obj.isMesh && obj.material) {
        obj.material.envMapIntensity = 1.35;
      }
    });
  }

  gltfLoader.load(
    'assets/models/wing-a-opt.glb',
    (gltf) => {
      const wingL = gltf.scene;
      styleWing(wingL, 3.2, 0.34);
      leftWingPivot.add(wingL);
    },
    undefined,
    (err) => console.warn('Left Wing GLB load error:', err)
  );

  gltfLoader.load(
    'assets/models/wing-b-opt.glb',
    (gltf) => {
      const wingR = gltf.scene;
      styleWing(wingR, 3.2, -0.34);
      rightWingPivot.add(wingR);
    },
    undefined,
    (err) => console.warn('Right Wing GLB load error:', err)
  );

  // ------------------------------------------------------------------
  // 4. INTERACTIONS: SPIN GPU (DRAG) + HOVER-ONLY HORIZONTAL SHIFT ON WINGS
  // ------------------------------------------------------------------
  const spinHint = document.getElementById('gpuSpinHint');
  let isDragging = false;
  let lastX = 0;
  let lastY = 0;
  let velY = 0;
  let velX = 0;
  let targetRotY = -0.30;
  let targetRotX = 0.14;

  // Hover-only state for wings (strictly horizontal slide left/right, no spin!)
  let wingLeftTargetX = WING_LEFT_BASE_X;
  let wingRightTargetX = WING_RIGHT_BASE_X;

  function isPointerOverGPU(clientX, clientY) {
    const rect = container.getBoundingClientRect();
    const nx = (clientX - rect.left) / rect.width;
    const ny = (clientY - rect.top) / rect.height;
    return nx >= 0.22 && nx <= 0.78 && ny >= 0.34 && ny <= 0.94;
  }

  container.addEventListener('pointerdown', (e) => {
    if (!isPointerOverGPU(e.clientX, e.clientY)) return;
    isDragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    container.style.cursor = 'grabbing';
    if (spinHint) spinHint.style.opacity = '0';
    container.setPointerCapture(e.pointerId);
  });

  container.addEventListener('pointermove', (e) => {
    const rect = container.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width; // 0..1

    // Wings ONLY respond to hover by gliding slightly left or right
    if (nx < 0.25) {
      wingLeftTargetX = WING_LEFT_BASE_X - 0.32;
      wingRightTargetX = WING_RIGHT_BASE_X;
    } else if (nx > 0.75) {
      wingRightTargetX = WING_RIGHT_BASE_X + 0.32;
      wingLeftTargetX = WING_LEFT_BASE_X;
    } else {
      const offset = (nx - 0.5) * 0.26;
      wingLeftTargetX = WING_LEFT_BASE_X + offset;
      wingRightTargetX = WING_RIGHT_BASE_X + offset;
    }

    if (isDragging) {
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      velY = dx * 0.0085;
      velX = dy * 0.0045;
      targetRotY += velY;
      targetRotX = Math.max(-0.35, Math.min(0.65, targetRotX + velX));
    } else {
      container.style.cursor = isPointerOverGPU(e.clientX, e.clientY) ? 'grab' : 'default';
    }
  });

  function endDrag() {
    if (!isDragging) return;
    isDragging = false;
    container.style.cursor = 'grab';
  }
  container.addEventListener('pointerup', endDrag);
  container.addEventListener('pointercancel', endDrag);
  container.addEventListener('pointerleave', () => {
    endDrag();
    wingLeftTargetX = WING_LEFT_BASE_X;
    wingRightTargetX = WING_RIGHT_BASE_X;
  });

  // ------------------------------------------------------------------
  // 5. ANIMATION LOOP (60FPS PHYSICAL LIGHT + MOMENTUM SPIN + WING GLIDE)
  // ------------------------------------------------------------------
  const clock = new THREE.Clock();

  function animate() {
    requestAnimationFrame(animate);
    const t = clock.getElapsedTime();
    neonUniforms.uTime.value = t;

    // Spin inertia damping
    if (!isDragging) {
      targetRotY += velY;
      velY *= 0.94;
      velX *= 0.90;
    }

    const spinEnergy = Math.min(1.0, Math.abs(velY) * 18.0);
    neonUniforms.uSpinBoost.value += (spinEnergy - neonUniforms.uSpinBoost.value) * 0.1;

    // Smoothly apply GPU rotation + subtle magnetic float
    const hoverY = Math.sin(t * 1.55) * 0.03;
    gpuPivot.position.y = -0.68 + hoverY;
    gpuPivot.rotation.y += (targetRotY - gpuPivot.rotation.y) * 0.14;
    gpuPivot.rotation.x += (targetRotX - gpuPivot.rotation.x) * 0.14;

    // Keep floor mirror reflection physically locked to spinning GPU
    gpuMirrorPivot.position.y = -1.86 - hoverY * 0.65;
    gpuMirrorPivot.rotation.y = gpuPivot.rotation.y;
    gpuMirrorPivot.rotation.x = -gpuPivot.rotation.x;

    // Smoothly glide wings left/right on hover (never spinning!)
    leftWingPivot.position.x += (wingLeftTargetX - leftWingPivot.position.x) * 0.09;
    rightWingPivot.position.x += (wingRightTargetX - rightWingPivot.position.x) * 0.09;

    // Glide physical neon point light along the main floor arc
    const arcT = (Math.sin(t * 0.65) * 0.5 + 0.5) * 0.64 + 0.18;
    const lp = mainCurve.getPoint(arcT);
    pulsePoint.position.set(lp.x, lp.y - 1.15, lp.z + 0.18);
    pulsePoint.intensity = 3.4 + Math.sin(t * 2.4) * 0.9 + spinEnergy * 2.4;
    neonRectCenter.intensity = 8.0 + Math.sin(t * 1.9) * 1.4 + spinEnergy * 3.0;

    renderer.render(scene, camera);
  }
  animate();

  // Responsive ResizeObserver
  const ro = new ResizeObserver(() => {
    const w = container.clientWidth;
    const h = Math.max(1, container.clientHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  });
  ro.observe(container);
}
