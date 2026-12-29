// Draw SLO hatching in meters on the vertical faces of the selected footprint.
function createSloHatching() {
  let gl, program, buffer, matrixUniform, positionAttribute, uvAttribute;
  let edgeProgram, edgeBuffer, edgeMatrix, edgeViewport, edgeWidth;
  let edgeStart, edgeEnd, edgeCorner, edgeCount = 0;
  let origin, scale, vertexCount = 0;
  const vertexSource = `#version 300 es
    in vec3 a_position;
    in vec2 a_uv;
    uniform mat4 u_matrix;
    out vec2 v_uv;
    void main() {
      v_uv = a_uv;
      gl_Position = u_matrix * vec4(a_position, 1.0);
    }`;
  const fragmentSource = `#version 300 es
    precision highp float;
    in vec2 v_uv;
    out vec4 color;
    void main() {
      float phase = (v_uv.x + v_uv.y) / 2.2;
      float pixel = fwidth(phase);
      float distanceToLine = abs(fract(phase + 0.5) - 0.5);
      float line = 1.0 - smoothstep(0.12 - pixel * 0.5, 0.12 + pixel * 0.5, distanceToLine);
      line = mix(line, 0.24, smoothstep(0.35, 0.9, pixel));
      float alpha = 0.88 * line;
      color = vec4(vec3(0.36, 0.78, 0.96) * alpha, alpha);
    }`;
  const edgeVertexSource = `#version 300 es
    in vec3 a_start;
    in vec3 a_end;
    in vec2 a_corner;
    uniform mat4 u_matrix;
    uniform vec2 u_viewport;
    uniform float u_width;
    void main() {
      vec4 a = u_matrix * vec4(a_start, 1.0);
      vec4 b = u_matrix * vec4(a_end, 1.0);
      vec2 direction = (b.xy / b.w - a.xy / a.w) * u_viewport;
      direction = normalize(direction + vec2(0.000001));
      vec2 normal = vec2(-direction.y, direction.x);
      vec4 p = mix(a, b, a_corner.x);
      vec2 cap = direction * (a_corner.x * 2.0 - 1.0);
      p.xy += (normal * a_corner.y + cap) * u_width * 2.0 / u_viewport * p.w;
      gl_Position = p;
    }`;
  const edgeFragmentSource = `#version 300 es
    precision highp float;
    out vec4 color;
    void main() {
      color = vec4(0.22, 0.72, 0.96, 1.0);
    }`;
  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  }
  function link(vertexCode, fragmentCode) {
    const result = gl.createProgram();
    const vertex = compile(gl.VERTEX_SHADER, vertexCode);
    const fragment = compile(gl.FRAGMENT_SHADER, fragmentCode);
    gl.attachShader(result, vertex);
    gl.attachShader(result, fragment);
    gl.linkProgram(result);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(result, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(result));
    return result;
  }
  return {
    id:"slo-hatching", type:"custom", renderingMode:"3d",
    onAdd(map, context) {
      gl = context;
      program = link(vertexSource, fragmentSource);
      matrixUniform = gl.getUniformLocation(program, "u_matrix");
      positionAttribute = gl.getAttribLocation(program, "a_position");
      uvAttribute = gl.getAttribLocation(program, "a_uv");
      buffer = gl.createBuffer();
      edgeProgram = link(edgeVertexSource, edgeFragmentSource);
      edgeMatrix = gl.getUniformLocation(edgeProgram, "u_matrix");
      edgeViewport = gl.getUniformLocation(edgeProgram, "u_viewport");
      edgeWidth = gl.getUniformLocation(edgeProgram, "u_width");
      edgeStart = gl.getAttribLocation(edgeProgram, "a_start");
      edgeEnd = gl.getAttribLocation(edgeProgram, "a_end");
      edgeCorner = gl.getAttribLocation(edgeProgram, "a_corner");
      edgeBuffer = gl.createBuffer();
    },
    setVolume(geometry, base, top) {
      vertexCount = 0;
      edgeCount = 0;
      if (!geometry || top <= base || !gl) return;
      const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
      const first = polygons[0]?.[0]?.[0];
      if (!first) return;
      origin = maplibregl.MercatorCoordinate.fromLngLat(first);
      scale = origin.meterInMercatorCoordinateUnits();
      const vertices = [];
      const edges = [];
      function addEdge(a, b) {
        for (const corner of [[0,-1],[1,-1],[0,1],[0,1],[1,-1],[1,1]])
          edges.push(...a,...b,...corner);
      }
      for (const polygon of polygons) for (const [ringIndex, sourceRing] of polygon.entries()) {
        // Courtyards and excluded setback areas must not generate SLO walls or posts.
        if (ringIndex !== 0) continue;
        const coordinates = sourceRing.map(point=>maplibregl.MercatorCoordinate.fromLngLat(point));
        let area = 0;
        for (let i=1; i<coordinates.length; i++) {
          const a=coordinates[i-1], b=coordinates[i];
          area += (a.x-origin.x)*(b.y-origin.y) - (b.x-origin.x)*(a.y-origin.y);
        }
        const ring = (area > 0) === (ringIndex === 0) ? coordinates : coordinates.reverse();
        let distance = 0;
        for (let i=1; i<ring.length; i++) {
          const a = ring[i-1], b = ring[i];
          const ax = (a.x-origin.x)/scale, ay = (a.y-origin.y)/scale;
          const bx = (b.x-origin.x)/scale, by = (b.y-origin.y)/scale;
          const end = distance + Math.hypot(bx-ax, by-ay);
          const lowA = [ax,ay,base,distance,base], lowB = [bx,by,base,end,base];
          const highA = [ax,ay,top,distance,top], highB = [bx,by,top,end,top];
          vertices.push(...lowA,...lowB,...highA,...highA,...lowB,...highB);
          addEdge([ax,ay,top], [bx,by,top]);
          distance = end;
        }
        const corners = ring.slice(0,-1).map(point=>[(point.x-origin.x)/scale,(point.y-origin.y)/scale]);
        // Remove survey vertices along straight edges before placing vertical posts.
        let changed = true;
        while (changed && corners.length > 3) {
          changed = false;
          for (let i=0; i<corners.length; i++) {
            const a=corners[(i+corners.length-1)%corners.length], b=corners[i], c=corners[(i+1)%corners.length];
            const dx=c[0]-a[0], dy=c[1]-a[1], length=Math.hypot(dx,dy);
            const deviation=length ? Math.abs(dx*(b[1]-a[1])-dy*(b[0]-a[0]))/length : 0;
            if (deviation<0.6 || Math.min(Math.hypot(b[0]-a[0],b[1]-a[1]),Math.hypot(c[0]-b[0],c[1]-b[1]))<1) {
              corners.splice(i,1);
              changed = true;
              break;
            }
          }
        }
        for (let i=0; i<corners.length; i++) {
          const a=corners[(i+corners.length-1)%corners.length], b=corners[i], c=corners[(i+1)%corners.length];
          const u=[b[0]-a[0],b[1]-a[1]], v=[c[0]-b[0],c[1]-b[1]];
          const length=Math.hypot(...u)*Math.hypot(...v);
          if (length && (u[0]*v[0]+u[1]*v[1])/length < Math.cos(Math.PI/6))
            addEdge([b[0],b[1],base], [b[0],b[1],top]);
        }
      }
      vertexCount = vertices.length / 5;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
      edgeCount = edges.length / 8;
      gl.bindBuffer(gl.ARRAY_BUFFER, edgeBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(edges), gl.STATIC_DRAW);
    },
    render(context, options) {
      if (!vertexCount) return;
      const m = options.defaultProjectionData.mainMatrix;
      // Translate in double precision before uploading local meter coordinates.
      const matrix = new Float32Array(16);
      for (let row=0; row<4; row++) {
        for (let col=0; col<3; col++) matrix[col*4+row] = m[col*4+row]*scale;
        matrix[12+row] = m[row]*origin.x + m[4+row]*origin.y + m[12+row];
      }
      gl.useProgram(program);
      gl.uniformMatrix4fv(matrixUniform, false, matrix);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(positionAttribute);
      gl.enableVertexAttribArray(uvAttribute);
      gl.vertexAttribPointer(positionAttribute, 3, gl.FLOAT, false, 20, 0);
      gl.vertexAttribPointer(uvAttribute, 2, gl.FLOAT, false, 20, 12);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      gl.frontFace(gl.CCW);
      gl.depthMask(false);
      gl.drawArrays(gl.TRIANGLES, 0, vertexCount);
      gl.disable(gl.CULL_FACE);
      gl.disableVertexAttribArray(positionAttribute);
      gl.disableVertexAttribArray(uvAttribute);
      gl.useProgram(edgeProgram);
      gl.uniformMatrix4fv(edgeMatrix, false, matrix);
      gl.uniform2f(edgeViewport, gl.drawingBufferWidth, gl.drawingBufferHeight);
      const pixelRatio = gl.drawingBufferWidth / (gl.canvas.clientWidth || gl.drawingBufferWidth);
      gl.uniform1f(edgeWidth, 0.9 * pixelRatio);
      gl.bindBuffer(gl.ARRAY_BUFFER, edgeBuffer);
      for (const attribute of [edgeStart, edgeEnd, edgeCorner]) gl.enableVertexAttribArray(attribute);
      gl.vertexAttribPointer(edgeStart, 3, gl.FLOAT, false, 32, 0);
      gl.vertexAttribPointer(edgeEnd, 3, gl.FLOAT, false, 32, 12);
      gl.vertexAttribPointer(edgeCorner, 2, gl.FLOAT, false, 32, 24);
      gl.drawArrays(gl.TRIANGLES, 0, edgeCount);
      for (const attribute of [edgeStart, edgeEnd, edgeCorner]) gl.disableVertexAttribArray(attribute);
      gl.depthMask(true);
    },
    onRemove() {
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.deleteBuffer(edgeBuffer);
      gl.deleteProgram(edgeProgram);
      gl = null;
      vertexCount = 0;
    },
  };
}
