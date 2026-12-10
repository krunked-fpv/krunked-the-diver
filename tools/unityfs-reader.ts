import fs from "node:fs";
import path from "node:path";

export const DEFAULT_STEAM_DIR =
  "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Dave the Diver";

export const COMMON_UNITY_STRINGS: Readonly<Record<number, string>> = {
  0: "AABB",
  5: "AnimationClip",
  19: "AnimationCurve",
  34: "AnimationState",
  49: "Array",
  55: "Base",
  60: "BitField",
  69: "bitset",
  76: "bool",
  81: "char",
  86: "ColorRGBA",
  96: "Component",
  106: "data",
  111: "deque",
  117: "double",
  124: "dynamic_array",
  138: "FastPropertyName",
  155: "first",
  161: "float",
  167: "Font",
  172: "GameObject",
  222: "int",
  226: "list",
  231: "long long",
  241: "map",
  263: "MonoBehaviour",
  299: "m_Curve",
  349: "m_Enabled",
  374: "m_GameObject",
  427: "m_Name",
  490: "m_Script",
  543: "pair",
  564: "PPtr<GameObject>",
  616: "PPtr<MonoScript>",
  793: "short",
  799: "size",
  804: "SInt16",
  811: "SInt32",
  814: "SInt64",
  818: "SInt64",
  825: "SInt8",
  844: "string",
  911: "UInt16",
  918: "UInt32",
  921: "UInt64",
  925: "UInt64",
  928: "UInt8",
  932: "UInt8",
  938: "unsigned int",
  951: "unsigned long long",
  970: "unsigned short",
  985: "vector",
  992: "Vector2f",
  1001: "Vector3f",
  1010: "Vector4f",
};

const utf8 = new TextDecoder("utf-8");

export function assertReadOnlySource(sourceDir: string, outPath: string): void {
  const srcAbs = path.resolve(sourceDir).toLowerCase();
  const outAbs = path.resolve(outPath).toLowerCase();
  const srcPrefix = srcAbs.endsWith(path.sep) ? srcAbs : `${srcAbs}${path.sep}`;
  if (outAbs === srcAbs || outAbs.startsWith(srcPrefix)) {
    throw new Error(
      `Refusing to write inside strictly read-only source directory: ${outPath}`,
    );
  }
}

export function assertInsideDirectory(allowedRoot: string, outPath: string): void {
  const rootAbs = path.resolve(allowedRoot).toLowerCase();
  const outAbs = path.resolve(outPath).toLowerCase();
  const rootPrefix = rootAbs.endsWith(path.sep) ? rootAbs : `${rootAbs}${path.sep}`;
  if (outAbs !== rootAbs && !outAbs.startsWith(rootPrefix)) {
    throw new Error(
      `Refusing to write outside gitignored output root (${allowedRoot}): ${outPath}`,
    );
  }
}

export function lz4BlockDecompress(
  src: Uint8Array,
  uncompressedSize: number,
): Uint8Array {
  const out = new Uint8Array(uncompressedSize);
  let ip = 0;
  let op = 0;
  const slen = src.length;

  while (ip < slen) {
    const token = src[ip++] ?? 0;
    let litLen = token >>> 4;
    if (litLen === 15) {
      let b = 255;
      while (b === 255 && ip < slen) {
        b = src[ip++] ?? 0;
        litLen += b;
      }
    }
    if (litLen > 0) {
      out.set(src.subarray(ip, ip + litLen), op);
      ip += litLen;
      op += litLen;
    }
    if (ip >= slen || op >= uncompressedSize) {
      break;
    }
    const lo = src[ip++] ?? 0;
    const hi = src[ip++] ?? 0;
    const offset = lo | (hi << 8);
    if (offset === 0) {
      throw new Error("Invalid LZ4 block: zero match offset");
    }
    let matchLen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      let b = 255;
      while (b === 255 && ip < slen) {
        b = src[ip++] ?? 0;
        matchLen += b;
      }
    }
    let mpos = op - offset;
    if (offset >= matchLen) {
      out.copyWithin(op, mpos, mpos + matchLen);
      op += matchLen;
    } else {
      for (let i = 0; i < matchLen; i++) {
        out[op++] = out[mpos++] ?? 0;
      }
    }
  }
  return out;
}

