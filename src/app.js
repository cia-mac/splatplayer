import { parsePLY, applyDepthProcessing } from './ply-parser.js';

// ── Three.js (loaded from CDN) ──
let THREE, OrbitControls;

// ── State ──
const state = {
  files: [],
  frames: new Map(),
  currentFrame: 0,
  playing: false,
  fps: 24,
  lastFrameTime: 0,
  directoryPath: null,
};

// ── DOM refs ──
const dom = {
  viewport: document.getElementById('viewport'),
  btnOpen: document.getElementById('btn-open'),
  btnPrev: document.getElementById('btn-prev'),
  btnPlay: document.getElementById('btn-play'),
  btnNext: document.getElementById('btn-next'),
  frameInfo: document.getElementById('frame-info'),
  fpsInput: document.getElementById('fps-input'),
  depthScaleInput: document.getElementById('depth-scale-input'),
  timeline: document.getElementById('timeline'),
  loading: document.getElementById('loading'),
  loadingText: document.getElementById('loading-text'),
  loadingBar: document.getElementById('loading-bar'),
  dropZone: document.getElementById('drop-zone'),
};

// ── Three.js scene objects ──
let renderer, scene, camera, controls;
let splatMesh = null;
let splatGeometry = null;
let splatMaterial = null;

// ── Initialize ──
async function init() {
  await loadThreeJS();
  initScene();
  initUIControls();
  initDragDrop();
  animate();
}

async function loadThreeJS() {
  const threeModule = await import('https://unpkg.com/three@0.164.1/build/three.module.js');
  THREE = threeModule;

  const controlsModule = await import('https://unpkg.com/three@0.164.1/examples/jsm/controls/OrbitControls.js');
  OrbitControls = controlsModule.OrbitControls;
}

function initScene() {
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1a1a2e);

  camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 1000);
  camera.position.set(0, 1, 3);

  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  dom.viewport.appendChild(renderer.domElement);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.1;
  controls.screenSpacePanning = true;

  window.addEventListener('resize', onResize);
}

function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

// ── Splat Rendering ──

function createSplatShaderMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uDepthScale: { value: 0.5 },
    },
    vertexShader: `
      attribute vec3 splatColor;
      attribute float splatOpacity;
      attribute vec3 splatScale;
      attribute float splatSize;
      uniform float uDepthScale;
      varying vec3 vColor;
      varying float vOpacity;

      void main() {
        vColor = splatColor;
        vOpacity = splatOpacity;

        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);

        float avgScale = (splatScale.x + splatScale.y + splatScale.z) / 3.0;

        // Blend between uniform sizing (1.0) and depth-based sizing (splatSize)
        float depthMul = mix(1.0, splatSize, uDepthScale);

        float pointSize = avgScale * depthMul * 800.0 / (-mvPosition.z);
        gl_PointSize = clamp(pointSize, 1.0, 128.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      varying float vOpacity;

      void main() {
        vec2 coord = gl_PointCoord - vec2(0.5);
        float dist2 = dot(coord, coord);
        float alpha = exp(-dist2 * 8.0) * vOpacity;

        if (alpha < 0.02) discard;
        gl_FragColor = vec4(vColor, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

function displayFrame(data) {
  if (!data) return;

  if (splatMesh) {
    scene.remove(splatMesh);
    splatGeometry.dispose();
  }

  splatGeometry = new THREE.BufferGeometry();
  splatGeometry.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
  splatGeometry.setAttribute('splatColor', new THREE.Float32BufferAttribute(data.colors, 3));
  splatGeometry.setAttribute('splatOpacity', new THREE.Float32BufferAttribute(data.opacities, 1));
  splatGeometry.setAttribute('splatScale', new THREE.Float32BufferAttribute(data.scales, 3));
  if (data.depthSizes) {
    splatGeometry.setAttribute('splatSize', new THREE.Float32BufferAttribute(data.depthSizes, 1));
  }

  if (!splatMaterial) {
    splatMaterial = createSplatShaderMaterial();
  }

  splatMesh = new THREE.Points(splatGeometry, splatMaterial);
  scene.add(splatMesh);
}

// ── Sequence Loading ──

async function openFolder() {
  const tauriDialog = window.__TAURI__.dialog;
  if (!tauriDialog) {
    console.error('Tauri dialog plugin not available');
    return;
  }

  try {
    const selected = await tauriDialog.open({
      directory: true,
      multiple: false,
      title: 'Select folder containing .ply sequence',
    });
    if (selected) {
      await loadSequence(selected);
    }
  } catch (e) {
    console.error('Failed to open folder:', e);
  }
}

async function loadSequence(dirPath) {
  const invoke = window.__TAURI__.core.invoke;

  state.directoryPath = dirPath;
  state.frames.clear();
  state.currentFrame = 0;
  state.playing = false;

  showLoading('Scanning directory...');

  try {
    const files = await invoke('scan_directory', { path: dirPath });
    if (files.length === 0) {
      hideLoading();
      alert('No .ply files found in the selected folder.');
      return;
    }

    state.files = files;
    updateUI();

    for (let i = 0; i < files.length; i++) {
      showLoading(`Loading frame ${i + 1} / ${files.length}...`, (i / files.length) * 100);

      const filePath = dirPath + '/' + files[i];
      const bytes = await invoke('read_ply_file', { path: filePath });
      const buffer = new Uint8Array(bytes).buffer;
      const raw = parsePLY(buffer);
      const data = applyDepthProcessing(raw);
      state.frames.set(i, data);

      if (i === 0) {
        displayFrame(data);
        fitCameraToData(data);
      }
    }

    showLoading('Loaded!', 100);
    setTimeout(hideLoading, 500);
    updateUI();
  } catch (e) {
    hideLoading();
    console.error('Failed to load sequence:', e);
  }
}

function fitCameraToData(data) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  const p = data.positions;
  const step = Math.max(1, Math.floor(data.vertexCount / 1000));
  for (let i = 0; i < data.vertexCount; i += step) {
    const x = p[i*3], y = p[i*3+1], z = p[i*3+2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  const size = Math.max(maxX - minX, maxY - minY, maxZ - minZ);

  controls.target.set(cx, cy, cz);
  camera.position.set(cx, cy + size * 0.3, cz + size * 1.2);
  controls.update();
}

// ── Playback ──

function togglePlay() {
  if (state.files.length === 0) return;
  state.playing = !state.playing;
  dom.btnPlay.textContent = state.playing ? 'Pause' : 'Play';
}

function nextFrame() {
  if (state.files.length === 0) return;
  state.currentFrame = (state.currentFrame + 1) % state.files.length;
  showCurrentFrame();
}

function prevFrame() {
  if (state.files.length === 0) return;
  state.currentFrame = (state.currentFrame - 1 + state.files.length) % state.files.length;
  showCurrentFrame();
}

function seekFrame(index) {
  state.currentFrame = Math.max(0, Math.min(index, state.files.length - 1));
  showCurrentFrame();
}

function showCurrentFrame() {
  const data = state.frames.get(state.currentFrame);
  if (data) {
    displayFrame(data);
    updateUI();
  }
}

// ── Animation Loop ──

function animate() {
  requestAnimationFrame(animate);

  if (state.playing && state.files.length > 0) {
    const now = performance.now();
    const interval = 1000 / state.fps;
    if (now - state.lastFrameTime >= interval) {
      state.lastFrameTime = now;
      state.currentFrame = (state.currentFrame + 1) % state.files.length;
      const data = state.frames.get(state.currentFrame);
      if (data) displayFrame(data);
      updateUI();
    }
  }

  controls.update();
  renderer.render(scene, camera);
}

// ── UI Updates ──

function updateUI() {
  const hasFiles = state.files.length > 0;
  dom.btnPrev.disabled = !hasFiles;
  dom.btnPlay.disabled = !hasFiles;
  dom.btnNext.disabled = !hasFiles;
  dom.timeline.disabled = !hasFiles;
  dom.btnPlay.textContent = state.playing ? 'Pause' : 'Play';

  if (hasFiles) {
    dom.frameInfo.textContent = `Frame ${state.currentFrame + 1} / ${state.files.length}`;
    dom.timeline.max = state.files.length - 1;
    dom.timeline.value = state.currentFrame;
  } else {
    dom.frameInfo.textContent = 'No sequence loaded';
  }
}

function showLoading(text, percent = 0) {
  dom.loading.classList.remove('hidden');
  dom.loadingText.textContent = text;
  dom.loadingBar.style.width = `${percent}%`;
}

function hideLoading() {
  dom.loading.classList.add('hidden');
}

// ── Event Handlers ──

function initUIControls() {
  dom.btnOpen.addEventListener('click', openFolder);
  dom.btnPlay.addEventListener('click', togglePlay);
  dom.btnNext.addEventListener('click', nextFrame);
  dom.btnPrev.addEventListener('click', prevFrame);

  dom.timeline.addEventListener('input', (e) => {
    seekFrame(parseInt(e.target.value, 10));
  });

  dom.fpsInput.addEventListener('change', (e) => {
    state.fps = Math.max(1, Math.min(120, parseInt(e.target.value, 10) || 24));
    e.target.value = state.fps;
  });

  dom.depthScaleInput.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    if (splatMaterial) {
      splatMaterial.uniforms.uDepthScale.value = val;
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    switch (e.code) {
      case 'Space':
        e.preventDefault();
        togglePlay();
        break;
      case 'ArrowRight':
        e.preventDefault();
        nextFrame();
        break;
      case 'ArrowLeft':
        e.preventDefault();
        prevFrame();
        break;
      case 'KeyO':
        if (e.metaKey || e.ctrlKey) {
          e.preventDefault();
          openFolder();
        }
        break;
    }
  });
}

function initDragDrop() {
  const listen = window.__TAURI__.event.listen;
  if (!listen) {
    console.warn('Tauri event API not available for drag-drop');
    return;
  }

  listen('tauri://drag-drop', (event) => {
    dom.dropZone.classList.add('hidden');
    const paths = event.payload.paths;
    if (paths && paths.length > 0) {
      loadSequence(paths[0]);
    }
  });

  listen('tauri://drag-over', () => {
    dom.dropZone.classList.remove('hidden');
  });

  listen('tauri://drag-leave', () => {
    dom.dropZone.classList.add('hidden');
  });
}

// ── Start ──
init().catch(console.error);
