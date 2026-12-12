import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const FLOOR = -1.12;
const CEILING = 4.18;
const WALL = 6.85;
const TABLE = 3.4;

function randomSource(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function texture(width, height, paint, { color = true, repeat = false } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  paint(canvas.getContext('2d'), width, height);
  const map = new THREE.CanvasTexture(canvas);
  if (color) map.colorSpace = THREE.SRGBColorSpace;
  if (repeat) map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;
  return map;
}

function walnut() {
  return texture(384, 512, (ctx, w, h) => {
    const random = randomSource(326);
    ctx.fillStyle = '#73503a';
    ctx.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x++) {
      const shade = Math.floor(52 + 29 * random() + 21 * Math.sin(x * 0.13) + 10 * Math.sin(x * 0.57));
      ctx.strokeStyle = 'rgb(' + (shade + 32) + ',' + (shade * 0.68 + 21) + ',' + (shade * 0.42 + 15) + ')';
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      for (let y = 0; y <= h; y += 8) {
        const grain = 4 * Math.sin(y * Math.PI * 2 / h + x * 0.018)
          + 1.8 * Math.sin(y * Math.PI * 6 / h + x * 0.045);
        const px = x + grain;
        if (y === 0) ctx.moveTo(px, 0);
        else ctx.lineTo(px, y);
      }
      ctx.stroke();
    }
    for (let i = 0; i < 1250; i++) {
      ctx.fillStyle = i % 2 ? '#f3bd861b' : '#1a080b23';
      ctx.fillRect(random() * w, random() * h, 0.7, 2 + random() * 14);
    }
  }, { repeat: true });
}

function cloth(seed, base, size = 160) {
  return texture(size, size, (ctx, w, h) => {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, w, h);
    const random = randomSource(seed);
    for (let y = 0; y < h; y += 2) {
      for (let x = 0; x < w; x += 2) {
        ctx.fillStyle = random() < 0.46 ? '#0a080c31' : '#eaded12a';
        ctx.fillRect(x, y, random() + 0.8, 1 + random());
      }
    }
  }, { repeat: true });
}

function rug() {
  return texture(768, 768, (ctx, w) => {
    const random = randomSource(77);
    ctx.fillStyle = '#2c161e';
    ctx.fillRect(0, 0, w, w);
    for (let inset = 17; inset < 125; inset += 12) {
      ctx.strokeStyle = inset % 3 ? '#806248' : '#392326';
      ctx.lineWidth = inset === 17 ? 6 : 1.5;
      ctx.strokeRect(inset, inset, w - inset * 2, w - inset * 2);
    }
    for (let y = 120; y < w - 80; y += 57) {
      for (let x = 120; x < w - 80; x += 57) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.PI / 4);
        ctx.strokeStyle = '#755841';
        ctx.lineWidth = 1;
        ctx.strokeRect(-13, -13, 26, 26);
        ctx.strokeStyle = '#9b6b53';
        ctx.strokeRect(-9, -9, 18, 18);
        ctx.restore();
      }
    }
    for (let i = 0; i < 27000; i++) {
      ctx.fillStyle = i % 2 ? '#edbe8e19' : '#00000038';
      ctx.fillRect(random() * w, random() * w, 1, 1);
    }
  });
}

function landscape(variant) {
  return texture(480, 320, (ctx, w, h) => {
    const random = randomSource(91 + variant * 17);
    const sky = ctx.createLinearGradient(0, 0, 0, h * 0.66);
    sky.addColorStop(0, variant ? '#343c48' : '#2e3e3a');
    sky.addColorStop(0.55, '#7f7770');
    sky.addColorStop(1, variant ? '#c29c7b' : '#bea17c');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);
    const sun = ctx.createRadialGradient(w * 0.68, h * 0.42, 3, w * 0.68, h * 0.42, 43);
    sun.addColorStop(0, '#e8b87ec0');
    sun.addColorStop(1, '#e8b87e00');
    ctx.fillStyle = sun;
    ctx.fillRect(0, 0, w, h * 0.67);
    const ridges = ['#7a7772', '#696d65', '#535b50', '#414d41', '#343b32'];
    ridges.forEach((color, band) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w + 4; x += 4) {
        const slope = Math.sin(x * 0.012 + band * 1.35 + variant) * (18 + band * 3);
        const escarpment = Math.cos(x * 0.042 + band * 0.62) * (6 + band * 1.5);
        ctx.lineTo(x, h * 0.49 + band * 27 + slope + escarpment + random() * 4);
      }
      ctx.lineTo(w, h);
      ctx.fill();
    });
    for (let i = 0; i < 100; i++) {
      const x = random() * w;
      const y = h * 0.79 + random() * h * 0.23;
      const height = 4 + random() * 15;
      ctx.fillStyle = i % 2 ? '#202d28b5' : '#304337cf';
      ctx.beginPath();
      ctx.moveTo(x, y - height);
      ctx.lineTo(x + height * 0.3, y + 2);
      ctx.lineTo(x - height * 0.3, y + 2);
      ctx.fill();
    }
    for (let i = 0; i < 10000; i++) {
      ctx.fillStyle = i % 2 ? '#f3d9aa18' : '#1a1b161d';
      ctx.fillRect(random() * w, random() * h, 1 + random() * 3, 1);
    }
  });
}

