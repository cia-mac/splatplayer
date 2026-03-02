/**
 * PLY Parser for Gaussian Splat files.
 * Parses binary PLY files containing splat data (position, color, opacity, scale, rotation).
 */

/**
 * Parse a PLY header from raw bytes and return header info + data offset.
 */
function parseHeader(buffer) {
  const decoder = new TextDecoder();
  const headerEnd = findHeaderEnd(new Uint8Array(buffer));
  if (headerEnd === -1) throw new Error('Invalid PLY: no end_header found');

  const headerText = decoder.decode(new Uint8Array(buffer, 0, headerEnd));
  const lines = headerText.split('\n').map(l => l.trim()).filter(Boolean);

  if (lines[0] !== 'ply') throw new Error('Not a PLY file');

  let format = null;
  const elements = [];
  let currentElement = null;

  for (const line of lines) {
    if (line.startsWith('format ')) {
      format = line.split(' ')[1];
    } else if (line.startsWith('element ')) {
      const parts = line.split(' ');
      currentElement = { name: parts[1], count: parseInt(parts[2], 10), properties: [] };
      elements.push(currentElement);
    } else if (line.startsWith('property ') && currentElement) {
      const parts = line.split(' ');
      currentElement.properties.push({ type: parts[1], name: parts[2] });
    }
  }

  return { format, elements, dataOffset: headerEnd };
}

/**
 * Find the byte offset just after "end_header\n"
 */
function findHeaderEnd(bytes) {
  const marker = [101, 110, 100, 95, 104, 101, 97, 100, 101, 114]; // "end_header"
  for (let i = 0; i < Math.min(bytes.length, 4096); i++) {
    let match = true;
    for (let j = 0; j < marker.length; j++) {
      if (bytes[i + j] !== marker[j]) { match = false; break; }
    }
    if (match) {
      // Skip past "end_header" and the newline
      let offset = i + marker.length;
      if (bytes[offset] === 0x0D) offset++; // \r
      if (bytes[offset] === 0x0A) offset++; // \n
      return offset;
    }
  }
  return -1;
}

/**
 * Get the byte size for a PLY property type.
 */
function propertySize(type) {
  switch (type) {
    case 'float': case 'float32': case 'int': case 'int32': case 'uint': case 'uint32': return 4;
    case 'double': case 'float64': return 8;
    case 'short': case 'int16': case 'uint16': case 'ushort': return 2;
    case 'char': case 'int8': case 'uint8': case 'uchar': return 1;
    default: return 4;
  }
}

/**
 * Parse Gaussian Splat data from a PLY ArrayBuffer.
 * Returns: { positions, colors, opacities, scales, rotations, vertexCount, metadata }
 */
