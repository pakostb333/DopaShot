import { CatmullRomCurve3, TubeGeometry, MeshBasicMaterial, AmbientLight, Color, DirectionalLight, DoubleSide, MathUtils, Mesh, MeshLambertMaterial,
  Object3D, OrthographicCamera, Raycaster, Scene, Vector2, Vector3, WebGLRenderer } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { PortraitState } from "./LowPolyPortrait";

const { clamp, degToRad, smoothstep } = MathUtils;
let model: Promise<Object3D> | undefined;
function loadModel() {
  model ??= new GLTFLoader().loadAsync("/sprites/lowpoly/niko.glb").then(({ scene }) => {
    const paint = new MeshLambertMaterial({ vertexColors: true, side: DoubleSide, flatShading: true });
    scene.traverse(part => {
      if (part instanceof Mesh) part.material = paint;
    });
    return scene;
  }).catch(error => {
    model = undefined;
    throw error;
  });
  return model;
}

function pulse(time: number, attack: number, hold: number, release: number) {
  return smoothstep(time, 0, attack) * (1 - smoothstep(time, attack + hold, attack + hold + release));
}

// Shared geometry in head coordinates, with the original yellow eye surfaces behind it.
const spiral = new TubeGeometry(new CatmullRomCurve3(Array.from({ length: 97 }, (_, i) => {
  const t = i / 96, angle = t * Math.PI * 4.5, radius = .019 + .274 * t;
  return new Vector3(radius * Math.cos(angle), radius * Math.sin(angle), 0);
})), 110, .032, 6);
const ink = new MeshBasicMaterial({ color: 0x43213b });

// Cursor acceleration supplies the impulse. At constant speed the pendulum
// hangs close to vertical, then swings past centre when the cursor stops.
function hangingMotion() {
  let angle = 0, rate = 0, previousSpeed = 0;
  return (speed: number, held: boolean, dt: number, reduced: boolean) => {
    if (reduced) {
      angle = rate = previousSpeed = 0;
      return 0;
    }
    if (held) rate -= (speed - previousSpeed) * 4.8;
    previousSpeed = held ? speed : 0;
    const steps = Math.max(1, Math.ceil(dt * 120));
    const step = dt / steps;
    for (let i = 0; i < steps; i++) {
      rate -= (155 * (angle + .06 * previousSpeed) + 8 * rate) * step;
      angle += rate * step;
    }
    return .31 * Math.tanh(angle / .31);
  };
}

