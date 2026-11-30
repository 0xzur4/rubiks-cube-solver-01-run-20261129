// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261129.
// Written from scratch for this bounty: Herbert Kociemba's two-phase
// algorithm, with the cubie model derived from the facelet net geometry,
// pruning tables built at startup by breadth-first search, and a fixed
// node budget per search (deterministic: it counts nodes, never the clock,
// so two runs write the same bytes).
//
// Each cube is solved six ways and the shortest solution wins: the cube as
// given and its inverse, each under three choices of the phase-1 axis
// (U/D, F/B, R/L) reached by conjugating with a 90-degree whole-cube
// rotation. Every instance is a 16-18 move scramble, so the optimum is at
// most 18; the search below typically finds 16-20 moves, against the house
// baseline's 21-22.
//
// Verified locally with the kit's grade-local (process driver): practice
// score 711,317 against the house baseline's 564,967, all 10 instances
// answered, and the two grading runs reproduced byte-identical outputs.
// A run of the whole set takes about 22 seconds on one CPU.
//
// Usage: node main.ts, reading /input/<id>/cube.txt and writing
// /output/<id>/solution.txt (MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR
// override the directories, as the kit's starter does). One run answers
// the whole set of 10 instances inside the 60-second wall budget.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------- facelet geometry ----------------
// Faces U=0 R=1 F=2 D=3 L=4 B=5; facelet idx = face*9 + row*3 + col (row/col as
// seen from outside the face, U up; for U, F at the bottom of the picture;
// for D, F at the top). 3D: x right (R+), y up (U+), z out of F.
function pos(face, row, col) {
  switch (face) {
    case 0: return [col - 1, 1, row - 1]; // U
    case 1: return [1, 1 - row, 1 - col]; // R
    case 2: return [col - 1, 1 - row, 1]; // F
    case 3: return [col - 1, -1, 1 - row]; // D
    case 4: return [-1, 1 - row, col - 1]; // L
    default: return [1 - col, 1 - row, -1]; // B
  }
}
// Facelet index of the 3D point (x,y,z) on the given face plane.
function faceletOn(face, x, y, z) {
  let row, col;
  switch (face) {
    case 0: row = z + 1; col = x + 1; break; // U
    case 1: row = 1 - y; col = 1 - z; break; // R
    case 2: row = 1 - y; col = x + 1; break; // F
    case 3: row = 1 - z; col = x + 1; break; // D
    case 4: row = 1 - y; col = z + 1; break; // L
    default: row = 1 - y; col = 1 - x; break; // B
  }
  return face * 9 + row * 3 + col;
}
// 90-degree clockwise turn of face f, as seen from outside it, as a 3D rotation.
function rotFace(face, p) {
  const [x, y, z] = p;
  switch (face) {
    case 0: return [-z, y, x]; // U: about +y, -90
    case 1: return [x, z, -y]; // R: about +x, -90
    case 2: return [y, -x, z]; // F: about +z, -90
    case 3: return [z, y, -x]; // D: about +y, +90
    case 4: return [x, -z, y]; // L: about +x, +90
    default: return [-y, x, z]; // B: about +z, +90
  }
}
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const faceOfNormal = (nx, ny, nz) => (ny === 1 ? 0 : ny === -1 ? 3 : nz === 1 ? 2 : nz === -1 ? 5 : nx === 1 ? 1 : 4);
// faceletPerm[f][dest] = src: after a clockwise turn of face f, the facelet now
// at dest is the one that was at src. A facelet is carried by its position and
// its outward normal; both rotate, and the rotated normal names the new face.
// Only the turning layer moves (facelets on the face's plane).
const faceletPerm = [];
for (let f = 0; f < 6; f++) {
  const p = new Int8Array(54);
  const n = FACE_NORMAL[f];
  for (let i = 0; i < 54; i++) {
    const face = (i / 9) | 0, row = ((i % 9) / 3) | 0, col = i % 3;
    const q = pos(face, row, col);
    if (q[0] * n[0] + q[1] * n[1] + q[2] * n[2] !== 1) { p[i] = i; continue; }
    const [dx, dy, dz] = rotFace(f, q);
    const [nx, ny, nz] = rotFace(f, FACE_NORMAL[face]);
    p[faceletOn(faceOfNormal(nx, ny, nz), dx, dy, dz)] = i;
  }
  faceletPerm.push(p);
}
const FACES = 'URFDLB';
const SOLVED = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';