function readCString(buf: Uint8Array, start: number): { value: string; next: number } {
  let end = start;
  while (end < buf.length && buf[end] !== 0) {
    end++;
  }
  return { value: utf8.decode(buf.subarray(start, end)), next: end + 1 };
}

function align4(pos: number): number {
  return (pos + 3) & ~3;
}

function align16(pos: number): number {
  return (pos + 15) & ~15;
}

export interface UnityFsHeader {
  signature: string;
  formatVersion: number;
  playerVersion: string;
  engineVersion: string;
  bundleSize: number;
  compressedBlocksInfoSize: number;
  uncompressedBlocksInfoSize: number;
  flags: number;
  compressionType: number;
}

export function readUnityFsHeaderAndNodes(filePath: string): {
  header: UnityFsHeader;
  nodeNames: string[];
} {
  const fd = fs.openSync(filePath, "r");
  try {
    const stat = fs.fstatSync(fd);
    const headLen = Math.min(4096, stat.size);
    const head = new Uint8Array(headLen);
    fs.readSync(fd, head, 0, headLen, 0);
    const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);

    const s1 = readCString(head, 0);
    const formatVersion = dv.getUint32(s1.next, false);
    const s2 = readCString(head, s1.next + 4);
    const s3 = readCString(head, s2.next);
    let pos = s3.next;
    const bundleSize = Number(dv.getBigUint64(pos, false));
    const csize = dv.getUint32(pos + 8, false);
    const usize = dv.getUint32(pos + 12, false);
    const flags = dv.getUint32(pos + 16, false);
    pos += 20;
    if (formatVersion >= 7) {
      pos = align16(pos);
    }

    const biOffset = (flags & 0x80) !== 0 ? stat.size - csize : pos;
    const biRaw = new Uint8Array(csize);
    fs.readSync(fd, biRaw, 0, csize, biOffset);
    const comp = flags & 0x3f;
    const bi =
      comp === 0
        ? biRaw
        : comp === 2 || comp === 3
          ? lz4BlockDecompress(biRaw, usize)
          : (() => {
              throw new Error(`Unsupported UnityFS compression flag: ${comp}`);
            })();

    const bdv = new DataView(bi.buffer, bi.byteOffset, bi.byteLength);
    let bp = 16;
    const blockCount = bdv.getInt32(bp, false);
    bp += 4 + blockCount * 10;
    const nodeCount = bdv.getInt32(bp, false);
    bp += 4;
    const nodeNames: string[] = [];
    for (let i = 0; i < nodeCount; i++) {
      bp += 20;
      const nm = readCString(bi, bp);
      nodeNames.push(nm.value);
      bp = nm.next;
    }

    return {
      header: {
        signature: s1.value,
        formatVersion,
        playerVersion: s2.value,
        engineVersion: s3.value,
        bundleSize,
        compressedBlocksInfoSize: csize,
        uncompressedBlocksInfoSize: usize,
        flags,
        compressionType: comp,
      },
      nodeNames,
    };
  } finally {
    fs.closeSync(fd);
  }
}