function createMotion(root: Object3D) {
  const swing = hangingMotion();
  const bob = hangingMotion();
  const part = (name: string) => root.getObjectByName(name)!;
  const head = part("Head");
  const body = part("Body");
  const hat = part("Hat");
  const eyes = ["L", "R"].map((side, index) => {
    const meshes = ["Sun", "Lid", "Iris", "Spark"].map(name => {
      const mesh = part(name + side) as Mesh;
      return { mesh, origin: mesh.position.clone(), name };
    });
    const swirl = new Mesh(spiral, ink);
    swirl.position.copy(meshes[0].origin);
    swirl.position.z = 1.53;
    head.add(swirl);
    return { meshes, swirl, sign: index ? 1 : -1, closed: part("Closed" + side), ear: part("Ear" + side),
      scared: part("Brow_startled" + side), sad: part("Brow_quitting" + side) };
  });
  const boots = [part("SlipperL"), part("SlipperR")].map(mesh => ({ mesh, rest: mesh.position.clone() }));
  const whiskers = eyes.flatMap(({ sign }, index) => [1, 2, 3].map(number => {
    const mesh = part("Whisker" + (index ? "R" : "L") + number) as Mesh;
    // Pivot around the end touching the hair. Each mesh has its own centre.
    const positions = mesh.geometry.getAttribute("position");
    let inner = Infinity;
    const point = new Vector3();
    const pivot = new Vector3();
    for (let i = 0; i < positions.count; i++) {
      point.fromBufferAttribute(positions, i);
      if (point.x * sign < inner) {
        inner = point.x * sign;
        pivot.copy(point);
      }
    }
    return { mesh, sign, number, pivot, anchor: mesh.position.clone().add(pivot) };
  }));
  const pout = part("Pout");
  const mouths = (["speak", "surprised", "sleep", "petting", "startled", "quitting"] as const).map(name =>
    ({ name, mesh: part("Mouth_" + name) }));
  const marks = Array.from({ length: 4 }, (_, i) => part("Shock" + i));
  const weights = { sleep: 0, petting: 0, speak: 0, surprised: 0, startled: 0, quitting: 0, exitYes: 0, exitNo: 0 };
  const expressions = Object.keys(weights) as (keyof typeof weights)[];
  const earStops = [.03, .078, .112, .167];
  const earPoses = [[0, 0], [16, 10], [44, 38], [59, 58], [55, 55]];
  let earTime = 0;
  let angerStart: number | undefined;
  let squint = 0;
  let nextTurn = 3 + Math.random() * 4;
  let turnStart = -10;
  let turnAngle = 0;
  let nod = false;
  let nextBlink = 3 + Math.random() * 3.5;
  let blinkStart = -1;
  let lookX = 0, lookY = 0, yaw = 0, pitch = 0, roll = 0;
  let reaction = 0, reactionStart = 0;
  let breathPhase = 0, earClock = 0, wind = 0;
  let wakeStart = -10, wasAsleep = false;
  let shiftStart = -10, nextShift = 12 + Math.random() * 12, foot = 0;
  let dragX = 0, dragY = 0;
  let droop = 0;
  const whiskerDrop = [28, 24, 16].map(angle => degToRad(angle));
  let dizzyStart: number | undefined;
  let attention = 0, curious = 0, shy = 0;
  const wink = [0, 0];
  return (state: PortraitState, time: number, dt: number, reduced: boolean) => {
    const { pose, petting, music, sleepReaction, resting } = state;
    const now = performance.now();
    if (state.dizzy) dizzyStart ??= now;
    else dizzyStart = undefined;
    const dizzyTime = reduced || dizzyStart === undefined ? 0 : (now - dizzyStart) / 1000;
    const wobble = pulse(dizzyTime, .16, 2.45, .94);
    if (state.angry) angerStart ??= now;
    else angerStart = undefined;
    const angryTime = angerStart === undefined ? 0 : (now - angerStart) / 1000;
    const shake = reduced ? 0 : .24 * pulse(angryTime, .19, 2.4, .36) * Math.sin(angryTime * Math.PI * 3.4);
    const targetSquint = pose === "squint" ? .69 : 0;
    squint = reduced ? targetSquint : squint + clamp(targetSquint - squint, -dt * 4, dt * 7);
    const awake = resting && !reduced && (pose === "idle" || pose === "speak" || pose === "petting");
    const shyTime = state.shyUntil - now;
    const attentionTime = state.attentionUntil - now;
    const ease = reduced ? 1 : 1 - Math.exp(-dt * 10);
    if (pose === "sleep" && !resting && weights.sleep > .8) wasAsleep = true;
    if (wasAsleep && pose !== "sleep") {
      wakeStart = resting && pose === "idle" ? time : -10;
      wasAsleep = false;
    }
    if (!awake || pose !== "idle") wakeStart = -10;
    const waking = time - wakeStart;
    const glance = pulse(waking, .55, .28, .62);
    const still = (now - state.movedAt) / 1000;
    const attentive = awake && attentionTime > 0 && !petting;
    const bashful = awake && shyTime > 0 && !attentive;
    const interested = awake && state.nearby && !attentive && !bashful && pose === "idle" && waking > 1.5;
    attention += ((attentive ? state.attentionSide : 0) - attention) * ease;
    shy += (Number(bashful) - shy) * ease;
    curious += ((interested ? pulse(still - .8, .36, .86, .5) : 0) - curious) * ease;
    const velocity = state.dragSample?.current?.velocity;
    // Keep the pose while held, even when pointer velocity returns to zero.
    const targetDroop = Number(state.dragging);
    droop = reduced ? targetDroop : droop + clamp(targetDroop - droop, -dt * 4.5, dt * 7);
    const lowered = smoothstep(droop, 0, 1);
    const dragging = !reduced && state.dragging && (!!velocity || now - state.dragAt < 100);
    const speed = 950 * devicePixelRatio;
    const pullX = velocity ? Math.tanh(velocity.x / speed) : state.dragX;
    const pullY = velocity ? Math.tanh(velocity.y / speed) : state.dragY;
    const lean = swing(dragging ? pullX : 0, state.dragging, dt, reduced);
    const vertical = bob(dragging ? pullY : 0, state.dragging, dt, reduced);
    // Rotate the entire rig about a point near the top of the head, boots included.
    const pivotY = 3.8;
    root.rotation.z = lean;
    // Lift slightly along the arc so the lower boot stays inside the portrait.
    const rise = pivotY * (1 - Math.cos(lean)) + .5 * (Math.hypot(lean, .03) - .03);
    root.position.set(pivotY * Math.sin(lean), rise - .18 * vertical, 0);
    dragX += ((dragging ? pullX : 0) - dragX) * ease;
    dragY += ((dragging ? pullY : 0) - dragY) * ease;
    for (const key of expressions) {
      const target = Number(pose === key && !(key === "petting" && bashful));
      const duration = key === "sleep" ? (target ? .39 : .27) : key === "startled" ? .09 : .15;
      weights[key] += clamp(target - weights[key], -dt / duration, dt / duration);
      if (reduced) weights[key] = target;
    }
    const { sleep, startled, quitting, exitYes, exitNo } = weights;
    const closed = Math.max(sleep, weights.petting);
    const free = resting && pose === "idle" && !reduced && closed === 0;
    const spontaneous = free && !attentive && !bashful && curious < .05 && waking > 1.5;
    if (!spontaneous) {
      turnStart = -10;
      nextTurn = Math.max(nextTurn, time + 3);
      blinkStart = -1;
      nextBlink = Math.max(nextBlink, time + 1.5);
    }
    if (spontaneous && time >= nextTurn) {
      turnStart = time;
      nextTurn = time + 8 + Math.random() * 13;
      nod = Math.random() < .24;
      turnAngle = (Math.random() < .5 ? -1 : 1) * (nod ? .08 : .26 + Math.random() * .23);
    }
    const elapsed = time - turnStart;
    const turn = pulse(elapsed, .48, 1.2, .75);
    if (spontaneous && time >= nextShift) {
      shiftStart = time;
      nextShift = time + 19 + Math.random() * 23;
      foot = 1 - foot;
    }
    for (const [index, boot] of boots.entries()) {
      const amount = free ? pulse(time - shiftStart - (index === foot ? 0 : .32), .21, .08, .38) : 0;
      const side = index ? 1 : -1;
      boot.mesh.position.copy(boot.rest);
      boot.mesh.position.y += .115 * amount;
      boot.mesh.position.x += .048 * side * amount;
      boot.mesh.rotation.z = -.105 * side * amount;
      boot.mesh.rotation.x = -.12 * amount;
    }
    if (awake && state.winkUntil.some(until => until > now)) {
      blinkStart = -1;
      nextBlink = Math.max(nextBlink, time + 1.2);
    }
    if (free && time >= nextBlink) {
      blinkStart = time;
      nextBlink = time + 3 + Math.random() * 3.5;
    }
    const blink = pulse(time - blinkStart, .07, .04, .09);
    if (sleepReaction !== reaction) {
      reaction = sleepReaction;
      reactionStart = time;
    }
    const poke = reduced ? 0 : pulse(time - reactionStart, .23, .42, .37) * sleep;
    const cover = reaction === 3 ? poke : 0;
    // Rotate the brim about the crown, keeping the hat seated over the hair.
    const tip = .39 * cover;
    hat.rotation.x = tip;
    hat.position.y = 2.45 * (1 - Math.cos(tip)) - cover * .14;
    hat.position.z = -2.45 * Math.sin(tip) + .79 * cover;
    const tilt = bashful ? 0 : petting === "left" ? 1 : petting === "right" ? -1 : 0;
    const sway = free && music ? Math.sin(time * 2.62) * .039 : 0;
    const side = state.x < 0 ? -1 : 1;
    const followClicks = attentionTime > 1810 ? 0 : .45 * attention;
    const headTarget = turnAngle * turn + followClicks + .13 * side * curious
      - .33 * state.shySide * shy + .19 * glance - .055 * dragX;
    yaw += (headTarget - yaw) * ease;
    const dip = nod ? pulse(elapsed, .36, .12, .5) * .12 : turn * -.038;
    pitch += (sleep * .085 + dip + .095 * shy - .035 * curious - .025 * dragY - pitch) * ease;
    roll += (tilt * .07 - side * .072 * curious + .025 * dragX + sway - sleep * .027 + turnAngle * turn * .09 - roll) * ease;
    // The torso follows the gaze a little later than the head.
    body.rotation.y += (yaw * .28 - body.rotation.y) * ease * .45;
    const lift = reduced ? 0 : weights.speak;
    const bow = lowered * .18 + .28 * vertical;
    head.rotation.set(pitch + bow - .105 * lift, yaw - body.rotation.y + shake + wobble * .16 * Math.sin(8 * dizzyTime),
      roll + wobble * .14 * Math.sin(6 * dizzyTime), "YXZ");
    breathPhase += dt * Math.PI * 2 / (4.2 + sleep * 1.2);
    const breath = reduced ? 0 : (1 - Math.cos(breathPhase)) * .5;
    body.scale.set(1 + .009 * breath, 1 + .013 * breath, 1);
    head.scale.y = 1 / body.scale.y;
    head.position.y = 2.1 - sleep * .075 + .03 * lift - lowered * .065;
    earTime = reduced ? (petting ? .167 : 0) : clamp(earTime + (petting ? dt : -dt), 0, .167);
    let earStep = 0;
    while (earStep < earStops.length && earTime >= earStops[earStep]) earStep++;
    if (!petting) earClock += dt / (43 + 32 * sleep);
    wind += reduced ? 0 : dt * (2.9 - 1.55 * sleep);
    for (const { mesh, sign, number, anchor, pivot } of whiskers) {
      const phase = wind - number * .48 + sign * .7;
      const wave = reduced ? 0 : (.058 * Math.sin(phase) + .023 * Math.sin(phase * 1.73)) * (1 - sleep * .5);
      mesh.rotation.z = sign * (wave * (1 - .8 * lowered) - lowered * whiskerDrop[number - 1]
        + .04 * dragY) - .03 * dragX;
      mesh.rotation.y = .09 * dragX;
      mesh.position.copy(pivot).applyQuaternion(mesh.quaternion).negate().add(anchor);
    }
    if (blink === 0) {
      const gaze = attentive ? state.attentionSide : free ? state.x : 0;
      lookX += (clamp(gaze - shy * state.shySide + glance * .65, -1, 1) - lookX) * ease;
      lookY += ((free ? state.y : 0) - lookY) * ease;
    }
    for (const [i, eye] of eyes.entries()) {
      const flick = reduced || droop || earTime || petting ? 0 : pulse((earClock + i * .38) % 1 - .32, .005, 0, .006);
      const earAngle = MathUtils.lerp(earPoses[earStep][i] + flick * 6, 62, lowered);
      eye.ear.rotation.z = -eye.sign * degToRad(earAngle)
        + dragX * .06 - eye.sign * dragY * .04;
      const remaining = state.winkUntil[i] - now;
      const winkTarget = awake ? smoothstep(remaining, 0, 155) : 0;
      wink[i] += clamp(winkTarget - wink[i], -dt * 9, dt * 15);
      const wakingLid = 1 - smoothstep(waking, i * .16, i * .16 + .26);
      const sleepy = closed * (1 - (i && reaction === 2 ? .85 * poke : 0));
      eye.swirl.visible = state.dizzy;
      eye.swirl.rotation.z = eye.sign * dizzyTime * 4;
      const shut = state.dizzy ? 0 : reduced ? Math.max(closed, squint)
        : Math.max(blink, sleepy, wakingLid, wink[i], shy * .82, squint);
      const width = 1 - .71 * startled - .52 * weights.surprised - .25 * quitting - .13 * (exitYes + exitNo);
      const height = 1 - .52 * startled - .21 * weights.surprised - .48 * quitting - .13 * (exitYes + exitNo);
      const dx = .135 * lookX + .235 * (exitNo - exitYes) + eye.sign * .173 * (exitYes + exitNo);
      const dy = .083 * lookY - .15 * quitting - .052 * startled;
      for (const { mesh, origin, name } of eye.meshes) {
        const pupil = name === "Iris" || name === "Spark";
        const lid = name === "Lid";
        const open = (1 - shut) * (lid ? 1 - startled - quitting : 1);
        mesh.visible = open > .025 && !(pupil && state.dizzy);
        mesh.position.copy(origin);
        if (pupil) {
          mesh.position.x += dx;
          mesh.position.y += dy;
          mesh.position.z += .06 * Math.min(1, Math.abs(dx) * 8 + Math.abs(dy) * 7 + 1 - width);
        }
        mesh.position.y += (.88 - mesh.position.y) * shut;
        mesh.scale.set(pupil ? width : 1, Math.max(.001, open * (pupil ? height : 1)), 1);
        if (name === "Sun") {
          mesh.morphTargetInfluences![0] = startled;
          mesh.morphTargetInfluences![1] = quitting;
        }
      }
      eye.closed.visible = shut > .35;
      eye.closed.scale.setScalar(smoothstep(shut, .34, 1));
      eye.scared.visible = startled > .03;
      eye.scared.scale.y = startled;
      eye.sad.visible = quitting > .03;
      eye.sad.scale.y = quitting;
    }
    let mouthOpen = 0;
    for (const { name, mesh } of mouths) {
      const value = name === "sleep" ? Math.max(sleep, exitYes, exitNo) : weights[name];
      mouthOpen += value;
      mesh.visible = value > .04;
      mesh.scale.set(Math.sqrt(value), value, 1);
    }
    pout.visible = mouthOpen < .96;
    pout.scale.setScalar(Math.max(.001, 1 - mouthOpen));
    for (const mark of marks) {
      mark.visible = startled > .02;
      mark.scale.y = startled;
    }
  };
}

