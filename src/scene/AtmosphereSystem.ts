import * as THREE from 'three';
import type { GameMode } from '../types';

const SKY_VERT = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldDir = position;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

/**
 * 程序化大气天空穹顶着色器（白天午后晴空 / 黑夜阴雨星夜）
 */
const SKY_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vWorldDir;

  uniform vec3 uSunDir;
  uniform vec3 uZenithColor;
  uniform vec3 uMidColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uSunColor;
  uniform float uTime;
  uniform float uNightFactor;
  uniform float uLightning;
  uniform sampler2D uDayPanorama;
  uniform bool uHasPanorama;
  uniform bool uBaking;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 3; i++) {
      v += a * noise(p);
      p = rot * p * 2.02 + vec2(13.7, 7.3);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 d = normalize(vWorldDir);
    float h = max(d.y, 0.0);
    float sunDot = max(dot(d, normalize(uSunDir)), 0.0);

    if (uHasPanorama && uNightFactor < 0.5) {
      // 将全景中的太阳（横坐标 0.595、仰角 48°）对齐实际投影方向。
      vec2 east = normalize(uSunDir.xz);
      float azimuth = atan(dot(d.xz, vec2(-east.y, east.x)), dot(d.xz, east));
      float elevation = atan(h * 1.11 * length(uSunDir.xz), length(d.xz) * uSunDir.y);
      vec2 uv = vec2(0.595 + azimuth / 6.2831853, 0.5 + elevation / 3.14159265);
      vec3 clouds = texture2D(uDayPanorama, uv).rgb;
      // 直射光由方向光承担，限制环境贴图中的太阳峰值，防止重复照明。
      vec3 skyColor = min(clouds * vec3(2.15, 2.1, 2.02), vec3(9.0));
      skyColor += vec3(0.65, 0.45, 0.24) * pow(sunDot, 7.0);
      skyColor = mix(vec3(1.15, 1.08, 0.95), skyColor, smoothstep(0.0, 0.16, h));
      // 下半球只参与地面反弹和窗户倒影，不把整片天空反射到檐底。
      vec3 ground = vec3(0.065, 0.059, 0.046);
      if (uBaking) skyColor = mix(ground, skyColor, smoothstep(-0.12, 0.01, d.y));
      gl_FragColor = vec4(skyColor, 1.0);
      return;
    }

    vec3 sky = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.22, h));
    sky = mix(sky, uZenithColor, smoothstep(0.16, 0.72, h));

    float horizSun = pow(clamp(dot(normalize(d.xz + vec2(1e-5)), normalize(uSunDir.xz)) * 0.5 + 0.5, 0.0, 1.0), 4.0);
    sky += uSunColor * horizSun * (1.0 - smoothstep(0.0, 0.35, h)) * mix(0.45, 0.14, uNightFactor);

    float aureole = pow(sunDot, 10.0) * mix(0.45, 0.18, uNightFactor);
    float disc = pow(sunDot, mix(260.0, 420.0, uNightFactor)) * mix(3.2, 1.8, uNightFactor);
    sky += uSunColor * (aureole + disc);

    if (d.y > 0.02) {
      vec2 cloudUv = d.xz / (d.y + 0.22) * 1.15 + vec2(uTime * 0.012, uTime * 0.006);
      float c = fbm(cloudUv);
      float cloudMask = smoothstep(0.46, 0.78, c) * smoothstep(0.02, 0.22, d.y);
      vec3 dayCloudCol = mix(vec3(0.92, 0.94, 0.97), uSunColor * 1.15, pow(sunDot, 3.0) * 0.55);
      vec3 nightCloudCol = vec3(0.06, 0.11, 0.20) + vec3(0.18, 0.26, 0.42) * uLightning;
      vec3 cloudCol = mix(dayCloudCol, nightCloudCol, uNightFactor);
      sky = mix(sky, cloudCol, cloudMask * mix(0.62, 0.58, uNightFactor));
    }

    if (uNightFactor > 0.5 && d.y > 0.12) {
      vec2 starUv = d.xz / (d.y + 0.15) * 65.0;
      vec2 starCell = floor(starUv);
      vec2 starLocal = fract(starUv) - 0.5;
      float starRand = hash(starCell);
      if (starRand > 0.975) {
        vec2 offset = vec2(hash(starCell + 11.3), hash(starCell + 29.7)) * 0.5 - 0.25;
        float dist = length(starLocal - offset);
        float dotMask = smoothstep(0.11, 0.02, dist);
        float twinkle = 0.55 + 0.45 * sin(uTime * 2.5 + starRand * 100.0);
        sky += vec3(0.75, 0.85, 1.0) * dotMask * twinkle * smoothstep(0.12, 0.45, d.y) * 0.65;
      }
    }

    sky += vec3(0.16, 0.24, 0.38) * uLightning * uNightFactor;

    gl_FragColor = vec4(sky, 1.0);
  }
