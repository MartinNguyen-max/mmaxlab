import { createNoiseData, NOISE_SIZE } from './noiseTexture.ts';
import { createEdgeData, MAX_EDGES, PIECES, placePieces, SEEDS } from './pieces.ts';
import {
  fragmentShader,
  SCENE_RANGE,
  sceneAt,
  SCENES,
  VERTEX_SHADER,
  type Scene,
} from './shader.ts';

const UNIFORMS = [
  'uRes',
  'uTime',
  'uLaunch',
  'uDrift',
  'uMouse',
  'uSingularity',
  'uFocus',
  'uBoost',
  'uAfter',
  // only in the `blast` scene:
  'uEdges',
  'uSeeds',
  'uPlace',
  'uInverse',
] as const;
type UniformName = (typeof UNIFORMS)[number];

/** Max rendered pixels; the soft scene upscales well, so we trade pixels for frame rate. */
const PIXEL_BUDGET = 1_000_000;
const MIN_QUALITY = 0.45;
/** Without scrolling or pointer movement for this long, 30 fps is plenty for the slow ambient motion. */
const IDLE_AFTER = 1500;
/** Slower than this (ms per frame) at the lowest quality: the device can't run it, so stop trying. */
const HOPELESS_FRAME = 80;
/** Frames per quality decision. */
const WINDOW = 30;

export interface CosmosState {
  launch: number;
  drift: number;
  mouseX: number;
  mouseY: number;
  singularity: number;
  focusX: number;
  focusY: number;
  /** 0..1 warp kick from scroll velocity; decays on its own. */
  boost: number;
  /** Viewport heights scrolled past the launch sequence (drives planet parallax). */
  after: number;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

interface SceneProgram {
  program: WebGLProgram;
  uniforms: Record<UniformName, WebGLUniformLocation | null>;
}

interface CosmosOptions {
  /** The first frame is on the canvas (again, after a lost context). */
  onReady: () => void;
  /** Nothing to show: context lost, shaders failed or the device is far too slow. */
  onUnavailable: () => void;
}

export class Cosmos {
  /** Target values, set from outside (scroll, pointer, theme). */
  readonly target: CosmosState = {
    launch: 0,
    drift: 0,
    mouseX: 0,
    mouseY: 0,
    singularity: 1,
    focusX: 0,
    focusY: 0.07,
    boost: 0,
    after: 0,
  };
  /** Smoothed values actually sent to the GPU. */
  readonly current: CosmosState = { ...this.target };

  private gl: WebGL2RenderingContext;
  private programs: Partial<Record<Scene, SceneProgram>> = {};
  private readonly place = new Float32Array(PIECES * 4);
  private readonly inverse = new Float32Array(PIECES * 4);
  /** Scenes being compiled, with the timer that polls each. */
  private readonly compiling = new Map<Scene, number>();
  private scene: Scene = 'hole';
  private shown = false;
  /** start() was called; the loop may still be paused because the tab is hidden. */
  private wanted = false;
  private lastActive = 0;
  private raf = 0;
  private running = false;
  private time = 0;
  private lastNow = 0;
  private quality: Record<Scene, number> = { hole: 1, blast: 1, far: 1 };
  private hopelessWindows = 0;
  private contextLosses = 0;
  private frameTimes: number[] = [];
  private resizeObserver: ResizeObserver;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly options: CosmosOptions,
  ) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error('WebGL2 not supported');
    this.gl = gl;
    this.time = 12 + Math.random() * 40; // start mid-flow so the corona is already alive

    this.setup();
    this.lastActive = performance.now();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.resize();

    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  /** Jump smoothed values to their targets (used on first paint and for reduced motion). */
  snap(): void {
    Object.assign(this.current, this.target);
  }

  /** Compile the scene for the current scroll position, then the others together. */
  load(): void {
    if (this.gl.isContextLost()) return;
    const missing = SCENES.filter((name) => !this.programs[name] && !this.compiling.has(name));
    if (this.shown) missing.forEach((name) => this.compile(name));
    else if (this.compiling.size === 0) this.compile(sceneAt(this.target.launch));
  }

  private cancelCompiling(): void {
    this.compiling.forEach((timer) => clearTimeout(timer));
    this.compiling.clear();
  }

  /** Scrolling or pointer movement: go back to the full frame rate. */
  poke(): void {
    this.lastActive = performance.now();
  }