function floorboards() {
  const grain = walnut();
  const map = texture(512, 512, (ctx, w, h) => {
    const random = randomSource(8);
    ctx.fillStyle = '#281a1a';
    ctx.fillRect(0, 0, w, h);
    for (let row = 0; row < 8; row++) {
      const offset = (row % 3) * 55;
      for (let x = offset - 170; x < w; x += 170) {
        ctx.save();
        ctx.translate(x + 84, row * 64 + 31);
        ctx.rotate(Math.PI / 2);
        ctx.drawImage(grain.image, random() * 80, 0, 300, 490, -31, -84, 62, 168);
        ctx.fillStyle = 'rgba(24,12,8,' + (0.25 + 0.23 * random()) + ')';
        ctx.fillRect(-31, -84, 62, 168);
        ctx.restore();
      }
    }
  }, { repeat: true });
  map.repeat.set(3, 3);
  grain.dispose();
  return map;
}

function contactShadow() {
  const map = texture(128, 128, (ctx, w) => {
    const gradient = ctx.createRadialGradient(w / 2, w / 2, 4, w / 2, w / 2, w / 2);
    gradient.addColorStop(0, '#12080bcb');
    gradient.addColorStop(0.65, '#12080b50');
    gradient.addColorStop(1, '#12080b00');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, w);
  });
  return new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 });
}

function material(color, roughness, options = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness, ...options });
}

function mesh(parent, material, geometry, x, y, z) {
  const object = new THREE.Mesh(geometry, material);
  object.position.set(x, y, z);
  parent.add(object);
  return object;
}

function box(parent, mat, w, h, d, x, y, z) {
  return mesh(parent, mat, new THREE.BoxGeometry(w, h, d), x, y, z);
}

function cushion(parent, mat, w, h, d, x, y, z, radius) {
  return mesh(parent, mat, new RoundedBoxGeometry(w, h, d, 2, radius), x, y, z);
}

function profile(parent, mat, points, x, y, z, segments = 48) {
  const shape = points.map(([radius, height]) => new THREE.Vector2(radius, height));
  return mesh(parent, mat, new THREE.LatheGeometry(shape, segments), x, y, z);
}

function planes(parent, mat, sizeX, sizeZ, x, y, z) {
  const plane = mesh(parent, mat, new THREE.PlaneGeometry(sizeX, sizeZ), x, y, z);
  plane.rotation.x = -Math.PI / 2;
  return plane;
}

function batch(group) {
  group.updateMatrixWorld(true);
  const byMaterial = new Map();
  for (const object of group.children) {
    if (!object.isMesh || object.material.transparent) continue;
    const source = object.geometry.index ? object.geometry.toNonIndexed() : object.geometry.clone();
    source.applyMatrix4(object.matrix);
    if (!byMaterial.has(object.material)) byMaterial.set(object.material, []);
    byMaterial.get(object.material).push([object, source]);
  }
  for (const [mat, entries] of byMaterial) {
    if (entries.length > 1) {
      const combined = mergeGeometries(entries.map(([, geometry]) => geometry));
      if (combined) {
        for (const [object] of entries) {
          group.remove(object);
          object.geometry.dispose();
        }
        group.add(new THREE.Mesh(combined, mat));
      }
    }
    for (const [, geometry] of entries) geometry.dispose();
  }
}

