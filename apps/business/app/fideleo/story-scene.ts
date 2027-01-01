/**
 * Accueil public en 3D (FID-111). Chargé à part, après l'affichage du titre : la carte, les tampons
 * et la tasse sont construits en code, aucun modèle ni image n'est téléchargé.
 */
import * as THREE from 'three';
import {
  colors,
  drawBack,
  drawFoot,
  drawFront,
  fanLooks,
  mainLook,
  spot,
  type SampleCard,
} from './story-art';
import { progress, show } from './story-progress';
import { createStage, type FrameState, type StageParts } from './story-stage';

const W = 4,
  H = 6.2,
  D = 0.16; // la carte, en unités de scène (10 = hauteur d'écran)
const C = colors;

type Keys = ReadonlyArray<readonly [number, number]>;
type Five = readonly [number, number, number, number, number];
const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** Valeur à l'avancement `p`, adoucie entre deux clés. */
function keys(p: number, list: Keys): number {
  let [from, value] = list[0]!;
  if (p <= from) return value;
  for (const [to, next] of list.slice(1)) {
    if (p <= to) {
      const t = (p - from) / (to - from);
      return value + (next - value) * t * t * (3 - 2 * t);
    }
    from = to;
    value = next;
  }
  return value;
}
/** Cinq arrêts (une valeur par scène), avec un palier à chaque arrêt. */
const rest = (p: number, v: Five) =>
  keys(p, [
    [0.03, v[0]],
    [0.19, v[1]],
    [0.29, v[1]],
    [0.43, v[2]],
    [0.55, v[2]],
    [0.67, v[3]],
    [0.79, v[3]],
    [0.93, v[4]],
  ]);

const rounded = (w: number, h: number, r: number) => {
  const s = new THREE.Shape(),
    x = w / 2,
    y = h / 2;
  s.moveTo(-x + r, -y)
    .lineTo(x - r, -y)
    .absarc(x - r, -y + r, r, -Math.PI / 2, 0)
    .lineTo(x, y - r)
    .absarc(x - r, y - r, r, 0, Math.PI / 2);
  s.lineTo(-x + r, y)
    .absarc(-x + r, y - r, r, Math.PI / 2, Math.PI)
    .lineTo(-x, -y + r)
    .absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5);
  return s;
};
/** Dessin 2D posé sur une face de la carte. */
function face(w: number, draw: (g: CanvasRenderingContext2D) => void) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = Math.round((w * H) / W);
  const g = c.getContext('2d')!;
  g.scale(w / 400, w / 400);
  draw(g);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
function makeCard(
  geo: THREE.BufferGeometry,
  plane: THREE.BufferGeometry,
  sample: SampleCard,
  look: typeof mainLook,
  real: boolean,
) {
  const g = new THREE.Group();
  g.add(
    new THREE.Mesh(
      geo,
      new THREE.MeshPhysicalMaterial({
        color: real ? C.turquoise : look.bg,
        roughness: 0.35,
        clearcoat: 0.6,
        clearcoatRoughness: 0.25,
      }),
    ),
  );
  const f = new THREE.Mesh(
    plane,
    new THREE.MeshPhysicalMaterial({
      map: face(real ? 1200 : 640, drawFront(sample, look, real)),
      roughness: 0.5,
      clearcoat: 0.35,
      clearcoatRoughness: 0.3,
    }),
  );
  f.position.z = D / 2 + 0.032;
  g.add(f);
  return g;
}

type Pairs = ReadonlyArray<readonly [number, number]>;
const points = (list: Pairs) => list.map(([x, y]) => new THREE.Vector2(x, y));
/** Avancement auquel tombent les tampons manquants : trois au scan, le dernier avec la récompense. */
const landings = [0.4, 0.44, 0.48, 0.59];