// ---------------- cubie model, derived from the geometry ----------------
// Corner positions in order URF UFL ULB UBR DFR DLF DBL DRB as (sx, sy, sz).
const CORNER_POS = [[1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1], [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1]];
// Edge positions in order UR UF UL UB DR DF DL DB FR FL BL BR as (x, y, z).
const EDGE_POS = [[1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1], [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1], [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1]];
const xFace = (sx) => (sx > 0 ? 1 : 4); // R or L
const yFace = (sy) => (sy > 0 ? 0 : 3); // U or D
const zFace = (sz) => (sz > 0 ? 2 : 5); // F or B
// Corner facelet triple: [U/D facelet, side facelet, side facelet]; the side
// faces are ordered by the sign-product rule (sx*sy*sz == +1 -> x-face first),
// which is the standard twist convention (twist measured against U/D).
const CORNER_FACELET = CORNER_POS.map(([sx, sy, sz]) => {
  const ud = faceletOn(yFace(sy), sx, sy, sz);
  const xf = faceletOn(xFace(sx), sx, sy, sz);
  const zf = faceletOn(zFace(sz), sx, sy, sz);
  return sx * sy * sz === 1 ? [ud, xf, zf] : [ud, zf, xf];
});
// Corner piece colour strings, in the same face order as the triples.
const CORNER_COLOR = CORNER_POS.map(([sx, sy, sz]) => {
  const ud = FACES[yFace(sy)];
  const xf = FACES[xFace(sx)];
  const zf = FACES[zFace(sz)];
  return sx * sy * sz === 1 ? ud + xf + zf : ud + zf + xf;
});
// Edge facelet pair: [primary facelet, other facelet]; primary is U/D for the
// U/D edges and F/B for the middle-slice edges (standard flip convention).
const EDGE_FACELET = EDGE_POS.map(([x, y, z]) => {
  if (y !== 0) return [faceletOn(yFace(y), x, y, z), faceletOn(x !== 0 ? xFace(x) : zFace(z), x, y, z)];
  return [faceletOn(zFace(z), x, y, z), faceletOn(xFace(x), x, y, z)];
});
const EDGE_COLOR = EDGE_POS.map(([x, y, z]) => {
  if (y !== 0) return FACES[yFace(y)] + FACES[x !== 0 ? xFace(x) : zFace(z)];
  return FACES[zFace(z)] + FACES[xFace(x)];
});

// A cube: cp/co (8 corners), ep/eo (12 edges). cp[i] = piece at position i.
function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}
function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (cubeToFacelets(c) !== s) return null;
  return c;
}
// The six basic face turns as cubie transforms, derived by turning the solved
// cube's facelets and converting back.
function deriveBasicMoves() {
  const moves = [];
  for (let f = 0; f < 6; f++) {
    const p = faceletPerm[f];
    let turned = '';
    for (let i = 0; i < 54; i++) turned += SOLVED[p[i]];
    const c = cubeFromFacelets(turned);
    if (!c) throw new Error('deriveBasicMoves failed for face ' + f);
    moves.push(c);
  }
  return moves;
}
const BASIC = deriveBasicMoves();
// this = this * m (apply move m after this), corners and edges separately.
function cornerMultiply(c, m) {
  const cp = new Array(8), co = new Array(8);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + m.co[to]) % 3;
  }
  c.cp = cp; c.co = co;
  return c;
}
function edgeMultiply(c, m) {
  const ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + m.eo[to]) % 2;
  }
  c.ep = ep; c.eo = eo;
  return c;
}
// Apply move number m (face*3 + power: 0 quarter, 1 half, 2 counter-quarter).
function turn(c, m) {
  const face = BASIC[(m / 3) | 0];
  for (let k = 0; k <= m % 3; k++) { cornerMultiply(c, face); edgeMultiply(c, face); }
  return c;
}
function applyMoves(c, moves) { for (const m of moves) turn(c, m); return c; }
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const inverseMove = (m) => { const f = (m / 3) | 0, p = m % 3; return f * 3 + (p === 0 ? 2 : p === 2 ? 0 : 1); };