function buildWall(angle, mat, door, painting) {
  const wall = new THREE.Group();
  const local = { x: 0, z: -WALL };
  box(wall, mat.plaster, WALL * 2, CEILING - FLOOR, 0.22, local.x, (FLOOR + CEILING) / 2, local.z);

  for (let bay = -2; bay <= 2; bay++) {
    const x = bay * 2.67;
    box(wall, mat.darkWood, 2.7, 1.43, 0.14, x, FLOOR + 0.72, -WALL + 0.14);
    box(wall, mat.wood, 2.25, 1.04, 0.052, x, FLOOR + 0.73, -WALL + 0.23);
    box(wall, mat.wood, 0.14, 5.18, 0.26, x + 1.28, 1.51, -WALL + 0.19);
    box(wall, mat.darkWood, 0.31, 0.24, 0.29, x + 1.28, FLOOR + 0.13, -WALL + 0.18);
    if (!door || bay !== 1) {
      box(wall, mat.darkWood, 2.33, 2.22, 0.075, x, 1.62, -WALL + 0.14);
      box(wall, mat.wallCloth, 2.16, 2.05, 0.04, x, 1.62, -WALL + 0.197);
    }
    if (bay % 2 === 0) {
      box(wall, mat.brass, 0.13, 0.64, 0.08, x + 1.28, 1.65, -WALL + 0.36);
      cushion(wall, mat.light, 0.07, 0.515, 0.08, x + 1.28, 1.68, -WALL + 0.415, 0.025);
    }
  }
  for (const [height, thickness] of [[FLOOR + 0.06, 0.13], [0.29, 0.15], [2.78, 0.07], [3.87, 0.19], [4.06, 0.14]]) {
    box(wall, mat.wood, WALL * 2, thickness, 0.29, 0, height, -WALL + 0.14);
  }
  if (door) {
    box(wall, mat.darkWood, 1.8, 3.6, 0.25, 2.67, FLOOR + 1.8, -WALL + 0.30);
    box(wall, mat.wood, 1.49, 3.38, 0.075, 2.67, FLOOR + 1.72, -WALL + 0.46);
    for (const height of [-0.38, 0.88, 1.71]) {
      box(wall, mat.darkWood, 1.15, 0.66, 0.035, 2.67, height, -WALL + 0.51);
    }
    box(wall, mat.brass, 0.13, 0.28, 0.034, 3.13, 0.48, -WALL + 0.52);
    box(wall, mat.brass, 0.19, 0.053, 0.12, 3.09, 0.52, -WALL + 0.585);
  }
  if (painting) {
    box(wall, mat.darkWood, 1.93, 1.42, 0.17, 0, 1.64, -WALL + 0.30);
    box(wall, mat.brass, 1.83, 1.34, 0.085, 0, 1.64, -WALL + 0.389);
    box(wall, mat.wood, 1.72, 1.23, 0.063, 0, 1.64, -WALL + 0.417);
    mesh(wall, painting, new THREE.PlaneGeometry(1.63, 1.12), 0, 1.64, -WALL + 0.451);
  }
  batch(wall);
  wall.rotation.y = angle;
  return wall;
}

function buildBar(mat) {
  const bar = new THREE.Group();
  const z = -5.76;
  box(bar, mat.darkWood, 5.62, 2.97, 0.33, -0.5, 0.43, z - 0.42);
  box(bar, mat.wood, 5.7, 0.17, 0.71, -0.5, 2.02, z - 0.27);
  box(bar, mat.darkWood, 5.97, 1.43, 0.89, -0.5, FLOOR + 0.72, z + 1.23);
  cushion(bar, mat.wood, 6.14, 0.21, 1.08, -0.5, FLOOR + 1.51, z + 1.23, 0.07);
  box(bar, mat.brass, 5.78, 0.035, 0.044, -0.5, FLOOR + 0.2, z + 1.77);
  for (let panel = 0; panel < 6; panel++) {
    const x = -2.95 + panel * 0.98;
    box(bar, mat.wood, 0.89, 1.03, 0.07, x, FLOOR + 0.79, z + 1.68);
    for (let flute = -4; flute <= 4; flute++) {
      box(bar, flute % 2 ? mat.wood : mat.darkWood, 0.038, 0.95, 0.035, x + flute * 0.085, FLOOR + 0.79, z + 1.73);
    }
  }
  for (let row = 0; row < 3; row++) {
    const height = -0.26 + row * 0.73;
    box(bar, mat.wood, 5.47, 0.095, 0.63, -0.5, height, z);
    box(bar, mat.light, 5.16, 0.018, 0.035, -0.5, height + 0.008, z + 0.33);
    for (let i = 0; i < 10; i++) {
      if ((i + row) % 5 === 3) continue;
      const x = -2.9 + i * 0.50;
      const size = 0.83 + ((i * 3 + row) % 6) * 0.045;
      const bottle = profile(bar, mat.bottles[(i + 2 * row) % mat.bottles.length], [
        [0, 0], [0.12, 0], [0.13, 0.04], [0.121, 0.31],
        [0.105, 0.35], [0.055, 0.41], [0.051, 0.54], [0.064, 0.56], [0.064, 0.59], [0, 0.59],
      ], x, height + 0.048, z + 0.09, 14);
      bottle.scale.setScalar(size);
      box(bar, mat.labels[(i + row) % mat.labels.length], 0.148 * size, 0.15 * size, 0.035,
        x, height + 0.20 * size, z + 0.184 * size);
      box(bar, mat.brass, 0.095 * size, 0.013, 0.015, x, height + 0.207 * size, z + 0.21 * size);
    }
  }
  for (let i = 0; i < 4; i++) {
    const x = 1.10 + i * 0.24;
    profile(bar, mat.glass, [[0, 0], [0.09, 0], [0.10, 0.04], [0.11, 0.24], [0.105, 0.252],
      [0.093, 0.243], [0.079, 0.042], [0, 0.04]], x, FLOOR + 1.62, z + 1.22, 16);
  }
  batch(bar);
  return bar;
}