/** Démarre la scène dans `root` ; renvoie l'arrêt, ou `null` sans 3D possible. */
export function startStory(
  root: HTMLElement,
  main: SampleCard,
  others: readonly SampleCard[],
  onLost: () => void,
): (() => void) | null {
  const box = root.querySelector<HTMLElement>('.story__stage')!,
    canvas = root.querySelector('canvas')!;
  const words = [...root.querySelectorAll('.story__line em')] as [HTMLElement, HTMLElement];
  const lines = [...root.querySelectorAll('.story__line')] as [HTMLElement, HTMLElement];
  const coins: Array<{ group: THREE.Group; x: number; y: number }> = [];
  const fan: Array<{ group: THREE.Group; slot: number }> = [];
  let hero: THREE.Group, card: THREE.Group, cup: THREE.Group;
  let note: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>,
    shadow: typeof note,
    beam: typeof note;
  let gap: [number, number] = [0, 1],
    slot: [number, number] = [0.6, 3];
  let portrait = false,
    half = 8,
    eased: number | null = null;

  function setup({ scene, camera, renderer }: StageParts) {
    camera.position.z = 5 / Math.tan((13 * Math.PI) / 180);
    const room = new THREE.Scene();
    room.background = new THREE.Color('#5f7476');
    const lamp = (x: number, y: number, z: number, w: number, h: number, power: number) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(power, power, power),
          side: THREE.DoubleSide,
        }),
      );
      m.position.set(x, y, z);
      m.lookAt(0, 0, 0);
      room.add(m);
    };
    lamp(-5, 7, 5, 7, 4, 5);
    lamp(9, 1, 3, 2, 9, 4);
    lamp(-9, -1, 2, 1.5, 8, 2.5);
    lamp(0, -7, 4, 8, 2, 1);
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(room, 0.03).texture;
    scene.environmentIntensity = 1;
    const key = new THREE.DirectionalLight('#ffffff', 2.5);
    key.position.set(-4, 7, 9);
    scene.add(key);

    const geo = new THREE.ExtrudeGeometry(rounded(W - 0.06, H - 0.06, 0.36), {
      depth: D,
      bevelSize: 0.03,
      bevelThickness: 0.03,
      bevelSegments: 4,
      curveSegments: 20,
    });
    geo.translate(0, 0, -D / 2);
    const plane = new THREE.ShapeGeometry(rounded(W - 0.06, H - 0.06, 0.36), 20),
      at = plane.getAttribute('position'),
      uv = plane.getAttribute('uv');
    for (let i = 0; i < at.count; i++) uv.setXY(i, at.getX(i) / W + 0.5, at.getY(i) / H + 0.5);

    hero = new THREE.Group();
    scene.add(hero);
    card = makeCard(geo, plane, main, mainLook, true);
    hero.add(card);
    const b = new THREE.Mesh(
      plane,
      new THREE.MeshPhysicalMaterial({
        map: face(1200, drawBack(main.business)),
        roughness: 0.5,
        clearcoat: 0.35,
      }),
    );
    b.rotation.y = Math.PI;
    b.position.z = -D / 2 - 0.032;
    card.add(b);

    // Bas de la carte à part : il reste vide sous le grand titre, puis apparaît.
    note = new THREE.Mesh(
      plane,
      new THREE.MeshBasicMaterial({
        map: face(1200, (g) => drawFoot(g, main.reward, mainLook)),
        transparent: true,
        toneMapped: false,
      }),
    );
    note.position.z = D / 2 + 0.036;
    card.add(note);

    // Les tampons : de vraies pièces posées sur la carte.
    const r = 0.28,
      coinGeo = new THREE.LatheGeometry(
        points([
          [0, 0],
          [r, 0],
          [r, 0.07],
          [r - 0.03, 0.1],
          [r - 0.06, 0.1],
          [r - 0.08, 0.08],
          [0, 0.08],
        ]),
        48,
      ).rotateX(Math.PI / 2);
    const coinMat = new THREE.MeshPhysicalMaterial({
        color: C.jaune,
        roughness: 0.3,
        clearcoat: 0.7,
      }),
      tickMat = new THREE.MeshStandardMaterial({ color: C.encre, roughness: 0.5 });
    const tick = new THREE.Shape(
      points([
        [-0.13, 0],
        [-0.09, 0.045],
        [-0.03, -0.015],
        [0.1, 0.115],
        [0.14, 0.07],
        [-0.03, -0.1],
      ]),
    );
    const tickGeo = new THREE.ExtrudeGeometry(tick, { depth: 0.02, bevelEnabled: false });
    for (let i = 0; i < main.stamps; i++) {
      const c = new THREE.Group(),
        t = new THREE.Mesh(tickGeo, tickMat),
        [x, y] = spot(i, main.stamps);
      t.position.z = 0.08;
      c.add(new THREE.Mesh(coinGeo, coinMat), t);
      card.add(c);
      coins.push({ group: c, x: (x / 400 - 0.5) * W, y: (0.5 - y / 620) * H });
    }

    // La tasse offerte, tournée en code.
    cup = new THREE.Group();
    cup.position.set(0.8, -1.9, D / 2 + 0.04);
    card.add(cup);
    const white = new THREE.MeshPhysicalMaterial({
        color: '#ffffff',
        roughness: 0.22,
        clearcoat: 1,
        side: THREE.DoubleSide,
      }),
      teal = new THREE.MeshPhysicalMaterial({
        color: C.turquoise,
        roughness: 0.25,
        clearcoat: 1,
        side: THREE.DoubleSide,
      });
    const lathe = (pts: Pairs, mat: THREE.Material) => {
      const m = new THREE.Mesh(
        new THREE.LatheGeometry(new THREE.SplineCurve(points(pts)).getPoints(60), 64),
        mat,
      );
      m.rotation.x = Math.PI / 2;
      cup.add(m);
    };
    lathe(
      [
        [0, 0.03],
        [0.5, 0.03],
        [0.75, 0.08],
        [1.05, 0.2],
        [1.07, 0.23],
        [1.03, 0.24],
        [0.7, 0.13],
        [0.3, 0.1],
        [0, 0.1],
      ],
      teal,
    );
    lathe(
      [
        [0.3, 0.12],
        [0.42, 0.16],
        [0.6, 0.4],
        [0.7, 0.8],
        [0.74, 1.15],
        [0.72, 1.18],
        [0.69, 1.14],
        [0.65, 0.8],
        [0.54, 0.42],
        [0.3, 0.24],
        [0, 0.22],
      ],
      white,
    );
    const coffee = new THREE.Mesh(
      new THREE.CircleGeometry(0.675, 48),
      new THREE.MeshPhysicalMaterial({ color: '#3a1c0e', roughness: 0.2, clearcoat: 1 }),
    );
    coffee.position.z = 1.0;
    cup.add(coffee);
    const foam = new THREE.Mesh(
      new THREE.RingGeometry(0.58, 0.68, 48),
      new THREE.MeshStandardMaterial({ color: '#b67a45', roughness: 0.6 }),
    );
    foam.position.z = 1.004;
    cup.add(foam);
    const handle = new THREE.Mesh(
      new THREE.TorusGeometry(0.27, 0.07, 16, 40, Math.PI * 1.15),
      white,
    );
    handle.rotation.set(Math.PI / 2, 0, -Math.PI * 0.575);
    handle.rotation.order = 'XYZ';
    handle.position.set(0.68, 0, 0.72);
    cup.add(handle);

    // Le trait du scan.
    const s = document.createElement('canvas');
    s.width = 4;
    s.height = 64;
    const sg = s.getContext('2d')!,
      fade = sg.createLinearGradient(0, 0, 0, 64);
    fade.addColorStop(0, 'rgba(120,240,245,0)');
    fade.addColorStop(0.9, 'rgba(120,240,245,.55)');
    fade.addColorStop(0.92, '#fff');
    fade.addColorStop(1, '#fff');
    sg.fillStyle = fade;
    sg.fillRect(0, 0, 4, 64);
    beam = new THREE.Mesh(
      new THREE.PlaneGeometry(W - 0.06, 1.3),
      new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture(s),
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    beam.position.z = D / 2 + 0.16;
    card.add(beam);

    // Ombre douce derrière la carte.
    const sc = document.createElement('canvas');
    sc.width = 256;
    sc.height = 384;
    const g = sc.getContext('2d')!;
    // Seule l'ombre du rectangle tombe dans l'image (`filter` manque à Safari).
    g.shadowColor = '#021112';
    g.shadowBlur = 44;
    g.shadowOffsetX = 600;
    g.beginPath();
    g.roundRect(52 - 600, 52, 152, 280, 20);
    g.fill();
    shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(W * 1.68, H * 1.37),
      new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture(sc),
        transparent: true,
        depthWrite: false,
      }),
    );
    shadow.renderOrder = -1;
    scene.add(shadow);

    // Les huit autres métiers, rangés derrière jusqu'à l'éventail.
    others.forEach((sample, i) => {
      const group = makeCard(geo, plane, sample, fanLooks[i % fanLooks.length]!, false);
      card.add(group);
      fan.push({ group, slot: (Math.floor(i / 2) + 1) * (i % 2 ? 1 : -1) });
    });
  }

  function resize({ width, height }: { width: number; height: number }) {
    portrait = width <= 860;
    half = (5 * width) / height;
    const unit = 10 / height;
    // Ordinateur : la carte se glisse entre « Tes » et « clients ».
    const before = words[0].getBoundingClientRect();
    const after = words[1].getBoundingClientRect();
    gap = [
      ((before.right + after.left) / 2 - width / 2) * unit,
      (after.left - before.right) * unit,
    ];
    // Téléphone : elle se place entre les deux lignes du titre.
    const top = lines[0].getBoundingClientRect().bottom + 4;
    const tall = (lines[1].getBoundingClientRect().bottom + 6 - top) * unit;
    slot = [
      Math.min(0.74, half * 0.3, tall / (H + 0.5)),
      5 - (top - box.getBoundingClientRect().top) * unit,
    ];
  }

  function frame({ dt, time, pointer, reduced }: FrameState) {
    const target = progress(root);
    eased = eased === null || reduced ? target : eased + (target - eased) * (1 - Math.exp(-dt * 7));
    const p = eased,
      t = reduced ? 0 : time,
      x = portrait ? 0 : half * 0.47,
      x0 = portrait ? 0 : gap[0];
    const size = portrait ? Math.min(0.74, half * 0.3) : Math.min(1, half * 0.15),
      size0 = portrait ? slot[0] : Math.min(1, gap[1] / 4.7);
    const fanScale = portrait ? Math.min(0.62, half * 0.25) : Math.min(0.74, half * 0.1);
    const turn = Math.PI * 2;
    hero.position.set(
      rest(p, [x0, x, x, x * 0.98, 0]),
      rest(
        p,
        portrait ? [slot[1] - size0 * 3.3, 1.5, 1.5, 1.1, -1.7] : [0.72, -0.2, 0.1, -0.5, -1.35],
      ) +
        Math.sin(t * 0.9) * 0.05,
      rest(p, [0, 0, 0, 0, 0.9]),
    );
    hero.scale.setScalar(
      rest(
        p,
        portrait
          ? [size0, size * 1.02, size * 1.05, size * 1.08, fanScale]
          : [size0, size * 1.15, size * 1.2, size * 1.3, fanScale],
      ),
    );
    card.rotation.set(
      rest(p, [0.06, 0.05, -0.85, -0.95, 0]) + pointer.y * 0.1,
      rest(p, [-0.28, Math.PI - 0.42, turn, turn, turn]) + pointer.x * 0.16,
      rest(p, [0.07, 0.06, 0.42, -0.3, 0]) + Math.sin(t * 0.7) * 0.012,
    );

    const facing = Math.cos(card.rotation.y);
    shadow.position.set(hero.position.x + 0.35, hero.position.y - 0.75 * hero.scale.x, -1.6);
    shadow.rotation.set(card.rotation.x * 0.9, 0, card.rotation.z * Math.sign(facing));
    shadow.scale.set(hero.scale.x * Math.max(0.12, Math.abs(facing)), hero.scale.x, 1);
    shadow.material.opacity = rest(p, [0.5, 0.25, 0.4, 0.4, 0]);

    note.material.opacity = keys(p, [
      [0.06, 0],
      [0.16, 1],
    ]);
    let landed = main.filled;
    coins.forEach(({ group: c, x: cx, y: cy }, i) => {
      const start = i < main.filled ? -1 : (landings[i - main.filled] ?? 0.59);
      const k = clamp((p - start) / 0.05),
        e = 1 - (1 - k) ** 3;
      if (i >= main.filled && k >= 0.8) landed = i + 1;
      const hop = Math.sin(Math.PI * clamp((p - 0.645 - i * 0.004) / 0.05)) * 0.7;
      c.visible = k > 0;
      c.position.set(cx, cy, D / 2 + 0.03 + (1 - e) * 4.5 + hop);
      c.rotation.x = (1 - e) * 5;
      c.scale.setScalar(Math.min(1, k * 4));
    });
    const q = clamp((p - 0.625) / 0.07) * (1 - clamp((p - 0.8) / 0.05)),
      pop = q <= 0 ? 0 : 1 + 2.7 * (q - 1) ** 3 + 1.7 * (q - 1) ** 2;
    cup.visible = pop > 0.001;
    cup.scale.setScalar(Math.max(0.001, pop * 1.12));
    cup.rotation.z = -0.5 + (1 - q) * 2.5;
    const scan = clamp((p - 0.38) / 0.04) * (1 - clamp((p - 0.55) / 0.03));
    beam.visible = scan > 0;
    beam.material.opacity = scan;
    beam.position.y = 0.6 - ((t * 0.45) % 1) * 2.6 + 0.9;
    if (reduced) beam.position.y = 0.2;

    const open = clamp((p - 0.81) / 0.13),
      o = 1 - (1 - open) ** 3,
      step = portrait ? 0.19 : 0.225,
      reach = (portrait ? 5.6 : 9.2) / fanScale;
    for (const { group: c, slot: place } of fan) {
      const a = place * step * o,
        n = Math.abs(place);
      c.visible = open > 0;
      c.rotation.z = -a;
      c.position.set(
        Math.sin(a) * reach,
        (Math.cos(a) - 1) * reach,
        place * 0.27 * o - (1 - o) * n * 0.05,
      );
    }

    show(root, p, landed);
  }

  const stage = createStage({ canvas, setup, frame, resize, onLost });
  return stage ? stage.stop : null;
}
