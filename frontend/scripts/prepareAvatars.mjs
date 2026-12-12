import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const source = resolve(process.argv[2] || '.venv/durak-avatar-source');
const output = resolve(process.argv[3] || 'frontend/public/avatars');
const requireTools = createRequire(join(source, 'package.json'));
const { NodeIO } = requireTools('@gltf-transform/core');
const { ALL_EXTENSIONS } = requireTools('@gltf-transform/extensions');
const { dedup, meshopt, prune, textureCompress } = requireTools('@gltf-transform/functions');
const { MeshoptEncoder, MeshoptDecoder } = requireTools('meshoptimizer');
const sharp = requireTools('sharp');

const sourceModels = {
  amir: 'marcus_formal.glb',
  mei: 'mei_casual.glb',
  oksana: 'olivia_smart.glb',
  jack: 'daniel_formal.glb',
  lukas: 'leo_smart.glb',
  lucia: 'sophia_formal.glb',
};
const clothing = new Set(['Body', 'Hair', 'Shoes', 'Outfit_original', 'Skin_original']);
const expressions = new Set(['eyeBlinkLeft', 'eyeBlinkRight', 'mouthSmileLeft', 'mouthSmileRight']);

await mkdir(output, { recursive: true });
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });

for (const [id, file] of Object.entries(sourceModels)) {
  const document = await io.read(join(source, file));
  const root = document.getRoot();
  for (const animation of root.listAnimations()) {
    for (const channel of animation.listChannels()) channel.dispose();
    for (const sampler of animation.listSamplers()) sampler.dispose();
    animation.dispose();
  }
  for (const node of root.listNodes()) {
    if (node.getMesh() && !clothing.has(node.getName())) node.dispose();
  }
  for (const mesh of root.listMeshes()) {
    const names = mesh.getExtras().targetNames;
    if (!Array.isArray(names)) continue;
    for (const primitive of mesh.listPrimitives()) {
      primitive.listTargets().forEach((target, index) => {
        if (!expressions.has(names[index])) primitive.removeTarget(target);
      });
    }
    mesh.setExtras({ ...mesh.getExtras(), targetNames: names.filter((name) => expressions.has(name)) });
    const weights = mesh.getWeights();
    if (weights.length) mesh.setWeights(weights.filter((_, index) => expressions.has(names[index])));
  }
  await document.transform(
    prune(), dedup(),
    textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [768, 768], quality: 83 }),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  const binary = await io.writeBinary(document);
  await writeFile(join(output, id + '.glb'), binary);
  const portrait = file.split('_')[0] + '.jpg';
  await sharp(join(source, portrait)).resize(144, 144, { fit: 'cover' })
    .webp({ quality: 87 }).toFile(join(output, id + '.webp'));
  console.log(id, Math.round(binary.byteLength / 1024) + ' KiB');
}

await writeFile(join(output, 'THIRD_PARTY_NOTICES.md'), await readFile(join(source, 'THIRD_PARTY_NOTICES.md')));
