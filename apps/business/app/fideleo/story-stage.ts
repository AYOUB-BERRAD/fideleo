/**
 * Base 3D de la page d'accueil (FID-111) : rendu, netteté adaptée à l'appareil, onglet masqué,
 * mouvement réduit et perte du contexte graphique.
 *
 * Adapté de Motionsites-AI/claude-skill (`3d-website-builder/assets/stage.js`), licence MIT :
 *
 * Copyright (c) 2026 MotionSites
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import * as THREE from 'three';

export interface FrameState {
  dt: number;
  time: number;
  pointer: { x: number; y: number };
  reduced: boolean;
}

export interface StageParts {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
}

export interface StageOptions {
  canvas: HTMLCanvasElement;
  setup: (parts: StageParts) => void;
  frame: (state: FrameState) => void;
  resize: (size: { width: number; height: number }) => void;
  /** Appelé si la 3D s'arrête après avoir démarré. */
  onLost: () => void;
}

export interface Stage {
  redraw: () => void;
  stop: () => void;
}

const MAX_RATIO = 2;
const MIN_RATIO = 0.75;

/** Renvoie `null` si l'appareil ne sait pas afficher la 3D. */
export function createStage(options: StageOptions): Stage | null {
  const { canvas, setup, frame, resize, onLost } = options;
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  } catch {
    return null;
  }
  renderer.toneMapping = THREE.NeutralToneMapping;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 200);
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  let ratio = Math.min(window.devicePixelRatio || 1, MAX_RATIO);
  let visible = true;
  let stopped = false;
  let dirty = true;
  let raf = 0;
  let last = 0;
  let time = 0;
  let slow = 0;
  let seen = 0;

  function fit() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    resize({ width, height });
    dirty = true;
  }

  function draw(dt: number) {
    const ease = 1 - Math.exp(-dt * 6);
    pointer.x += (pointer.tx - pointer.x) * ease;
    pointer.y += (pointer.ty - pointer.y) * ease;
    frame({ dt, time, pointer, reduced: media.matches });
    renderer.render(scene, camera);
  }

  /** Baisse la netteté quand les images restent lentes ; ne remonte jamais, pour ne pas clignoter. */
  function watch(ms: number) {
    seen += 1;
    if (seen < 40 || ms > 250) return;
    slow = ms > 22 ? slow + 1 : Math.max(0, slow - 0.5);
    if (slow <= 30 || ratio <= MIN_RATIO) return;
    ratio = Math.max(MIN_RATIO, ratio * 0.8);
    slow = 0;
    seen = 0;
    fit();
    draw(0);
  }

  function loop(now: number) {
    raf = 0;
    if (!visible || document.hidden || stopped) return;
    const ms = last ? now - last : 16;
    last = now;
    if (media.matches) {
      if (dirty) {
        dirty = false;
        pointer.tx = 0;
        pointer.ty = 0;
        draw(1);
      }
    } else {
      const dt = Math.min(ms / 1000, 0.05);
      time += dt;
      draw(dt);
      watch(ms);
    }
    raf = requestAnimationFrame(loop);
  }
  const wake = () => {
    if (raf || stopped) return;
    last = 0;
    seen = 0;
    raf = requestAnimationFrame(loop);
  };
  const redraw = () => {
    dirty = true;
  };
  const move = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    pointer.tx = (event.clientX / window.innerWidth) * 2 - 1;
    pointer.ty = (event.clientY / window.innerHeight) * 2 - 1;
  };
  const sizes = new ResizeObserver(() => {
    if (stopped) return;
    fit();
    draw(0);
  });
  const views = new IntersectionObserver(
    (entries) => {
      visible = entries.at(-1)?.isIntersecting ?? true;
      if (visible) wake();
    },
    { rootMargin: '100px' },
  );
  function stop() {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(raf);
    sizes.disconnect();
    views.disconnect();
    window.removeEventListener('pointermove', move);
    window.removeEventListener('scroll', redraw);
    document.removeEventListener('visibilitychange', wake);
    media.removeEventListener('change', redraw);
    canvas.removeEventListener('webglcontextlost', lost);
    scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      (object.geometry as THREE.BufferGeometry).dispose();
      const material = object.material as THREE.MeshStandardMaterial;
      material.map?.dispose();
      material.dispose();
    });
    scene.environment?.dispose();
    renderer.dispose();
  }
  function lost(event: Event) {
    event.preventDefault();
    stop();
    onLost();
  }

  setup({ scene, camera, renderer });
  fit();
  draw(1);
  canvas.addEventListener('webglcontextlost', lost);
  sizes.observe(canvas);
  views.observe(canvas);
  window.addEventListener('pointermove', move, { passive: true });
  window.addEventListener('scroll', redraw, { passive: true });
  document.addEventListener('visibilitychange', wake);
  media.addEventListener('change', redraw);
  wake();
  return { redraw, stop };
}