function buildChair(mat, angle, radius) {
  const chair = new THREE.Group();
  const position = new THREE.Vector3(Math.sin(angle) * radius, 0, Math.cos(angle) * radius);
  // The chair faces the centre, with its back outside the circle of players.
  cushion(chair, mat.leather, 1.34, 0.30, 1.04, 0, -0.57, -0.38, 0.14);
  cushion(chair, mat.leather, 1.39, 1.22, 0.28, 0, 0.13, -0.93, 0.13).rotation.x = -0.10;
  cushion(chair, mat.leather, 1.12, 0.96, 0.17, 0, 0.14, -0.81, 0.08).rotation.x = -0.10;
  for (const x of [-0.61, 0.61]) {
    cushion(chair, mat.darkLeather, 0.22, 0.33, 1.09, x, -0.26, -0.40, 0.085);
    cushion(chair, mat.wood, 0.11, 0.43, 0.13, x, -0.89, 0.01, 0.025);
    cushion(chair, mat.wood, 0.11, 0.45, 0.13, x, -0.88, -0.83, 0.025);
    box(chair, mat.brass, 0.115, 0.055, 0.135, x, -1.08, 0.01);
    box(chair, mat.brass, 0.115, 0.055, 0.135, x, -1.08, -0.83);
  }
  for (const x of [-0.29, 0, 0.29]) {
    for (const y of [-0.04, 0.30]) {
      mesh(chair, mat.darkLeather, new THREE.SphereGeometry(0.045, 8, 5), x, y, -0.717).scale.z = 0.35;
    }
  }
  planes(chair, mat.shadow, 2.4, 2.55, 0, FLOOR + 0.022, -0.46);
  batch(chair);
  chair.position.copy(position);
  chair.rotation.y = angle + Math.PI;
  return chair;
}

function buildTable(mat) {
  const table = new THREE.Group();
  planes(table, mat.shadow, 7.7, 7.7, 0, FLOOR + 0.019, 0);
  profile(table, mat.darkWood, [
    [0, FLOOR + 0.03], [0.9, FLOOR + 0.03], [1.01, FLOOR + 0.08], [0.96, FLOOR + 0.20],
    [0.73, FLOOR + 0.24], [0.55, -0.38], [0.85, -0.25], [0.91, -0.14], [0, -0.14],
  ], 0, 0, 0, 64);
  for (let i = 0; i < 4; i++) {
    const angle = i * Math.PI / 2 + Math.PI / 4;
    const leg = cushion(table, mat.wood, 2.16, 0.24, 0.33,
      Math.cos(angle) * 1.08, FLOOR + 0.15, Math.sin(angle) * 1.08, 0.08);
    leg.rotation.y = -angle;
  }
  profile(table, mat.wood, [
    [0, -0.24], [3.16, -0.24], [3.25, -0.21], [3.34, -0.10],
    [TABLE, 0.04], [TABLE, 0.12], [3.35, 0.18], [3.13, 0.18], [3.04, 0.145],
  ], 0, 0, 0, 96);
  profile(table, mat.leather, [[3.01, 0.171], [3.045, 0.236], [3.105, 0.254],
    [3.23, 0.248], [3.30, 0.219], [3.34, 0.16]], 0, 0, 0, 96);
  profile(table, mat.brass, [[3.391, 0.063], [3.404, 0.077], [3.402, 0.093], [3.394, 0.101]], 0, 0, 0, 96);
  const felt = mesh(table, mat.felt, new THREE.CircleGeometry(3.045, 96), 0, 0.185, 0);
  felt.rotation.x = -Math.PI / 2;
  const inlay = mesh(table, mat.inlay, new THREE.RingGeometry(2.94, 2.95, 96), 0, 0.187, 0);
  inlay.rotation.x = -Math.PI / 2;
  // Lathe geometries and planar pieces share materials and UVs.
  batch(table);
  return table;
}

