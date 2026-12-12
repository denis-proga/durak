import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { cardGeometry } from './cardGeometry';

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const fingers = ['Index', 'Middle', 'Ring', 'Pinky'];

function pointBone(bone, child, direction) {
  if (!bone || !child) return;
  const origin = bone.getWorldPosition(new THREE.Vector3());
  const axis = child.getWorldPosition(new THREE.Vector3()).sub(origin).normalize();
  const delta = new THREE.Quaternion().setFromUnitVectors(axis, direction.clone().normalize());
  const world = bone.getWorldQuaternion(new THREE.Quaternion());
  const parent = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.copy(parent.invert().multiply(delta).multiply(world));
  bone.updateWorldMatrix(false, true);
}

function disposeModel(scene) {
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  scene.traverse((object) => {
    if (object.geometry) geometries.add(object.geometry);
    if (!object.material) return;
    for (const material of [object.material].flat()) {
      materials.add(material);
      for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
    }
    if (object.isSkinnedMesh) object.skeleton.dispose();
  });
  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((material) => material.dispose());
  textures.forEach((texture) => texture.dispose());
}

export async function makeSeatedAvatar(character, backTexture) {
  const { scene } = await loader.loadAsync(import.meta.env.BASE_URL + 'avatars/' + character.id + '.glb');
  const bones = new Map();
  const faces = [];
  scene.traverse((object) => {
    if (object.isBone) bones.set(object.name.replace(/^mixamorig:?/i, ''), object);
    if (object.isSkinnedMesh) object.frustumCulled = false;
    if (object.morphTargetDictionary?.eyeBlinkLeft !== undefined) faces.push(object);
  });
  const bone = (name) => bones.get(name);
  const hips = bone('Hips');
  const rightHand = bone('RightHand');
  if (!hips || !rightHand) {
    disposeModel(scene);
    throw new Error('Unrecognized character rig');
  }
  scene.scale.setScalar(character.gender === 'f' ? 1.53 : 1.59);
  scene.updateMatrixWorld(true);
  scene.position.copy(new THREE.Vector3(0, -0.32, -0.21).sub(hips.getWorldPosition(new THREE.Vector3())));
  scene.updateMatrixWorld(true);

  const world = (x, y, z) => new THREE.Vector3(x, y, z);
  const arms = [];
  const spine = bone('Spine');
  const head = bone('Head');
  pointBone(spine, bone('Spine1'), world(0, 1, 0.13));
  for (const side of ['Left', 'Right']) {
    const sideOf = (name) => bone(side + name);
    const upperLeg = sideOf('UpLeg');
    const leg = sideOf('Leg');
    const foot = sideOf('Foot');
    const sign = upperLeg.getWorldPosition(world(0, 0, 0)).x < 0 ? -1 : 1;
    pointBone(upperLeg, leg, world(sign * 0.16, -0.03, 1));
    pointBone(leg, foot, world(sign * 0.02, -1, 0.04));
    pointBone(foot, sideOf('ToeBase'), world(0, -0.24, 1));

    const arm = sideOf('Arm');
    const forearm = sideOf('ForeArm');
    const hand = sideOf('Hand');
    const knuckle = sideOf('HandMiddle1');
    pointBone(arm, forearm, world(sign * 0.21, -1, 0.19));
    pointBone(forearm, hand, world(-sign * 0.68, 0.47, 0.86));
    pointBone(hand, knuckle, world(-sign * 0.67, 0.23, 0.63));
    for (const finger of fingers) {
      const joint = sideOf('Hand' + finger + '1');
      const bend = sideOf('Hand' + finger + '2');
      const tip = sideOf('Hand' + finger + '3');
      pointBone(joint, bend, world(-sign * 0.57, 0.23, 0.66));
      pointBone(bend, tip, world(-sign * 0.54, -0.16, 0.48));
    }
    const rest = [arm, forearm, hand].map((joint) => joint.quaternion.clone());
    pointBone(arm, forearm, world(sign * 0.14, -0.52, 0.76));
    pointBone(forearm, hand, world(-sign * 0.44, 0.12, 1));
    pointBone(hand, knuckle, world(-sign * 0.11, -0.19, 1));
    const reach = [arm, forearm, hand].map((joint) => joint.quaternion.clone());
    for (let joint = 0; joint < rest.length; joint++) [arm, forearm, hand][joint].quaternion.copy(rest[joint]);
    arms.push({ joints: [arm, forearm, hand], rest, reach });
  }

  const cards = new THREE.Group();
  const palm = rightHand.getWorldPosition(world(0, 0, 0));
  const middle = bone('RightHandMiddle1').getWorldPosition(world(0, 0, 0));
  cards.position.copy(palm.lerp(middle, 0.88)).add(world(0.018, 0.05, 0.018));
  const backs = new THREE.MeshBasicMaterial({ map: backTexture, side: THREE.DoubleSide });
  const plane = cardGeometry(0.18, 0.25);
  for (let index = 0; index < 5; index++) {
    const card = new THREE.Mesh(plane, backs);
    cards.add(card);
  }
  scene.updateMatrixWorld(true);
  rightHand.attach(cards);

  const phase = [...character.id].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) * 0.27;
  const headBase = head?.quaternion.clone();
  const spineBase = spine?.quaternion.clone();
  const tilt = new THREE.Quaternion();
  const turn = new THREE.Euler();
  let actionStarted = -Infinity;
  let bothHands = false;
  let visibleCount = -1;

  function update(now, count) {
    const time = now * 0.001 + phase;
    const blinkCycle = time % (4.6 + (phase % 1.8));
    const blink = Math.max(0, 1 - Math.abs(blinkCycle - 0.125) / 0.125);
    for (const face of faces) {
      const shapes = face.morphTargetDictionary;
      face.morphTargetInfluences[shapes.eyeBlinkLeft] = blink;
      if (shapes.eyeBlinkRight !== undefined) face.morphTargetInfluences[shapes.eyeBlinkRight] = blink;
    }
    if (head) head.quaternion.copy(headBase).multiply(tilt.setFromEuler(turn.set(
      Math.sin(time * 0.87) * 0.035, Math.sin(time * 0.46) * 0.075, Math.sin(time * 0.67) * 0.025,
    )));
    if (spine) spine.quaternion.copy(spineBase).multiply(tilt.setFromEuler(turn.set(
      Math.sin(time * 1.65) * 0.014, Math.sin(time * 0.52) * 0.018, 0,
    )));
    const progress = (now - actionStarted) / 560;
    const gesture = progress > 0 && progress < 1 ? Math.sin(Math.PI * progress) ** 2 : 0;
    arms.forEach(({ joints, rest, reach }, i) => {
      const amount = i === 1 || bothHands ? gesture : 0;
      joints.forEach((joint, j) => joint.quaternion.copy(rest[j]).slerp(reach[j], amount));
    });
    const fanCount = Math.min(5, count);
    if (fanCount !== visibleCount) {
      visibleCount = fanCount;
      cards.children.forEach((card, index) => {
        const offset = index - (fanCount - 1) / 2;
        card.visible = index < fanCount;
        card.position.set(offset * 0.040, 0.074 - Math.abs(offset) * 0.007, index * 0.002);
        card.rotation.set(-0.15, 0, -offset * 0.14);
      });
    }
  }

  return {
    scene,
    update,
    handPosition: () => rightHand.getWorldPosition(world(0, 0, 0)),
    play(now, action) {
      actionStarted = now;
      bothHands = action === 'take';
    },
    dispose() {
      cards.removeFromParent();
      plane.dispose();
      backs.dispose();
      disposeModel(scene);
    },
  };
}