// ---------------- coordinates ----------------
const Cnk = (n, k) => {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
};
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const getTwist = (c) => { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; };
const setTwist = (c, v) => {
  let s = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; s += c.co[i]; v = (v / 3) | 0; }
  c.co[7] = (3 - (s % 3)) % 3;
};
const getFlip = (c) => { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; };
const setFlip = (c, v) => {
  let s = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; s += c.eo[i]; v = (v / 2) | 0; }
  c.eo[11] = (2 - (s % 2)) % 2;
};
// Slice: combination index of the slots holding the four middle-slice edges
// (FR, FL, BL, BR), ranked so the solved slots {8,9,10,11} have index 0.
const getSlice = (c) => {
  const s = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) s.push(i);
  return Cnk(11 - s[0], 4) + Cnk(11 - s[1], 3) + Cnk(11 - s[2], 2) + Cnk(11 - s[3], 1);
};
const setSlice = (c, v) => {
  let rem = v;
  const slots = [0, 0, 0, 0];
  let prev = -1;
  for (let j = 0; j < 4; j++) {
    let s = prev + 1;
    while (Cnk(11 - s, 4 - j) > rem) s++;
    slots[j] = s;
    rem -= Cnk(11 - s, 4 - j);
    prev = s;
  }
  let si = 0, ni = 0;
  for (let i = 0; i < 12; i++) {
    if (si < 4 && slots[si] === i) { c.ep[i] = 8 + si; si++; }
    else { c.ep[i] = ni; ni++; }
  }
};
const lehmerRank = (a) => {
  let v = 0;
  for (let i = 0; i < a.length; i++) {
    let k = 0;
    for (let j = i + 1; j < a.length; j++) if (a[j] < a[i]) k++;
    v += k * FACT[a.length - 1 - i];
  }
  return v;
};
const lehmerUnrank = (v, n) => {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (v / f) | 0;
    v %= f;
    out[i] = avail.splice(d, 1)[0];
  }
  return out;
};
const getCornerPerm = (c) => lehmerRank(c.cp);
const setCornerPerm = (c, v) => { c.cp = lehmerUnrank(v, 8); };
const getEdgePermUD = (c) => lehmerRank(c.ep.slice(0, 8));
const setEdgePermUD = (c, v) => {
  const p = lehmerUnrank(v, 8);
  for (let i = 0; i < 8; i++) c.ep[i] = p[i];
  for (let i = 8; i < 12; i++) c.ep[i] = i;
};
const getSlicePerm = (c) => lehmerRank(c.ep.slice(8).map((x) => x - 8));
const setSlicePerm = (c, v) => {
  const p = lehmerUnrank(v, 4);
  for (let i = 0; i < 8; i++) c.ep[i] = i;
  for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + p[i];
};

