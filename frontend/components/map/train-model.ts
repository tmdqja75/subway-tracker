import { BoxGeometry, ExtrudeGeometry, Group, Mesh, MeshStandardMaterial, Shape } from "three";

/** Car length in metres. Drawn far larger than a real car so it can be seen. */
export const CAR_LENGTH = 88;
const WIDTH = 30;
const HEIGHT = 34;

/** One subway car in metres, front facing +y, standing on z = 0. */
export function createTrainCar(color: string): Group {
  const car = new Group();
  const half = WIDTH / 2;
  const round = 8;

  const outline = new Shape();
  outline.moveTo(-half, 0);
  outline.lineTo(-half, HEIGHT - round);
  outline.quadraticCurveTo(-half, HEIGHT, -half + round, HEIGHT);
  outline.lineTo(half - round, HEIGHT);
  outline.quadraticCurveTo(half, HEIGHT, half, HEIGHT - round);
  outline.lineTo(half, 0);
  outline.closePath();
  const body = new ExtrudeGeometry(outline, {
    depth: CAR_LENGTH, bevelEnabled: true, bevelSize: 1.5, bevelThickness: 2, bevelSegments: 3,
  });
  body.rotateX(Math.PI / 2);
  body.translate(0, CAR_LENGTH / 2, 0);
  car.add(new Mesh(body, new MeshStandardMaterial({ color: "#F3F6F8", metalness: 0.25, roughness: 0.4 })));

  const box = (size: [number, number, number], at: [number, number, number], fill: string) => {
    const mesh = new Mesh(new BoxGeometry(...size), new MeshStandardMaterial({ color: fill, roughness: 0.35 }));
    mesh.position.set(...at);
    car.add(mesh);
  };
  for (const side of [-1, 1]) {
    const x = side * (half + 1.6);
    box([1, CAR_LENGTH, 6], [x, 0, 9], color);
    for (let window = -3; window <= 3; window += 1) {
      box([1, 8.5, 9], [x, window * 12, 21], "#1B2B3C");
    }
  }
  for (const y of [-20, 20]) {
    box([14, 24, 3], [0, y, HEIGHT + 2], "#C7D0D8");
  }
  for (const end of [-1, 1]) {
    const y = end * (CAR_LENGTH / 2 + 2.6);
    box([24, 1, 13], [0, y, 21], "#15222F");
    box([28, 1, 6], [0, y, 8], color);
    for (const side of [-1, 1]) {
      box([4, 1.4, 3], [side * 10, y + end * 0.4, 12.5], end > 0 ? "#FFF6C9" : "#E5484D");
    }
  }
  return car;
}

export function disposeTrainCar(car: Group) {
  car.traverse((part) => {
    if (part instanceof Mesh) {
      part.geometry.dispose();
      part.material.dispose();
    }
  });
}