function buildCeiling(mat) {
  const ceiling = new THREE.Group();
  box(ceiling, mat.plaster, WALL * 2, 0.15, WALL * 2, 0, CEILING + 0.04, 0);
  for (let i = -2; i <= 2; i++) {
    box(ceiling, mat.darkWood, WALL * 2, 0.21, 0.19, 0, CEILING - 0.11, i * 2.95);
    box(ceiling, mat.darkWood, 0.19, 0.21, WALL * 2, i * 2.95, CEILING - 0.11, 0);
  }
  const shadeY = 3.37;
  for (const x of [-0.96, 0.96]) {
    box(ceiling, mat.brass, 0.035, CEILING - shadeY, 0.035, x, (CEILING + shadeY) / 2, 0);
  }
  cushion(ceiling, mat.darkWood, 3.5, 0.19, 0.91, 0, shadeY, 0, 0.085);
  cushion(ceiling, mat.brass, 3.42, 0.06, 0.84, 0, shadeY - 0.1, 0, 0.028);
  cushion(ceiling, mat.light, 3.27, 0.036, 0.68, 0, shadeY - 0.132, 0, 0.016);
  batch(ceiling);
  return ceiling;
}

export function addClubEnvironment(scene, seatCount, seatRadius) {
  const grain = walnut();
  const feltMap = cloth(132, '#457455', 256);
  feltMap.repeat.set(13, 13);
  const leather = cloth(452, '#6d3e2e');
  const wall = cloth(217, '#395451');
  wall.repeat.set(4, 8);
  const mat = {
    wood: material('#baa185', 0.55, { map: grain, bumpMap: grain, bumpScale: 0.018 }),
    darkWood: material('#765949', 0.63, { map: grain }),
    floor: material('#a9876a', 0.63, { map: floorboards() }),
    plaster: material('#524437', 0.87),
    wallCloth: material('#b4c6b8', 0.98, { map: wall }),
    leather: material('#be9c8b', 0.63, { map: leather, bumpMap: leather, bumpScale: 0.01 }),
    darkLeather: material('#795448', 0.72, { map: leather }),
    felt: material('#8cae8c', 1, { map: feltMap, bumpMap: feltMap, bumpScale: 0.0025 }),
    rug: material('#efe0d2', 1, { map: rug() }),
    brass: material('#ce9e58', 0.35, { metalness: 0.55 }),
    inlay: material('#af9157', 0.75),
    shadow: contactShadow(),
    light: material('#dab582', 0.66, { emissive: '#ffb162', emissiveIntensity: 1.4 }),
    bottles: ['#67693b', '#a76231', '#344f42', '#735133', '#74827b'].map((color) => material(color, 0.23, { metalness: 0.14 })),
    labels: ['#dcceaa', '#8e4438', '#cdcab3'].map((color) => material(color, 0.93)),
    glass: material('#a8aead', 0.14, { transparent: true, opacity: 0.34, depthWrite: false }),
  };
  const room = new THREE.Group();
  planes(room, mat.floor, WALL * 2, WALL * 2, 0, FLOOR, 0);
  planes(room, mat.rug, 10.1, 10.1, 0, FLOOR + 0.014, 0);
  for (let side = 0; side < 4; side++) {
    const painting = side === 1 ? null : material('#ece0c8', 0.94, { map: landscape(side % 2) });
    room.add(buildWall(side * Math.PI / 2, mat, side === 2, painting));
  }
  const bar = buildBar(mat);
  bar.rotation.y = Math.PI / 2;
  room.add(bar, buildCeiling(mat), buildTable(mat));
  for (let i = 0; i < seatCount; i++) room.add(buildChair(mat, -(i / seatCount) * Math.PI * 2, seatRadius));

  const fill = new THREE.HemisphereLight('#ffe3bd', '#8d7e74', 2.03);
  const key = new THREE.SpotLight('#ffe5c3', 15, 16, Math.PI / 2.7, 0.82, 1.1);
  key.position.set(0, 3.19, 0);
  key.target.position.y = -0.12;
  const barLight = new THREE.PointLight('#fdb479', 7.8, 8, 1.7);
  barLight.position.set(-5.04, 1.53, 0.5);
  const bounce = new THREE.PointLight('#f8c685', 4.5, 12, 1.45);
  bounce.position.set(4.0, 2.4, 3.8);
  scene.add(room, fill, key, key.target, barLight, bounce, new THREE.AmbientLight('#cfbda5', 0.34));
}