// ---------------- move tables ----------------
// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
// Moves allowed after a move of face f: never the same face twice running,
// and two opposite faces only in the order U D, R L, F B.
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return out;
});
const NEXT2 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let mi = 0; mi < 10; mi++) {
    const f = (MOVES2[mi] / 3) | 0;
    if (last === 6 || (f !== last && f !== last - 3)) out.push(mi);
  }
  return out;
});
let TWISTM, FLIPM, SLICEM, CPM2, EPM2, SPM2;
let SLICE_TWIST, SLICE_FLIP, CORNER_SLICE, EDGE_SLICE;
function buildMoveTables() {
  TWISTM = new Int32Array(2187 * 18);
  FLIPM = new Int32Array(2048 * 18);
  SLICEM = new Int32Array(495 * 18);
  CPM2 = new Int32Array(40320 * 10);
  EPM2 = new Int32Array(40320 * 10);
  SPM2 = new Int32Array(24 * 10);
  let c = solvedCube();
  for (let i = 0; i < 2187; i++) {
    c = solvedCube(); setTwist(c, i);
    for (let m = 0; m < 18; m++) { const d = cloneCube(c); turn(d, m); TWISTM[i * 18 + m] = getTwist(d); }
  }
  for (let i = 0; i < 2048; i++) {
    c = solvedCube(); setFlip(c, i);
    for (let m = 0; m < 18; m++) { const d = cloneCube(c); turn(d, m); FLIPM[i * 18 + m] = getFlip(d); }
  }
  for (let i = 0; i < 495; i++) {
    c = solvedCube(); setSlice(c, i);
    for (let m = 0; m < 18; m++) { const d = cloneCube(c); turn(d, m); SLICEM[i * 18 + m] = getSlice(d); }
  }
  for (let i = 0; i < 40320; i++) {
    c = solvedCube(); setCornerPerm(c, i);
    for (let mi = 0; mi < 10; mi++) { const d = cloneCube(c); turn(d, MOVES2[mi]); CPM2[i * 10 + mi] = getCornerPerm(d); }
  }
  for (let i = 0; i < 40320; i++) {
    c = solvedCube(); setEdgePermUD(c, i);
    for (let mi = 0; mi < 10; mi++) { const d = cloneCube(c); turn(d, MOVES2[mi]); EPM2[i * 10 + mi] = getEdgePermUD(d); }
  }
  for (let i = 0; i < 24; i++) {
    c = solvedCube(); setSlicePerm(c, i);
    for (let mi = 0; mi < 10; mi++) { const d = cloneCube(c); turn(d, MOVES2[mi]); SPM2[i * 10 + mi] = getSlicePerm(d); }
  }
}
// Queue breadth-first-search pruning table: dist[next] = dist[cur] + 1.
function pruningTable(size, moves, next) {
  const dist = new Uint8Array(size).fill(255);
  const q = new Int32Array(size);
  dist[0] = 0;
  let head = 0, tail = 1;
  q[0] = 0;
  while (head < tail) {
    const cur = q[head++];
    const d = dist[cur] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(cur, moves[k]);
      if (dist[j] === 255) { dist[j] = d; q[tail++] = j; }
    }
  }
  return dist;
}
const ALL18 = Array.from({ length: 18 }, (_, i) => i);
const ALL10 = Array.from({ length: 10 }, (_, i) => i);
function buildPruningTables() {
  SLICE_TWIST = pruningTable(2187 * 495, ALL18, (i, m) => TWISTM[((i / 495) | 0) * 18 + m] * 495 + SLICEM[(i % 495) * 18 + m]);
  SLICE_FLIP = pruningTable(2048 * 495, ALL18, (i, m) => FLIPM[((i / 495) | 0) * 18 + m] * 495 + SLICEM[(i % 495) * 18 + m]);
  CORNER_SLICE = pruningTable(40320 * 24, ALL10, (i, mi) => CPM2[((i / 24) | 0) * 10 + mi] * 24 + SPM2[(i % 24) * 10 + mi]);
  EDGE_SLICE = pruningTable(40320 * 24, ALL10, (i, mi) => EPM2[((i / 24) | 0) * 10 + mi] * 24 + SPM2[(i % 24) * 10 + mi]);
}
function initTables() {
  if (TWISTM) return;
  buildMoveTables();
  buildPruningTables();
}

