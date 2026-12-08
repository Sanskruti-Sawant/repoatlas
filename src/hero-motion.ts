const vertexSource = `
  attribute vec2 position;
  varying vec2 screenUv;

  void main() {
    screenUv = vec2(.5 + position.x * .5, .5 - position.y * .5);
    gl_Position = vec4(position, 0.0, 1.0);
  }
`;

const fragmentSource = `
  precision mediump float;
  varying vec2 screenUv;
  uniform sampler2D artwork;
  uniform vec4 crop;
  uniform float time;

  void main() {
    vec2 uv = crop.xy + screenUv * crop.zw;
    float phase = time * .52;
    float alongFold = uv.y * 8.1 - uv.x * 4.5;
    float roll = sin(alongFold + phase + .62 * sin(uv.x * 6.0 - phase * .66));
    float cross = sin(uv.y * 12.0 + uv.x * 9.0 - phase * .8);
    float sway = sin(uv.y * 7.5 + uv.x * 3.8 + phase * .81);
    float ribbons = smoothstep(.27, .76, uv.x) * smoothstep(0.0, 1.8, time);

    vec2 warp = vec2(
      .020 * sway + .007 * cross,
      .038 * roll + .011 * cross
    ) * ribbons;

    // Taper each displacement component before its texture edge.
    vec2 room = min(uv, 1.0 - uv);
    warp *= smoothstep(vec2(.001), vec2(.061), room);
    gl_FragColor = texture2D(artwork, uv + warp);
  }
`;

function compile(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  gl.deleteShader(shader);
  return null;
}

function createRenderer(gl: WebGLRenderingContext, image: HTMLImageElement) {
  const vertex = compile(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) return null;

  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;

  const buffer = gl.createBuffer();
  const texture = gl.createTexture();
  if (!buffer || !texture) return null;

  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, 'position');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);

  const crop = gl.getUniformLocation(program, 'crop');
  const time = gl.getUniformLocation(program, 'time');
  return {
    resize(width: number, height: number, positionX: number, positionY: number) {
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
      const visibleWidth = width / (image.naturalWidth * scale);
      const visibleHeight = height / (image.naturalHeight * scale);
      gl.uniform4f(crop, (1 - visibleWidth) * positionX, (1 - visibleHeight) * positionY, visibleWidth, visibleHeight);
    },
    draw(elapsed: number) {
      gl.uniform1f(time, elapsed);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
  };
}

export async function mountHeroMotion(hero: HTMLElement, continuation: HTMLElement, reduceMotion: MediaQueryList) {
  const art = hero.querySelector<HTMLElement>('.hero-art')!;
  const canvas = art.querySelector<HTMLCanvasElement>('.hero-motion')!;
  const blend = continuation.querySelector<HTMLElement>('.workspace-blend')!;
  const mirror = blend.querySelector<HTMLCanvasElement>('.hero-motion')!;
  const image = new Image();
  image.src = '/hero-glass.webp';
  try { await image.decode(); } catch { return; }

  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, powerPreference: 'low-power' });
  if (!gl) return;

  const reflection = mirror.getContext('2d', { alpha: false });
  let renderer = createRenderer(gl, image);
  const onscreen = new Set<Element>();
  let frame = 0;
  let elapsed = 0;
  let previous = 0;

  function resize() {
    const { clientWidth: width, clientHeight: height } = art;
    if (!width || !height || !renderer) return;
    const density = Math.min(devicePixelRatio, 1.25, Math.sqrt(1_300_000 / (width * height)));
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    mirror.width = canvas.width;
    mirror.height = canvas.height;

    const position = getComputedStyle(art).backgroundPosition.split(' ');
    const fraction = (value: string) => value === 'center' ? .5 : parseFloat(value) / 100;
    renderer.resize(width, height, fraction(position[0]), fraction(position[1]));
  }

  function tick(now: number) {
    if (previous) elapsed += Math.min(now - previous, 50) / 1000;
    previous = now;
    renderer?.draw(elapsed);
    art.setAttribute('data-motion', '');

    if (reflection && onscreen.has(continuation)) {
      reflection.drawImage(canvas, 0, 0);
      blend.setAttribute('data-motion', '');
    } else {
      blend.removeAttribute('data-motion');
    }

    frame = requestAnimationFrame(tick);
  }

  function sync() {
    const animate = renderer && onscreen.size > 0 && !document.hidden && !reduceMotion.matches;
    if (animate && !frame) frame = requestAnimationFrame(tick);
    if (!animate && frame) {
      cancelAnimationFrame(frame);
      frame = 0;
      previous = 0;
    }
    if (!renderer || reduceMotion.matches) {
      art.removeAttribute('data-motion');
      blend.removeAttribute('data-motion');
    }
  }

  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    renderer = null;
    sync();
  });
  canvas.addEventListener('webglcontextrestored', () => {
    renderer = createRenderer(gl, image);
    resize();
    sync();
  });
  const visibility = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) onscreen.add(entry.target);
      else onscreen.delete(entry.target);
    }
    sync();
  });
  visibility.observe(hero);
  visibility.observe(continuation);
  new ResizeObserver(resize).observe(art);
  document.addEventListener('visibilitychange', sync);
  reduceMotion.addEventListener('change', sync);
  resize();
}