  start(): void {
    this.wanted = true;
    this.resume();
  }

  stop(): void {
    this.wanted = false;
    this.pause();
  }

  private resume(): void {
    if (this.running || !this.wanted || document.hidden) return;
    this.running = true;
    this.lastNow = performance.now();
    this.frameTimes.length = 0;
    this.raf = requestAnimationFrame(this.tick);
  }

  private pause(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  /** Render one frame without advancing time. */
  renderOnce(): void {
    this.snap();
    this.draw();
  }

  destroy(): void {
    this.stop();
    this.cancelCompiling();
    this.resizeObserver.disconnect();
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
  }

  private setup(): void {
    const { gl } = this;
    gl.bindVertexArray(gl.createVertexArray());
    const texture = (unit: number) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    };
    const { TEXTURE_2D, RGBA, UNSIGNED_BYTE, FLOAT } = gl;
    const n = NOISE_SIZE;
    texture(0); // uNoise
    gl.texImage2D(TEXTURE_2D, 0, gl.RGBA8, n, n, 0, RGBA, UNSIGNED_BYTE, createNoiseData());
    texture(1); // uEdges
    gl.texImage2D(TEXTURE_2D, 0, gl.RGBA32F, MAX_EDGES, PIECES, 0, RGBA, FLOAT, createEdgeData());
  }