`;

const VOLUMETRIC_CONE_VERT = /* glsl */ `
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 mvPos = vec4(position, 1.0);
    #ifdef USE_INSTANCING
      mvPos = instanceMatrix * mvPos;
    #endif
    mvPos = modelViewMatrix * mvPos;
    vViewPos = -mvPos.xyz;
    vec3 instNorm = normal;
    #ifdef USE_INSTANCING
      instNorm = mat3(instanceMatrix) * instNorm;
    #endif
    vNormalView = normalize(normalMatrix * instNorm);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const VOLUMETRIC_CONE_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec2 vUv;

  uniform vec3 uColor;
  uniform float uGain;

  void main() {
    vec3 viewDir = normalize(vViewPos);
    float fresnel = pow(abs(dot(normalize(vNormalView), viewDir)), 1.75);
    float verticalFade = smoothstep(0.0, 0.85, vUv.y) * smoothstep(1.0, 0.88, vUv.y);
    float alpha = fresnel * verticalFade * uGain;
    gl_FragColor = vec4(uColor * alpha, alpha);
  }
`;

function pxToWorldXZ(px: number, py: number): { x: number; z: number } {
  return {
    x: (px - 463.0) * 0.55,
    z: (py - 230.5) * 0.55,
  };
}

interface LampSpot {
  x: number;
  y: number;
  z: number;
  intensity: number;
  dist: number;
}

/**
 * 管理大气天空穹顶、预烘焙昼夜 PMREM 环境反射、批处理路灯体积光锥、
 * 固定数量动态池化点光源（零 Shader 重编译、流畅帧率）与夜雨粒子
 */
export class AtmosphereSystem {
  private readonly scene: THREE.Scene;
  private readonly pmremGenerator: THREE.PMREMGenerator;

  private readonly skyMesh: THREE.Mesh;
  private readonly skyMat: THREE.ShaderMaterial;
  private readonly dayEnvTarget: THREE.WebGLRenderTarget;
  private readonly nightEnvTarget: THREE.WebGLRenderTarget;

  // 仅包含无光照计算的纯视觉网格（灯泡、光锥），切换昼夜时可直接显隐而不触发 Shader 重编译
  private readonly nightVisualsRoot = new THREE.Group();
  private readonly streetConeMat: THREE.ShaderMaterial;
  private readonly lampOrbMat: THREE.MeshBasicMaterial;
  private readonly lampSpots: LampSpot[] = [];

  // 固定 2 盏常驻场景的池化暖色点光源（白天 intensity=0，黑夜自动跟随玩家最近的 2 个路灯枢纽）
  private readonly pooledPointLights: THREE.PointLight[] = [];

  private readonly rainLines: THREE.LineSegments;
  private readonly rainPositions: Float32Array;
  private readonly rainCount = 420;
  private readonly rainBoxHalfXZ = 20;
  private readonly rainBoxHeight = 15;

  private mode: GameMode = 'day';
  private elapsed = 0;
  private lightningCountdown = 11.0;
  private lightningStrength = 0;

  public readonly daySunDir = new THREE.Vector3(-0.87, 0.43, 0.49).normalize();
  public readonly nightMoonDir = new THREE.Vector3(-0.48, 0.55, -0.68).normalize();

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer, private readonly panorama?: THREE.Texture) {
    this.scene = scene;
    if (panorama) panorama.wrapS = THREE.RepeatWrapping;
    this.pmremGenerator = new THREE.PMREMGenerator(renderer);
    this.pmremGenerator.compileEquirectangularShader();

    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uDayPanorama: { value: panorama ?? null },
        uHasPanorama: { value: !!panorama },
        uBaking: { value: true },
        uSunDir: { value: this.daySunDir.clone() },
        uZenithColor: { value: new THREE.Color(0x1f5ea8) },
        uMidColor: { value: new THREE.Color(0x87a4ba) },
        uHorizonColor: { value: new THREE.Color(0xf6d8b4) },
        uSunColor: { value: new THREE.Color(0xffdfa8) },
        uTime: { value: 0 },
        uNightFactor: { value: 0 },
        uLightning: { value: 0 },
      },
    });
    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(520, 28, 18), this.skyMat);
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = 100;
    this.scene.add(this.skyMesh);

    // 启动时一次性预烘焙白天与黑夜两套环境反射贴图，切换模式 0ms 零卡顿
    this.setSkyUniformsForMode('night');
    this.nightEnvTarget = this.bakeSkyEnvMap();
    this.setSkyUniformsForMode('day');
    this.dayEnvTarget = this.bakeSkyEnvMap();
    this.skyMat.uniforms.uBaking.value = false;

    this.streetConeMat = new THREE.ShaderMaterial({
      vertexShader: VOLUMETRIC_CONE_VERT,
      fragmentShader: VOLUMETRIC_CONE_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uColor: { value: new THREE.Color(0xffc978) },
        uGain: { value: 0.16 },
      },
    });

    this.lampOrbMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.4, 1.9, 1.1),
      toneMapped: false,
    });

    this.nightVisualsRoot.name = 'NightAtmosphereVisuals';
    this.buildCampusNightLights();
    this.scene.add(this.nightVisualsRoot);

    // 创建 2 盏永久存在于 Scene 的暖色 PointLight（白天强度 0，不切换 visible，避免 Three.js 重编译全部着色器）
    for (let i = 0; i < 2; i++) {
      const pl = new THREE.PointLight(0xffbe6b, 0, 36, 1.5);
      pl.castShadow = false;
      this.scene.add(pl);
      this.pooledPointLights.push(pl);
    }

    this.rainPositions = new Float32Array(this.rainCount * 6);
    for (let i = 0; i < this.rainCount; i++) {
      this.resetRainDrop(i, 0, 0, true);
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPositions, 3));
    const rainMat = new THREE.LineBasicMaterial({
      color: 0x9ec0e6,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    });
    this.rainLines = new THREE.LineSegments(rainGeo, rainMat);
    this.rainLines.frustumCulled = false;
    this.rainLines.visible = false;
    this.scene.add(this.rainLines);
  }

  private buildCampusNightLights(): void {
    const lamps: Array<{ x: number; y: number; z: number; scale: number }> = [];

    const addLamp = (x: number, z: number, height = 5.35, scale = 1.0): void => {
      lamps.push({ x, y: height, z, scale });
    };

    const gate = pxToWorldXZ(389, 405);
    addLamp(gate.x - 7.6, gate.z, 6.2, 1.15);
    addLamp(gate.x + 7.6, gate.z, 6.2, 1.15);
    addLamp(gate.x, gate.z, 6.3, 1.25);

    for (let py = 75; py < 395; py += 42) {
      const left = pxToWorldXZ(380, py);
      const right = pxToWorldXZ(398, py);
      addLamp(left.x, left.z);
      addLamp(right.x, right.z);
    }

    for (let px = 60; px < 500; px += 48) {
      if (px >= 370 && px <= 408) continue;
      const top = pxToWorldXZ(px, 242);
      const bot = pxToWorldXZ(px, 256);
      addLamp(top.x, top.z);
      addLamp(bot.x, bot.z);
    }

    // 使用 InstancedMesh 合并所有路灯灯泡与体积光锥，从 ~60 个 Draw Call 降为 2 个
    const orbGeo = new THREE.SphereGeometry(0.22, 8, 6);
    const coneGeo = new THREE.ConeGeometry(3.4, 5.4, 14, 1, true);

    const orbInst = new THREE.InstancedMesh(orbGeo, this.lampOrbMat, lamps.length);
    const coneInst = new THREE.InstancedMesh(coneGeo, this.streetConeMat, lamps.length);
    orbInst.frustumCulled = false;
    coneInst.frustumCulled = false;

    const dummy = new THREE.Object3D();
    lamps.forEach((l, idx) => {
      dummy.position.set(l.x, l.y, l.z);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      orbInst.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(l.x, l.y - 2.7 * l.scale, l.z);
      dummy.scale.setScalar(l.scale);
      dummy.updateMatrix();
      coneInst.setMatrixAt(idx, dummy.matrix);
    });
    orbInst.instanceMatrix.needsUpdate = true;
    coneInst.instanceMatrix.needsUpdate = true;

    this.nightVisualsRoot.add(orbInst);
    this.nightVisualsRoot.add(coneInst);

    // 路灯实光热点列表（供 2 盏池化 PointLight 动态复用，覆盖全校重要路口）
    const spotConfigs: Array<{ px: number; py: number; y: number; intensity: number; dist: number }> = [
      { px: 389, py: 405, y: 6.2, intensity: 46, dist: 38 },
      { px: 389, py: 365, y: 5.5, intensity: 36, dist: 34 },
      { px: 389, py: 298, y: 5.5, intensity: 34, dist: 34 },
      { px: 389, py: 250, y: 5.5, intensity: 38, dist: 36 },
      { px: 278, py: 244, y: 5.5, intensity: 38, dist: 36 },
      { px: 455, py: 248, y: 5.5, intensity: 34, dist: 34 },
      { px: 545, py: 234, y: 6.5, intensity: 40, dist: 38 },
    ];
    for (const sc of spotConfigs) {
      const { x, z } = pxToWorldXZ(sc.px, sc.py);
      this.lampSpots.push({ x, y: sc.y, z, intensity: sc.intensity, dist: sc.dist });
    }
  }

  /** 用 Blender 的灯罩坐标对齐夜间光锥与池化点光源，原模型仍可沿用旧灯位。 */
  public setStreetLampEmitters(emitters: readonly THREE.Vector3[]): void {
    this.clearStreetLampVisuals();
    this.lampSpots.length = 0;
    this.streetConeMat.uniforms.uGain.value = 0.11;

    const geometry = new THREE.ConeGeometry(2.8, 1, 14, 1, true);
    const cones = new THREE.InstancedMesh(geometry, this.streetConeMat, emitters.length);
    cones.name = 'CampusStreetLampBeams';
    const transform = new THREE.Object3D();
    emitters.forEach(({ x, y, z }, index) => {
      transform.position.set(x, y / 2, z);
      transform.scale.set(1, y, 1);
      transform.updateMatrix();
      cones.setMatrixAt(index, transform.matrix);
      this.lampSpots.push({ x, y: y - 0.08, z, intensity: 37, dist: 25 });
    });
    this.nightVisualsRoot.add(cones);
  }

  private clearStreetLampVisuals(): void {
    for (const child of [...this.nightVisualsRoot.children]) {
      if (!(child instanceof THREE.InstancedMesh)) continue;
      child.removeFromParent();
      child.geometry.dispose();
      child.dispose();
    }
  }

  private setSkyUniformsForMode(mode: GameMode): void {
    if (mode === 'day') {
      this.skyMat.uniforms.uSunDir.value.copy(this.daySunDir);
      this.skyMat.uniforms.uZenithColor.value.setHex(0x1f5ea8);
      this.skyMat.uniforms.uMidColor.value.setHex(0x87a4ba);
      this.skyMat.uniforms.uHorizonColor.value.setHex(0xf3bd91);
      this.skyMat.uniforms.uSunColor.value.setHex(0xffc185);
      this.skyMat.uniforms.uNightFactor.value = 0.0;
      this.skyMat.uniforms.uLightning.value = 0.0;
    } else {
      this.skyMat.uniforms.uSunDir.value.copy(this.nightMoonDir);
      this.skyMat.uniforms.uZenithColor.value.setHex(0x040916);
      this.skyMat.uniforms.uMidColor.value.setHex(0x0a162b);
      this.skyMat.uniforms.uHorizonColor.value.setHex(0x132642);
      this.skyMat.uniforms.uSunColor.value.setHex(0x7ea6e0);
      this.skyMat.uniforms.uNightFactor.value = 1.0;
      this.skyMat.uniforms.uLightning.value = 0.0;
    }
  }

  private bakeSkyEnvMap(): THREE.WebGLRenderTarget {
    const envScene = new THREE.Scene();
    const envDome = new THREE.Mesh(new THREE.SphereGeometry(50, 20, 14), this.skyMat);
    envScene.add(envDome);
    const rt = this.pmremGenerator.fromScene(envScene, 0.04);
    envDome.geometry.dispose();
    return rt;
  }

  public applyMode(mode: GameMode): void {
    this.mode = mode;
    const isNight = mode === 'night';

    this.setSkyUniformsForMode(mode);
    // 直接切换预烘焙好的环境贴图（0ms，不再同步卡顿烘焙）
    this.scene.environment = isNight ? this.nightEnvTarget.texture : this.dayEnvTarget.texture;
    this.scene.environmentIntensity = isNight ? 0.85 : 0.39;

    this.nightVisualsRoot.visible = isNight;
    this.rainLines.visible = isNight;

    if (!isNight) {
      for (const pl of this.pooledPointLights) {
        pl.intensity = 0;
      }
    }
  }

  public update(delta: number, playerPos: THREE.Vector3): number {
    const dt = Math.min(delta, 0.05);
    this.elapsed += dt;
    this.skyMat.uniforms.uTime.value = this.elapsed;
    this.skyMesh.position.set(playerPos.x, 0, playerPos.z);

    if (this.mode === 'night') {
      // 动态把 2 盏暖色 PointLight 分配给离玩家最近的 2 个校园灯源热点
      this.updatePooledPointLights(playerPos);

      if (this.lightningStrength > 0.001) {
        this.lightningStrength = Math.max(0, this.lightningStrength - dt * 2.8);
      } else {
        this.lightningCountdown -= dt;
        if (this.lightningCountdown <= 0) {
          this.lightningStrength = 0.85;
          this.lightningCountdown = 14 + Math.random() * 14;
        }
      }
      this.skyMat.uniforms.uLightning.value = this.lightningStrength;

      this.updateRain(dt, playerPos.x, playerPos.z);
      return this.lightningStrength;
    }

    return 0;
  }

  private updatePooledPointLights(playerPos: THREE.Vector3): void {
    let best1 = -1;
    let best2 = -1;
    let d1 = Infinity;
    let d2 = Infinity;

    for (let i = 0; i < this.lampSpots.length; i++) {
      const s = this.lampSpots[i];
      const dx = s.x - playerPos.x;
      const dz = s.z - playerPos.z;
      const distSq = dx * dx + dz * dz;
      if (distSq < d1) {
        d2 = d1;
        best2 = best1;
        d1 = distSq;
        best1 = i;
      } else if (distSq < d2) {
        d2 = distSq;
        best2 = i;
      }
    }

    const indices = [best1, best2];
    for (let k = 0; k < this.pooledPointLights.length; k++) {
      const pl = this.pooledPointLights[k];
      const idx = indices[k];
      if (idx >= 0) {
        const spot = this.lampSpots[idx];
        pl.position.set(spot.x, spot.y, spot.z);
        pl.distance = spot.dist;
        pl.intensity = spot.intensity;
      } else {
        pl.intensity = 0;
      }
    }
  }

  private resetRainDrop(index: number, centerX: number, centerZ: number, randomY: boolean): void {
    const x = centerX + (Math.random() * 2 - 1) * this.rainBoxHalfXZ;
    const z = centerZ + (Math.random() * 2 - 1) * this.rainBoxHalfXZ;
    const y = randomY ? Math.random() * this.rainBoxHeight : this.rainBoxHeight;

    const base = index * 6;
    this.rainPositions[base] = x;
    this.rainPositions[base + 1] = y;
    this.rainPositions[base + 2] = z;
    this.rainPositions[base + 3] = x + 0.08;
    this.rainPositions[base + 4] = y - 0.56;
    this.rainPositions[base + 5] = z + 0.04;
  }

  private updateRain(dt: number, playerX: number, playerZ: number): void {
    const fallSpeed = 22.0;
    const posAttr = this.rainLines.geometry.getAttribute('position') as THREE.BufferAttribute;

    for (let i = 0; i < this.rainCount; i++) {
      const base = i * 6;
      const y1 = this.rainPositions[base + 1] - fallSpeed * dt;
      const x1 = this.rainPositions[base] + 1.8 * dt;
      const z1 = this.rainPositions[base + 2] + 0.8 * dt;

      if (
        y1 < 0 ||
        Math.abs(x1 - playerX) > this.rainBoxHalfXZ ||
        Math.abs(z1 - playerZ) > this.rainBoxHalfXZ
      ) {
        this.resetRainDrop(i, playerX, playerZ, false);
        continue;
      }

      this.rainPositions[base] = x1;
      this.rainPositions[base + 1] = y1;
      this.rainPositions[base + 2] = z1;
      this.rainPositions[base + 3] = x1 + 0.08;
      this.rainPositions[base + 4] = y1 - 0.56;
      this.rainPositions[base + 5] = z1 + 0.04;
    }

    posAttr.needsUpdate = true;
  }

  public dispose(): void {
    this.panorama?.dispose();
    this.dayEnvTarget.dispose();
    this.nightEnvTarget.dispose();
    this.pmremGenerator.dispose();
    this.skyMesh.geometry.dispose();
    this.skyMat.dispose();
    this.clearStreetLampVisuals();
    this.streetConeMat.dispose();
    this.lampOrbMat.dispose();
    this.rainLines.geometry.dispose();
    (this.rainLines.material as THREE.Material).dispose();
  }
}