export function readUnityFsBundle(filePath: string): Map<string, Uint8Array> {
  const buf = fs.readFileSync(filePath);
  const data = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);

  const s1 = readCString(data, 0);
  if (s1.value !== "UnityFS") {
    throw new Error(`Unexpected bundle signature '${s1.value}' in ${filePath}`);
  }
  const formatVersion = dv.getUint32(s1.next, false);
  const s2 = readCString(data, s1.next + 4);
  const s3 = readCString(data, s2.next);
  let pos = s3.next;
  const csize = dv.getUint32(pos + 8, false);
  const usize = dv.getUint32(pos + 12, false);
  const flags = dv.getUint32(pos + 16, false);
  pos += 20;
  if (formatVersion >= 7) {
    pos = align16(pos);
  }

  const infoAtEnd = (flags & 0x80) !== 0;
  const biRaw = infoAtEnd
    ? data.subarray(data.length - csize)
    : data.subarray(pos, pos + csize);
  let dataStart = infoAtEnd ? pos : pos + csize;
  if ((flags & 0x200) !== 0) {
    dataStart = align16(dataStart);
  }

  const comp = flags & 0x3f;
  const bi =
    comp === 0
      ? biRaw
      : comp === 2 || comp === 3
        ? lz4BlockDecompress(biRaw, usize)
        : (() => {
            throw new Error(`Unsupported UnityFS blocksInfo compression: ${comp}`);
          })();

  const bdv = new DataView(bi.buffer, bi.byteOffset, bi.byteLength);
  let bp = 16;
  const blockCount = bdv.getInt32(bp, false);
  bp += 4;
  const blocks: Array<{ u: number; c: number; f: number }> = [];
  let totalUncompressed = 0;
  for (let i = 0; i < blockCount; i++) {
    const u = bdv.getUint32(bp, false);
    const c = bdv.getUint32(bp + 4, false);
    const f = bdv.getUint16(bp + 8, false);
    bp += 10;
    blocks.push({ u, c, f });
    totalUncompressed += u;
  }

  const nodeCount = bdv.getInt32(bp, false);
  bp += 4;
  const nodes: Array<{ name: string; offset: number; size: number }> = [];
  for (let i = 0; i < nodeCount; i++) {
    const offset = Number(bdv.getBigUint64(bp, false));
    const size = Number(bdv.getBigUint64(bp + 8, false));
    bp += 20;
    const nm = readCString(bi, bp);
    nodes.push({ name: nm.value, offset, size });
    bp = nm.next;
  }

  const stream = new Uint8Array(totalUncompressed);
  let sp = dataStart;
  let wp = 0;
  for (const blk of blocks) {
    const bcomp = blk.f & 0x3f;
    const chunk = data.subarray(sp, sp + blk.c);
    sp += blk.c;
    if (bcomp === 0) {
      stream.set(chunk, wp);
    } else if (bcomp === 2 || bcomp === 3) {
      stream.set(lz4BlockDecompress(chunk, blk.u), wp);
    } else {
      throw new Error(`Unsupported UnityFS data block compression: ${bcomp}`);
    }
    wp += blk.u;
  }

  const out = new Map<string, Uint8Array>();
  for (const node of nodes) {
    out.set(node.name, stream.subarray(node.offset, node.offset + node.size));
  }
  return out;
}

export interface TypeTreeNode {
  level: number;
  type: string;
  name: string;
  size: number;
  meta: number;
  children: TypeTreeNode[];
}

export interface SerializedObject {
  classId: number;
  pathId: bigint;
  typeTree: TypeTreeNode | null;
  bytes: Uint8Array;
}

export interface SerializedFile {
  version: number;
  unityVersion: string;
  targetPlatform: number;
  littleEndian: boolean;
  objects: SerializedObject[];
  externals: string[];
}