  /**
   * Compiles one scene without blocking: asking for any status before the driver is done freezes the
   * page (seconds, on Windows), so only the non-blocking COMPLETION_STATUS is polled.
   */
  private compile(name: Scene): void {
    const { gl } = this;
    const parallel = gl.getExtension('KHR_parallel_shader_compile');
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX_SHADER],
      [gl.FRAGMENT_SHADER, fragmentShader(name)],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) continue;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader); // freed together with the program
    }
    gl.linkProgram(program);

    const check = () => {
      if (gl.isContextLost()) return;
      if (parallel && gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR) === false) {
        this.compiling.set(name, window.setTimeout(check, 50));
        return;
      }
      this.compiling.delete(name);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        console.warn(`Cosmos: "${name}" shader failed`, gl.getProgramInfoLog(program));
        if (!this.shown) this.giveUp();
        return;
      }
      const uniforms = {} as SceneProgram['uniforms'];
      for (const u of UNIFORMS) uniforms[u] = gl.getUniformLocation(program, u);
      this.programs[name] = { program, uniforms };
      if (name === 'blast') {
        gl.useProgram(program);
        gl.uniform1i(uniforms.uEdges, 1);
        gl.uniform2fv(uniforms.uSeeds, SEEDS.flat());
      }
      if (!this.running) this.draw();
      if (!this.shown) {
        this.shown = true;
        this.options.onReady();
      }
      this.load();
    };
    this.compiling.set(name, window.setTimeout(check, 50));
  }

  private giveUp(): void {
    this.shown = false;
    this.destroy();
    this.options.onUnavailable();
  }

  private resize(): void {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const budgetScale = Math.sqrt(PIXEL_BUDGET / (w * h));
    const scale = Math.min(dpr, budgetScale) * this.quality[this.scene];
    const width = Math.max(1, Math.round(w * scale));
    const height = Math.max(1, Math.round(h * scale));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      this.gl.viewport(0, 0, width, height);
      // Resizing clears the canvas; redraw right away so no empty frame is ever shown.
      this.draw();
    } else if (!this.running) {
      this.draw();
    }
  }

  private goodWindows = 0;

  /** Lower the resolution if the device struggles. Each scene has its own cost, so its own quality. */
  private adaptQuality(dt: number, idle: boolean): void {
    this.frameTimes.push(dt);
    if (this.frameTimes.length < WINDOW) return;
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    this.frameTimes.length = 0;
    const quality = this.quality[this.scene];
    // Step down quickly when struggling, step up only after ~5 s of smooth frames,
    // so the resolution doesn't flip back and forth.
    if (avg > (idle ? 42 : 24)) {
      this.goodWindows = 0;
      if (quality > MIN_QUALITY) {
        this.quality[this.scene] = Math.max(MIN_QUALITY, quality - 0.15);
        this.resize();
      } else if (avg > HOPELESS_FRAME && ++this.hopelessWindows >= 3) {
        this.giveUp();
      }
      return;
    }
    this.hopelessWindows = 0;
    if (avg < 14 && quality < 1) {
      if (++this.goodWindows >= 10) {
        this.goodWindows = 0;
        this.quality[this.scene] = Math.min(1, quality + 0.1);
        this.resize();
      }
    } else {
      this.goodWindows = 0;
    }
  }

  private tick = (now: number): void => {
    if (!this.running) return;
    const idle = now - this.lastActive > IDLE_AFTER;
    if (idle && now - this.lastNow < 30) {
      this.raf = requestAnimationFrame(this.tick);
      return;
    }
    const dt = Math.min(now - this.lastNow, 100);
    this.lastNow = now;
    this.time += dt / 1000;
    // Frames are slow while another scene compiles; that says nothing about the GPU.
    if (this.shown && this.compiling.size === 0) this.adaptQuality(dt, idle);
    if (!this.running) return; // gave up

    const k = 1 - Math.exp(-dt / 140); // frame-rate independent easing (~140 ms)
    const kSlow = 1 - Math.exp(-dt / 420);
    const c = this.current;
    const t = this.target;
    c.launch = lerp(c.launch, t.launch, k);
    c.drift = lerp(c.drift, t.drift, k);
    c.after = lerp(c.after, t.after, k);
    c.mouseX = lerp(c.mouseX, t.mouseX, kSlow);
    c.mouseY = lerp(c.mouseY, t.mouseY, kSlow);
    c.singularity = lerp(c.singularity, t.singularity, kSlow);
    c.focusX = lerp(c.focusX, t.focusX, k);
    c.focusY = lerp(c.focusY, t.focusY, k);
    t.boost *= Math.exp(-dt / 260);
    c.boost = lerp(c.boost, t.boost, 1 - Math.exp(-dt / 90));

    this.draw();
    this.raf = requestAnimationFrame(this.tick);
  };

  private draw(): void {
    const { gl, current: c } = this;
    if (gl.isContextLost()) return;
    const wantedScene = sceneAt(c.launch);
    // Still compiling? Hold the nearest scene that is ready at the edge of its range.
    const scene = this.programs[wantedScene]
      ? wantedScene
      : SCENES.find((name) => this.programs[name]);
    const ready = scene && this.programs[scene];
    if (!scene || !ready) return;
    if (scene !== this.scene) {
      this.scene = scene;
      this.frameTimes.length = 0;
      this.resize(); // may draw at the new size already; drawing again below is harmless
    }
    const [from, to] = SCENE_RANGE[scene];
    const u = ready.uniforms;
    gl.useProgram(ready.program);
    gl.uniform2f(u.uRes, this.canvas.width, this.canvas.height);
    gl.uniform1f(u.uTime, this.time);
    gl.uniform1f(u.uLaunch, Math.min(to, Math.max(from, c.launch)));
    gl.uniform1f(u.uDrift, c.drift);
    gl.uniform2f(u.uMouse, c.mouseX, c.mouseY);
    gl.uniform1f(u.uSingularity, c.singularity);
    gl.uniform2f(u.uFocus, c.focusX, c.focusY);
    gl.uniform1f(u.uBoost, c.boost);
    gl.uniform1f(u.uAfter, c.after);
    if (scene === 'blast') {
      // Both must match `shatter` and `R` in the shader's main().
      const x = Math.min(1, Math.max(0, (c.launch - 0.32) / 0.48));
      const radius = Math.min(0.155, (0.26 * this.canvas.width) / this.canvas.height) * 1.45;
      placePieces(x * x * (3 - 2 * x), radius, this.place, this.inverse);
      gl.uniform4fv(u.uPlace, this.place);
      gl.uniform4fv(u.uInverse, this.inverse);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private onVisibility = (): void => {
    if (document.hidden) this.pause();
    else this.resume();
  };

  private onContextLost = (event: Event): void => {
    event.preventDefault();
    this.cancelCompiling();
    this.pause();
    this.programs = {};
    // The GPU was reset. Try again once, but don't keep crashing it.
    if (++this.contextLosses > 1) this.giveUp();
    else {
      this.shown = false;
      this.options.onUnavailable();
    }
  };

  private onContextRestored = (): void => {
    this.setup();
    this.resize();
    this.load();
    this.resume();
  };
}