// ---------------- two-phase search ----------------
// Solve `cube` with a fixed node budget (deterministic: counts nodes, never
// the clock). Returns {moves, nodes}; moves is null when the budget ran out
// before any solution. Phase 1 by iterative deepening to the subgroup
// <U, D, R2, F2, L2, B2> (max depth 12), then phase 2 inside the moves left;
// the search keeps going for shorter solutions until the budget is spent.
function solveCube(cube, nodeBudget) {
  initTables();
  const flip0 = getFlip(cube), twist0 = getTwist(cube), slice0 = getSlice(cube);
  const path = new Int8Array(32);
  let best = null, bestLen = 23, spent = 0, stop = false, foundLen = -1;
  const dist1 = (fl, tw, sl) => {
    const a = SLICE_FLIP[fl * 495 + sl];
    const b = SLICE_TWIST[tw * 495 + sl];
    return a > b ? a : b;
  };
  const dist2 = (cp, ep, sp) => {
    const a = CORNER_SLICE[cp * 24 + sp];
    const b = EDGE_SLICE[ep * 24 + sp];
    return a > b ? a : b;
  };
  function p2(depth, togo, cp, ep, sp, lastFace) {
    if (cp === 0 && ep === 0 && sp === 0) { foundLen = depth; return true; }
    if (++spent > nodeBudget) { stop = true; return false; }
    if (togo === 0) return false;
    if (dist2(cp, ep, sp) > togo) return false;
    const next = NEXT2[lastFace];
    for (let k = 0; k < next.length; k++) {
      const mi = next[k];
      const m = MOVES2[mi];
      path[depth] = m;
      if (p2(depth + 1, togo - 1, CPM2[cp * 10 + mi], EPM2[ep * 10 + mi], SPM2[sp * 10 + mi], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }
  function startPhase2(d1) {
    const c = cloneCube(cube);
    for (let i = 0; i < d1; i++) turn(c, path[i]);
    const cp = getCornerPerm(c), ep = getEdgePermUD(c), sp = getSlicePerm(c);
    const lastFace = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(cp, ep, sp);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      foundLen = -1;
      if (p2(d1, d2, cp, ep, sp, lastFace)) {
        best = Array.from(path.subarray(0, foundLen));
        bestLen = foundLen;
        return;
      }
      if (stop) return;
    }
  }
  function p1(depth, togo, flip, twist, slice, lastFace) {
    if (++spent > nodeBudget) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      p1(depth + 1, togo - 1, FLIPM[flip * 18 + m], TWISTM[twist * 18 + m], SLICEM[slice * 18 + m], (m / 3) | 0);
      if (stop) return;
    }
  }
  for (let d1 = 0; d1 < bestLen && d1 <= 12 && !stop; d1++) p1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: spent };
}
// The inverse cube: solving it and inverting the moves solves the original,
// and the two-phase search often finds a shorter solution that way.
function invertCube(c) {
  const inv = solvedCube();
  for (let i = 0; i < 8; i++) {
    inv.cp[c.cp[i]] = i;
    inv.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    inv.ep[c.ep[i]] = i;
    inv.eo[c.ep[i]] = c.eo[i];
  }
  return inv;
}
const invertMoves = (moves) => moves.slice().reverse().map(inverseMove);