function readTypeTree(
  blob: Uint8Array,
  startPos: number,
  version: number,
  le: boolean,
): { next: number; root: TypeTreeNode | null } {
  const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  let pos = startPos;
  const nodeCount = dv.getUint32(pos, le);
  const strBufSize = dv.getUint32(pos + 4, le);
  pos += 8;
  const nodeSize = version >= 19 ? 32 : 24;
  const nodesStart = pos;
  pos += nodeCount * nodeSize;
  const strBuf = blob.subarray(pos, pos + strBufSize);
  pos += strBufSize;
  if (version >= 21) {
    const depCount = dv.getUint32(pos, le);
    pos += 4 + depCount * 4;
  }

  const lookup = (offset: number): string => {
    if ((offset & 0x80000000) !== 0) {
      const idx = offset & 0x7fffffff;
      return COMMON_UNITY_STRINGS[idx] ?? `COMMON_${idx}`;
    }
    return readCString(strBuf, offset).value;
  };

  const stack: TypeTreeNode[] = [];
  let root: TypeTreeNode | null = null;
  for (let i = 0; i < nodeCount; i++) {
    const base = nodesStart + i * nodeSize;
    const level = blob[base + 2] ?? 0;
    const typeOff = dv.getUint32(base + 4, le);
    const nameOff = dv.getUint32(base + 8, le);
    const size = dv.getInt32(base + 12, le);
    const meta = dv.getInt32(base + 20, le);
    const node: TypeTreeNode = {
      level,
      type: lookup(typeOff),
      name: lookup(nameOff),
      size,
      meta,
      children: [],
    };
    while (stack.length > 0 && (stack[stack.length - 1]?.level ?? -1) >= level) {
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    if (parent) {
      parent.children.push(node);
    } else {
      root = node;
    }
    stack.push(node);
  }
  return { next: pos, root };
}

export function parseSerializedFile(blob: Uint8Array, readExternals = false): SerializedFile {
  const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const version = dv.getUint32(8, false);
  if (version < 22) {
    throw new Error(`Unsupported SerializedFile format version: ${version}`);
  }
  const littleEndian = blob[16] === 0;
  const dataOffset = Number(dv.getBigUint64(32, false));
  const uver = readCString(blob, 48);
  let pos = uver.next;
  const targetPlatform = dv.getUint32(pos, littleEndian);
  const hasTypeTree = blob[pos + 4] !== 0;
  const typeCount = dv.getUint32(pos + 5, littleEndian);
  pos += 9;

  const types: Array<{ classId: number; tree: TypeTreeNode | null }> = [];
  for (let i = 0; i < typeCount; i++) {
    const classId = dv.getInt32(pos, littleEndian);
    const scriptTypeIdx = dv.getInt16(pos + 5, littleEndian);
    pos += 7;
    if (classId === 114 || scriptTypeIdx >= 0) {
      pos += 16;
    }
    pos += 16;
    let tree: TypeTreeNode | null = null;
    if (hasTypeTree) {
      const parsed = readTypeTree(blob, pos, version, littleEndian);
      pos = parsed.next;
      tree = parsed.root;
    }
    types.push({ classId, tree });
  }

  const objCount = dv.getUint32(pos, littleEndian);
  pos += 4;
  const objects: SerializedObject[] = [];
  for (let i = 0; i < objCount; i++) {
    pos = align4(pos);
    const pathId = dv.getBigInt64(pos, littleEndian);
    const byteStart = Number(dv.getBigInt64(pos + 8, littleEndian));
    const byteSize = dv.getUint32(pos + 16, littleEndian);
    const typeIdx = dv.getUint32(pos + 20, littleEndian);
    pos += 24;
    const t = types[typeIdx];
    if (!t) continue;
    objects.push({
      classId: t.classId,
      pathId,
      typeTree: t.tree,
      bytes: blob.subarray(dataOffset + byteStart, dataOffset + byteStart + byteSize),
    });
  }

  const externals: string[] = [];
  if (readExternals) {
    const scriptCount = dv.getUint32(pos, littleEndian);
    pos += 4;
    for (let i = 0; i < scriptCount; i++) {
      pos += 4;
      pos = align4(pos);
      pos += 8;
    }
    const extCount = dv.getUint32(pos, littleEndian);
    pos += 4;
    for (let i = 0; i < extCount; i++) {
      const temp = readCString(blob, pos);
      pos = temp.next + 20;
      const extPath = readCString(blob, pos);
      externals.push(extPath.value);
      pos = extPath.next;
    }
  }

  return {
    version,
    unityVersion: uver.value,
    targetPlatform,
    littleEndian,
    objects,
    externals,
  };
}

export function decodeTypeTreeObject(
  root: TypeTreeNode,
  buf: Uint8Array,
  littleEndian = true,
): Record<string, unknown> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  const walk = (node: TypeTreeNode, startPos: number): { value: unknown; next: number } => {
    let pos = startPos;
    const t = node.type;
    const align = (node.meta & 0x4000) !== 0;
    let value: unknown;

    if (t === "bool") {
      value = (buf[pos++] ?? 0) !== 0;
    } else if (t === "SInt8" || t === "char") {
      value = dv.getInt8(pos);
      pos += 1;
    } else if (t === "UInt8") {
      value = buf[pos++] ?? 0;
    } else if (t === "SInt16" || t === "short") {
      value = dv.getInt16(pos, littleEndian);
      pos += 2;
    } else if (t === "UInt16" || t === "unsigned short") {
      value = dv.getUint16(pos, littleEndian);
      pos += 2;
    } else if (t === "SInt32" || t === "int") {
      value = dv.getInt32(pos, littleEndian);
      pos += 4;
    } else if (t === "UInt32" || t === "unsigned int") {
      value = dv.getUint32(pos, littleEndian);
      pos += 4;
    } else if (t === "SInt64" || t === "long long") {
      value = Number(dv.getBigInt64(pos, littleEndian));
      pos += 8;
    } else if (t === "UInt64" || t === "unsigned long long") {
      value = Number(dv.getBigUint64(pos, littleEndian));
      pos += 8;
    } else if (t === "float") {
      value = Math.round(dv.getFloat32(pos, littleEndian) * 100000) / 100000;
      pos += 4;
    } else if (t === "double") {
      value = Math.round(dv.getFloat64(pos, littleEndian) * 100000) / 100000;
      pos += 8;
    } else if (t === "string") {
      const len = dv.getUint32(pos, littleEndian);
      pos += 4;
      value = utf8.decode(buf.subarray(pos, pos + len));
      pos = align4(pos + len);
    } else if (node.children[0]?.type === "Array") {
      const arr = node.children[0];
      const count = dv.getInt32(pos, littleEndian);
      pos += 4;
      const elem = arr.children[1];
      if (!elem) {
        value = [];
      } else if (elem.type === "char" || elem.type === "SInt8") {
        value = utf8.decode(buf.subarray(pos, pos + count));
        pos += count;
      } else if (elem.type === "UInt8") {
        value = buf.subarray(pos, pos + count);
        pos += count;
      } else {
        const items: unknown[] = [];
        for (let i = 0; i < count; i++) {
          const r = walk(elem, pos);
          items.push(r.value);
          pos = r.next;
        }
        value = items;
      }
      if ((arr.meta & 0x4000) !== 0) {
        pos = align4(pos);
      }
    } else if (node.children.length > 0) {
      const rec: Record<string, unknown> = {};
      for (const ch of node.children) {
        const r = walk(ch, pos);
        rec[ch.name] = r.value;
        pos = r.next;
      }
      value = rec;
    } else if (node.size === 0) {
      value = null;
    } else if (node.size === 1) {
      value = buf[pos++] ?? 0;
    } else if (node.size === 2) {
      value = dv.getUint16(pos, littleEndian);
      pos += 2;
    } else if (node.size === 4) {
      value = dv.getInt32(pos, littleEndian);
      pos += 4;
    } else if (node.size === 8) {
      value = Number(dv.getBigInt64(pos, littleEndian));
      pos += 8;
    } else {
      throw new Error(`Unsupported TypeTree node: ${t} ${node.name} (${node.size} bytes)`);
    }

    if (align) {
      pos = align4(pos);
    }
    return { value, next: pos };
  };

  const result = walk(root, 0).value;
  return (result && typeof result === "object" ? result : {}) as Record<string, unknown>;
}