export function parsePLY(buffer) {
  const { format, elements, dataOffset } = parseHeader(buffer);

  if (format !== 'binary_little_endian') {
    throw new Error(`Unsupported PLY format: ${format}. Only binary_little_endian is supported.`);
  }

  const vertexElement = elements.find(e => e.name === 'vertex');
  if (!vertexElement) throw new Error('No vertex element found in PLY');

  const vertexCount = vertexElement.count;
  const props = vertexElement.properties;

  // Calculate vertex stride (bytes per vertex)
  const vertexStride = props.reduce((sum, p) => sum + propertySize(p.type), 0);

  // Build property offset map
  const propOffsets = {};
  let offset = 0;
  for (const p of props) {
    propOffsets[p.name] = offset;
    offset += propertySize(p.type);
  }

  const dataView = new DataView(buffer, dataOffset);

  // Allocate output arrays
  const positions = new Float32Array(vertexCount * 3);
  const colors = new Float32Array(vertexCount * 3);
  const opacities = new Float32Array(vertexCount);
  const scales = new Float32Array(vertexCount * 3);
  const rotations = new Float32Array(vertexCount * 4);

  const hasX = 'x' in propOffsets;
  const hasDC = 'f_dc_0' in propOffsets;
  const hasOpacity = 'opacity' in propOffsets;
  const hasScale = 'scale_0' in propOffsets;
  const hasRot = 'rot_0' in propOffsets;

  for (let i = 0; i < vertexCount; i++) {
    const base = i * vertexStride;

    // Position
    if (hasX) {
      positions[i * 3]     = dataView.getFloat32(base + propOffsets.x, true);
      positions[i * 3 + 1] = dataView.getFloat32(base + propOffsets.y, true);
      positions[i * 3 + 2] = dataView.getFloat32(base + propOffsets.z, true);
    }

    // Color from spherical harmonic DC component (SH0)
    // Convert SH DC to RGB: color = SH_C0 * f_dc + 0.5
    if (hasDC) {
      const SH_C0 = 0.28209479177387814;
      colors[i * 3]     = SH_C0 * dataView.getFloat32(base + propOffsets.f_dc_0, true) + 0.5;
      colors[i * 3 + 1] = SH_C0 * dataView.getFloat32(base + propOffsets.f_dc_1, true) + 0.5;
      colors[i * 3 + 2] = SH_C0 * dataView.getFloat32(base + propOffsets.f_dc_2, true) + 0.5;
    }

    // Opacity (sigmoid)
    if (hasOpacity) {
      const rawOpacity = dataView.getFloat32(base + propOffsets.opacity, true);
      opacities[i] = 1.0 / (1.0 + Math.exp(-rawOpacity));
    }

    // Scale (exp)
    if (hasScale) {
      scales[i * 3]     = Math.exp(dataView.getFloat32(base + propOffsets.scale_0, true));
      scales[i * 3 + 1] = Math.exp(dataView.getFloat32(base + propOffsets.scale_1, true));
      scales[i * 3 + 2] = Math.exp(dataView.getFloat32(base + propOffsets.scale_2, true));
    }

    // Rotation quaternion (normalize)
    if (hasRot) {
      const r0 = dataView.getFloat32(base + propOffsets.rot_0, true);
      const r1 = dataView.getFloat32(base + propOffsets.rot_1, true);
      const r2 = dataView.getFloat32(base + propOffsets.rot_2, true);
      const r3 = dataView.getFloat32(base + propOffsets.rot_3, true);
      const len = Math.sqrt(r0*r0 + r1*r1 + r2*r2 + r3*r3) || 1;
      rotations[i * 4]     = r0 / len;
      rotations[i * 4 + 1] = r1 / len;
      rotations[i * 4 + 2] = r2 / len;
      rotations[i * 4 + 3] = r3 / len;
    }
  }

  // Parse metadata elements (extrinsic, intrinsic, etc.)
  let metadata = {};
  let metaOffset = vertexCount * vertexStride;
  for (const el of elements) {
    if (el.name === 'vertex') continue;
    const elStride = el.properties.reduce((sum, p) => sum + propertySize(p.type), 0);
    const values = [];
    for (let i = 0; i < el.count; i++) {
      const prop = el.properties[0];
      const byteOff = dataOffset + (vertexCount * vertexStride) + (metaOffset - vertexCount * vertexStride) + i * elStride;
      if (byteOff + elStride <= buffer.byteLength) {
        if (prop.type === 'float' || prop.type === 'float32') {
          values.push(dataView.getFloat32(metaOffset + i * elStride, true));
        } else if (prop.type === 'uint' || prop.type === 'uint32') {
          values.push(dataView.getUint32(metaOffset + i * elStride, true));
        } else if (prop.type === 'int' || prop.type === 'int32') {
          values.push(dataView.getInt32(metaOffset + i * elStride, true));
        } else if (prop.type === 'uchar' || prop.type === 'uint8') {
          values.push(dataView.getUint8(metaOffset + i * elStride));
        }
      }
    }
    metadata[el.name] = values;
    metaOffset += el.count * elStride;
  }

  return { positions, colors, opacities, scales, rotations, vertexCount, metadata };
}

/**
 * Apply depth-based processing to parsed PLY data:
 *   1. Compute Z depth percentiles (p25, p75)
 *   2. Cull 80% of the closest 25% of points (foreground thinning)
 *   3. Compute per-vertex size multiplier (smooth gradient by depth)
 *
 * Returns a new data object with filtered arrays + depthSizes Float32Array.
 */