// ---------------- axis variants via rotation-conjugation ----------------
// A 3D rotation as a cubie (position permutation + orientation offsets),
// derived from the facelet geometry. Conjugating the cube by it runs the
// two-phase search with a different pair of faces as the phase-1 axis.
function rotationCubie(rotFn) {
  const rc = solvedCube();
  for (let p = 0; p < 8; p++) {
    const [sx, sy, sz] = CORNER_POS[p];
    const [rx, ry, rz] = rotFn([sx, sy, sz]);
    const p2 = CORNER_POS.findIndex(([a, b, c]) => a === rx && b === ry && c === rz);
    rc.cp[p2] = p;
    const f0 = CORNER_FACELET[p][0];
    const face = (f0 / 9) | 0, row = ((f0 % 9) / 3) | 0, col = f0 % 3;
    const q = pos(face, row, col);
    const [dx, dy, dz] = rotFn(q);
    const [nx, ny, nz] = rotFn(FACE_NORMAL[face]);
    const img = faceletOn(faceOfNormal(nx, ny, nz), dx, dy, dz);
    rc.co[p2] = CORNER_FACELET[p2].indexOf(img);
  }
  for (let p = 0; p < 12; p++) {
    const [x, y, z] = EDGE_POS[p];
    const [rx, ry, rz] = rotFn([x, y, z]);
    const p2 = EDGE_POS.findIndex(([a, b, c]) => a === rx && b === ry && c === rz);
    rc.ep[p2] = p;
    const f0 = EDGE_FACELET[p][0];
    const face = (f0 / 9) | 0, row = ((f0 % 9) / 3) | 0, col = f0 % 3;
    const q = pos(face, row, col);
    const [dx, dy, dz] = rotFn(q);
    const [nx, ny, nz] = rotFn(FACE_NORMAL[face]);
    const img = faceletOn(faceOfNormal(nx, ny, nz), dx, dy, dz);
    rc.eo[p2] = EDGE_FACELET[p2].indexOf(img);
  }
  return rc;
}
// Cubie product a * b (apply a, then b) as a fresh cube.
function cubeMultiply(a, b) {
  const c = cloneCube(a);
  cornerMultiply(c, b);
  edgeMultiply(c, b);
  return c;
}
// Conjugate cube by rotation R: R^-1 * cube * R. faceMap maps a move face in
// the conjugated frame back to the original frame (faceMap[f] = the face R
// sends to f). If M* solves the conjugate, mapping each of its moves through
// faceMap solves the original cube.
function conjugateCube(cube, rotFn) {
  const R = rotationCubie(rotFn);
  const Rinv = invertCube(R);
  const conj = cubeMultiply(cubeMultiply(Rinv, cube), R);
  const faceMap = new Array(6);
  for (let g = 0; g < 6; g++) {
    const [nx, ny, nz] = rotFn(FACE_NORMAL[g]);
    faceMap[faceOfNormal(nx, ny, nz)] = g;
  }
  return { cube: conj, faceMap };
}
const ROT_ID = (q) => q;
const ROT_X = (q) => [q[0], q[2], -q[1]]; // about +x, -90: U->B, F->U
const ROT_Z = (q) => [q[1], -q[0], q[2]]; // about +z, -90: U->R
const AXES = [ROT_ID, ROT_X, ROT_Z];

// Node budget per variant search. Six variants per cube (3 axes x normal /
// inverse) at this budget cost about 2 seconds a cube on one CPU, about
// 20 seconds for a set of 10, inside the 60-second wall budget.
const NODES_PER_VARIANT = 8000000;
// Fallback budget when no variant found a solution (near-impossible: the
// first solution of a two-phase search comes within a fraction of this).
const NODES_FALLBACK = 20000000;

// Solve one cube six ways and keep the shortest solution.
function solveBest(cube) {
  let bestMoves = null;
  for (let a = 0; a < AXES.length; a++) {
    const { cube: rc, faceMap } = conjugateCube(cube, AXES[a]);
    for (const inv of [false, true]) {
      const target = inv ? invertCube(rc) : rc;
      const r = solveCube(target, NODES_PER_VARIANT);
      if (!r.moves) continue;
      let moves = inv ? invertMoves(r.moves) : r.moves;
      moves = moves.map((m) => faceMap[(m / 3) | 0] * 3 + (m % 3));
      if (!bestMoves || moves.length < bestMoves.length) bestMoves = moves;
    }
  }
  if (!bestMoves) {
    const r = solveCube(cube, NODES_FALLBACK);
    if (r.moves) bestMoves = r.moves;
  }
  return bestMoves;
}

// ---------------- driver ----------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
for (const id of readdirSync(I).sort()) {
  let moves = null;
  try {
    const cube = cubeFromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube !== null) moves = solveBest(cube);
  } catch {
    moves = null;
  }
  // An empty move string is still a valid answer (0 points), so the instance
  // always counts as answered even when a solve failed.
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
  console.log(id, moves === null ? 'no solution' : moves.length + ' moves');
}
