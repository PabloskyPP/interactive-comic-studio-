import type { Camera, Transform } from "@ics/schema";

export type Point = { x: number; y: number };
export type Matrix3 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export const identityMatrix: Matrix3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function translationMatrix(x: number, y: number): Matrix3 {
  return [1, 0, x, 0, 1, y, 0, 0, 1];
}

export function scaleMatrix(x: number, y = x): Matrix3 {
  return [x, 0, 0, 0, y, 0, 0, 0, 1];
}

export function rotationMatrix(degrees: number): Matrix3 {
  const radians = (degrees * Math.PI) / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  return [cosine, -sine, 0, sine, cosine, 0, 0, 0, 1];
}

export function multiplyMatrices(left: Matrix3, right: Matrix3): Matrix3 {
  const result = Array<number>(9).fill(0);
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      for (let index = 0; index < 3; index += 1) {
        result[row * 3 + column]! += left[row * 3 + index]! * right[index * 3 + column]!;
      }
    }
  }
  return result as unknown as Matrix3;
}

export function transformPoint(matrix: Matrix3, point: Point): Point {
  return {
    x: matrix[0] * point.x + matrix[1] * point.y + matrix[2],
    y: matrix[3] * point.x + matrix[4] * point.y + matrix[5],
  };
}

export function invertMatrix(matrix: Matrix3): Matrix3 | undefined {
  const [a, b, c, d, e, f] = matrix;
  const determinant = a * e - b * d;
  if (!Number.isFinite(determinant) || Math.abs(determinant) < Number.EPSILON) return undefined;
  const inverse = 1 / determinant;
  return [
    e * inverse,
    -b * inverse,
    (b * f - e * c) * inverse,
    -d * inverse,
    a * inverse,
    (d * c - a * f) * inverse,
    0,
    0,
    1,
  ];
}

export function cameraMatrix(camera: Camera, stageWidth: number, stageHeight: number): Matrix3 {
  return multiplyMatrices(
    multiplyMatrices(
      multiplyMatrices(
        translationMatrix(stageWidth / 2, stageHeight / 2),
        rotationMatrix(-camera.rotation),
      ),
      scaleMatrix(camera.zoom),
    ),
    translationMatrix(-camera.x, -camera.y),
  );
}

export function panelMatrix(
  transform: Transform,
  panelWidth: number,
  panelHeight: number,
): Matrix3 {
  return multiplyMatrices(
    multiplyMatrices(
      multiplyMatrices(
        translationMatrix(
          transform.x + transform.width / 2,
          transform.y + transform.height / 2,
        ),
        rotationMatrix(transform.rotation),
      ),
      scaleMatrix(transform.width / panelWidth, transform.height / panelHeight),
    ),
    translationMatrix(-panelWidth / 2, -panelHeight / 2),
  );
}

export function toCssMatrix(matrix: Matrix3): string {
  return `matrix(${matrix[0]}, ${matrix[3]}, ${matrix[1]}, ${matrix[4]}, ${matrix[2]}, ${matrix[5]})`;
}