export async function mountPortrait(canvas: HTMLCanvasElement, state: PortraitState) {
  const root = (await loadModel()).clone();
  if (!canvas.isConnected) return;
  const scene = new Scene();
  const camera = new OrthographicCamera(-3.13, 3.13, 3.13, -3.13, .1, 50);
  camera.position.set(0, 2.944, 26);
  const key = new DirectionalLight(new Color(1, .98, .96), 1.98);
  key.position.set(-3, 5, 6);
  scene.add(root, key, new AmbientLight(0xffffff, 1.35));
  const move = createMotion(root);
  // Keep the full eye surface clickable while the visible eyelids close.
  const head = root.getObjectByName("Head")!;
  const eyeTargets = ["SunL", "SunR"].map(name => {
    const target = head.getObjectByName(name)!.clone();
    target.updateMatrix();
    return target;
  });
  const ray = new Raycaster();
  const hat = head.getObjectByName("Hat");
  state.pickHat = (x, y) => {
    ray.setFromCamera(new Vector2(x, y), camera);
    return ray.intersectObject(root, true).find(({ object }) => object.visible)?.object.parent === hat;
  };
  state.pickEye = (x, y) => {
    ray.setFromCamera(new Vector2(x, y), camera);
    const hit = ray.intersectObject(root, true).find(({ object }) => object.visible);
    const side = hit?.object.name.match(/^(?:Sun|Lid|Iris|Spark|Closed)([LR])$/)?.[1];
    if (side) return side === "L" ? 0 : 1;
    if (hit?.object.name !== "Face") return -1;
    return eyeTargets.findIndex(target => {
      target.matrixWorld.multiplyMatrices(head.matrixWorld, target.matrix);
      return ray.intersectObject(target, false).some(point => point.distance <= hit.distance);
    });
  };
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  const resize = () => {
    const size = Math.min(768, Math.ceil(canvas.clientWidth * devicePixelRatio * 1.6));
    if (size > 0) renderer.setSize(size, size, false);
  };
  let previousPose = "";
  const observer = new ResizeObserver(() => {
    resize();
    previousPose = "";
  });
  observer.observe(canvas);
  resize();
  let time = 0;
  let last = -Infinity;
  let frame = 0;
  function render(now: number) {
    frame = requestAnimationFrame(render);
    if (now - last < 32) return;
    const staticPose = media.matches ? state.pose + (state.dizzy ? "-dizzy" : "") + (state.dragging ? "-held" : "") : "";
    if (media.matches && previousPose === staticPose) return;
    previousPose = staticPose;
    const dt = last === -Infinity ? 0 : Math.min(.06, (now - last) / 1000);
    last = now;
    time += dt;
    move(state, time, dt, media.matches);
    renderer.render(scene, camera);
  }
  render(performance.now());
  return () => {
    cancelAnimationFrame(frame);
    state.pickHat = undefined;
    state.pickEye = undefined;
    observer.disconnect();
    renderer.dispose();
  };
}