export function applyDepthProcessing(data) {
  const { positions, colors, opacities, scales, rotations, vertexCount } = data;

  // --- Step 1: Gather Z values and compute percentiles ---
  // Sample for percentile estimation (full sort of 1M+ is expensive)
  const sampleStep = Math.max(1, Math.floor(vertexCount / 10000));
  const zSamples = [];
  for (let i = 0; i < vertexCount; i += sampleStep) {
    zSamples.push(positions[i * 3 + 2]);
  }
  zSamples.sort((a, b) => a - b);

  const p25 = zSamples[Math.floor(zSamples.length * 0.25)];
  const p75 = zSamples[Math.floor(zSamples.length * 0.75)];
  const zMin = zSamples[0];
  const zMax = zSamples[zSamples.length - 1];

  // --- Step 2: Mark foreground points for culling ---
  // Closest 25% (z < p25): keep only 20% (cull 80%)
  // Use a deterministic hash per vertex index for reproducible culling
  const keep = new Uint8Array(vertexCount);
  let keepCount = 0;

  for (let i = 0; i < vertexCount; i++) {
    const z = positions[i * 3 + 2];
    if (z < p25) {
      // Foreground — keep ~20% using simple hash
      // hash = (i * 2654435761) >>> 0 gives decent distribution
      const hash = ((i * 2654435761) >>> 0) % 100;
      if (hash < 20) {
        keep[i] = 1;
        keepCount++;
      }
    } else {
      keep[i] = 1;
      keepCount++;
    }
  }

  // --- Step 3: Build filtered arrays + depth sizes ---
  const outPositions = new Float32Array(keepCount * 3);
  const outColors = new Float32Array(keepCount * 3);
  const outOpacities = new Float32Array(keepCount);
  const outScales = new Float32Array(keepCount * 3);
  const outRotations = new Float32Array(keepCount * 4);
  const depthSizes = new Float32Array(keepCount);

  const zRange = zMax - zMin || 1;
  let outIdx = 0;

  for (let i = 0; i < vertexCount; i++) {
    if (!keep[i]) continue;

    const z = positions[i * 3 + 2];
    const zNorm = (z - zMin) / zRange; // 0 = closest, 1 = farthest

    // Smooth size mapping using smoothstep-style interpolation
    let size;
    if (zNorm < 0.25) {
      // Closest zone: 0.25x → 1.0x (smoothstep)
      const t = zNorm / 0.25;
      const s = t * t * (3 - 2 * t); // smoothstep
      size = 0.25 + s * 0.75;
    } else if (zNorm > 0.75) {
      // Farthest zone: 1.0x → 4.0x (smoothstep)
      const t = (zNorm - 0.75) / 0.25;
      const s = t * t * (3 - 2 * t);
      size = 1.0 + s * 3.0;
    } else {
      size = 1.0;
    }

    depthSizes[outIdx] = size;

    outPositions[outIdx * 3]     = positions[i * 3];
    outPositions[outIdx * 3 + 1] = positions[i * 3 + 1];
    outPositions[outIdx * 3 + 2] = positions[i * 3 + 2];

    outColors[outIdx * 3]     = colors[i * 3];
    outColors[outIdx * 3 + 1] = colors[i * 3 + 1];
    outColors[outIdx * 3 + 2] = colors[i * 3 + 2];

    outOpacities[outIdx] = opacities[i];

    outScales[outIdx * 3]     = scales[i * 3];
    outScales[outIdx * 3 + 1] = scales[i * 3 + 1];
    outScales[outIdx * 3 + 2] = scales[i * 3 + 2];

    outRotations[outIdx * 4]     = rotations[i * 4];
    outRotations[outIdx * 4 + 1] = rotations[i * 4 + 1];
    outRotations[outIdx * 4 + 2] = rotations[i * 4 + 2];
    outRotations[outIdx * 4 + 3] = rotations[i * 4 + 3];

    outIdx++;
  }

  return {
    positions: outPositions,
    colors: outColors,
    opacities: outOpacities,
    scales: outScales,
    rotations: outRotations,
    depthSizes,
    vertexCount: keepCount,
    metadata: data.metadata,
  };
}