export function decodeTextAsset(
  bytes: Uint8Array,
  littleEndian = true,
): { name: string; text: string } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nameLen = dv.getUint32(0, littleEndian);
  const name = utf8.decode(bytes.subarray(4, 4 + nameLen));
  const p2 = align4(4 + nameLen);
  const textLen = dv.getUint32(p2, littleEndian);
  const text = utf8.decode(bytes.subarray(p2 + 4, p2 + 4 + textLen));
  return { name, text };
}

export interface AddressablesCatalog {
  internalIds: string[];
  entryCount: number;
  findPrimaryBundle(suffix: string): string | null;
  findDependencyBundles(suffix: string): string[];
}

interface RawCatalogJson {
  m_InternalIds: string[];
  m_InternalIdPrefixes?: string[];
  m_EntryDataString: string;
  m_BucketDataString: string;
}

export function loadAddressablesCatalog(catalogPath: string): AddressablesCatalog {
  const raw = JSON.parse(fs.readFileSync(catalogPath, "utf-8")) as RawCatalogJson;
  const prefixes = raw.m_InternalIdPrefixes ?? [];
  const internalIds = raw.m_InternalIds.map((id) => {
    const hashIdx = id.indexOf("#");
    if (hashIdx > 0) {
      const idxStr = id.slice(0, hashIdx);
      if (/^\d+$/.test(idxStr)) {
        const prefix = prefixes[Number(idxStr)];
        if (prefix !== undefined) {
          return `${prefix}${id.slice(hashIdx + 1)}`;
        }
      }
    }
    return id;
  });

  const eb = Buffer.from(raw.m_EntryDataString, "base64");
  const edv = new DataView(eb.buffer, eb.byteOffset, eb.byteLength);
  const entryCount = edv.getUint32(0, true);
  const entryInternalIdx = new Int32Array(entryCount);
  const entryDepKeyIdx = new Int32Array(entryCount);
  for (let i = 0; i < entryCount; i++) {
    const base = 4 + i * 28;
    entryInternalIdx[i] = edv.getInt32(base, true);
    entryDepKeyIdx[i] = edv.getInt32(base + 8, true);
  }

  const bb = Buffer.from(raw.m_BucketDataString, "base64");
  const bdv = new DataView(bb.buffer, bb.byteOffset, bb.byteLength);
  const bucketCount = bdv.getUint32(0, true);
  const buckets: number[][] = [];
  let bp = 4;
  for (let i = 0; i < bucketCount; i++) {
    const n = bdv.getInt32(bp + 4, true);
    bp += 8;
    const list: number[] = [];
    for (let j = 0; j < n; j++) {
      list.push(bdv.getInt32(bp, true));
      bp += 4;
    }
    buckets.push(list);
  }

  const normalizeBundleName = (iid: string): string => {
    const parts = iid.replace(/\\/g, "/").split("/");
    return parts[parts.length - 1] ?? iid;
  };

  const findDependencyBundles = (suffix: string): string[] => {
    const targetLower = suffix.toLowerCase();
    for (let i = 0; i < entryCount; i++) {
      const iid = internalIds[entryInternalIdx[i] ?? -1];
      if (!iid || !iid.toLowerCase().endsWith(targetLower)) continue;
      const dki = entryDepKeyIdx[i] ?? -1;
      const bucket = buckets[dki];
      if (!bucket) return [];
      const result: string[] = [];
      for (const depEntryIdx of bucket) {
        const depIid = internalIds[entryInternalIdx[depEntryIdx] ?? -1];
        if (depIid) result.push(normalizeBundleName(depIid));
      }
      return result;
    }
    return [];
  };

  return {
    internalIds,
    entryCount,
    findPrimaryBundle: (suffix: string) => findDependencyBundles(suffix)[0] ?? null,
    findDependencyBundles,
  };
}
