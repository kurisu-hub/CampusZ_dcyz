import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const viewSpace = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D tDepth;
  uniform mat4 projectionInverse;
  vec3 positionAt(vec2 uv) {
    float depth = textureLod(tDepth, uv, 0.0).x;
    vec4 p = projectionInverse * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    return p.xyz / p.w;
  }
`;

const occlusion = /* glsl */ `
  ${viewSpace}
  void main() {
    vec2 res = vec2(textureSize(tDepth, 0));
    vec2 dx = vec2(1.0 / res.x, 0.0);
    vec2 dy = vec2(0.0, 1.0 / res.y);
    vec2 uv = (floor(vUv * res) + 0.5) / res;
    vec3 p = positionAt(uv);
    float depth = -p.z;
    if (depth > 100.0) {
      gl_FragColor = vec4(1.0, depth, 0.0, 1.0);
      return;
    }
    // 在轮廓处选深度更近的一侧求导，避免用远处墙面推算近处树枝的朝向。
    vec3 left = p - positionAt(uv - dx);
    vec3 right = positionAt(uv + dx) - p;
    vec3 up = positionAt(uv + dy) - p;
    vec3 down = p - positionAt(uv - dy);
    vec3 n = normalize(cross(abs(left.z) < abs(right.z) ? left : right,
                             abs(up.z) < abs(down.z) ? up : down));
    float seed = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.005837))));
    float radius = min(0.12 * res.y, 1.25 * res.y / (2.0 * projectionInverse[1][1] * depth));
    float sum = 0.0;
    for (int i = 0; i < 20; ++i) {
      float t = (float(i) + seed) / 20.0;
      float phi = float(i) * 2.399963 + seed * 6.283185;
      vec2 stepPx = round(vec2(cos(phi), sin(phi)) * (2.0 + t*t * radius));
      vec3 v = positionAt(uv + stepPx / res) - p;
      float d = max(0.001, length(v));
      float weight = 1.0 - smoothstep(0.15, 2.3, d);
      sum += max(0.0, (dot(n, v) - 0.004) / d - 0.06) * weight;
    }
    float ao = max(0.36, exp(-sum * 0.18 * (1.0 - smoothstep(62.0, 100.0, depth))));
    gl_FragColor = vec4(ao, depth, 0.0, 1.0);
  }
`;

const combine = /* glsl */ `
  ${viewSpace}
  uniform sampler2D tColor;
  uniform sampler2D tAO;
  void main() {
    vec4 color = texture2D(tColor, vUv);
    float depth = -positionAt(vUv).z;
    vec2 res = vec2(textureSize(tAO, 0));
    float weightSum = 0.005;
    float ao = 0.005;
    // 根据深度差抑制跨物体模糊，保留栏杆、门框等细小构件。
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 delta = vec2(float(x), float(y));
        vec2 tap = texture2D(tAO, vUv + delta / res).rg;
        float dz = (tap.g - depth) / (0.025 + depth * 0.012);
        float w = 1.0 / (1.0 + 0.65 * dot(delta, delta) + dz * dz);
        ao += tap.r * w;
        weightSum += w;
      }
    }
    gl_FragColor = vec4(color.rgb * (ao / weightSum), color.a);
  }
`;

/** 复用主画面的深度，半分辨率估算环境遮蔽，再按完整深度合成，无须重绘校园网格。 */
export class ContactShadowsPass extends Pass {
  private readonly target = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType, format: THREE.RGFormat, depthBuffer: false,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });
  private readonly depth = { value: null as THREE.DepthTexture | null };
  private readonly color = { value: null as THREE.Texture | null };
  private readonly sample: THREE.ShaderMaterial;
  private readonly blend: THREE.ShaderMaterial;
  private readonly quad = new FullScreenQuad();

  constructor(camera: THREE.PerspectiveCamera) {
    super();
    const uniforms = { tDepth: this.depth, projectionInverse: { value: camera.projectionMatrixInverse } };
    const settings = { vertexShader, depthTest: false, depthWrite: false };
    this.sample = new THREE.ShaderMaterial({ ...settings, uniforms, fragmentShader: occlusion });
    this.blend = new THREE.ShaderMaterial({
      ...settings, fragmentShader: combine,
      uniforms: { ...uniforms, tColor: this.color, tAO: { value: this.target.texture } },
    });
  }

  public setSize(width: number, height: number): void {
    this.target.setSize(Math.ceil(width / 2), Math.ceil(height / 2));
  }

  public render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    this.depth.value = readBuffer.depthTexture;
    this.color.value = readBuffer.texture;
    renderer.setRenderTarget(this.target);
    this.quad.material = this.sample;
    this.quad.render(renderer);
    renderer.setRenderTarget(writeBuffer);
    this.quad.material = this.blend;
    this.quad.render(renderer);
  }

  public dispose(): void {
    this.quad.dispose();
    this.target.dispose();
    this.sample.dispose();
    this.blend.dispose();
  }
}
