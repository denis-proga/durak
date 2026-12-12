import { ExtrudeGeometry, Shape, ShapeGeometry } from 'three';

export function cardGeometry(width = 0.5, height = 0.69, thickness = 0) {
  const left = -width / 2;
  const bottom = -height / 2;
  const right = -left;
  const top = -bottom;
  const radius = Math.min(width, height) * 0.071;
  const shape = new Shape();
  shape.moveTo(left + radius, bottom);
  shape.lineTo(right - radius, bottom);
  shape.quadraticCurveTo(right, bottom, right, bottom + radius);
  shape.lineTo(right, top - radius);
  shape.quadraticCurveTo(right, top, right - radius, top);
  shape.lineTo(left + radius, top);
  shape.quadraticCurveTo(left, top, left, top - radius);
  shape.lineTo(left, bottom + radius);
  shape.quadraticCurveTo(left, bottom, left + radius, bottom);
  if (thickness > 0) {
    return new ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, curveSegments: 4 });
  }
  const geometry = new ShapeGeometry(shape, 4);
  const position = geometry.attributes.position;
  const uv = geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, position.getX(i) / width + 0.5, position.getY(i) / height + 0.5);
  }
  return geometry;
}
