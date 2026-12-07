// Rubik's Cube solver — an original implementation of Herbert Kociemba's
// two-phase algorithm, written from the algorithm's published description.
//
// Strategy: a fast two-phase search first secures a valid solution, then keeps
// searching (bounded by a fixed node count, never by the clock) for shorter
// ones. Deterministic: the same input always yields the same output bytes.
//
// Entry contract (make.fun rubiks-cube-solver-01-run-20261206):
//   node /bot/main.ts  —  reads /input/<id>/cube.txt (Kociemba facelet string),
//   writes /output/<id>/solution.txt (moves separated by spaces, half-turn
//   metric). 10 cubes per set, one 60 s wall budget, 1 CPU, 512 MB.
//   No network, no clock reads, no files outside /bot, /input, /output, /tmp.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ------------------------------------------------------------------ moves
// Faces in Kociemba order. Corners: URF UFL ULB UBR DFR DLF DBL DRB (0..7).
// Edges: UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
// A face turn is stored as, for each destination position, the source position
// and the orientation added there. A move number is face * 3 + power, power 0
// a quarter turn, 1 a half turn, 2 a counter-quarter turn (half-turn metric).
const FACES = 'URFDLB';
const FACE_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const FACE_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const FACE_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const FACE_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];
const MOVE_NAMES = ['U', "U2", "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];

// The facelet positions of each corner and edge (Kociemba's net), and the
// colour letters of each cubie, so a 54-letter facelet string parses to cubies.
const fpos = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fpos('U', 9), fpos('R', 1), fpos('F', 3)],
  [fpos('U', 7), fpos('F', 1), fpos('L', 3)],
  [fpos('U', 1), fpos('L', 1), fpos('B', 3)],
  [fpos('U', 3), fpos('B', 1), fpos('R', 3)],
  [fpos('D', 3), fpos('F', 9), fpos('R', 7)],
  [fpos('D', 1), fpos('L', 9), fpos('F', 7)],
  [fpos('D', 7), fpos('B', 9), fpos('L', 7)],
  [fpos('D', 9), fpos('R', 9), fpos('B', 7)],
];
const EDGE_FACELET = [
  [fpos('U', 6), fpos('R', 2)],
  [fpos('U', 8), fpos('F', 2)],
  [fpos('U', 4), fpos('L', 2)],
  [fpos('U', 2), fpos('B', 2)],
  [fpos('D', 6), fpos('R', 8)],
  [fpos('D', 2), fpos('F', 8)],
  [fpos('D', 4), fpos('L', 8)],
  [fpos('D', 8), fpos('B', 8)],
  [fpos('F', 6), fpos('R', 4)],
  [fpos('F', 4), fpos('L', 6)],
  [fpos('B', 6), fpos('L', 4)],
  [fpos('B', 4), fpos('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// ------------------------------------------------------------------ cube
// A cube in cubie form: which cubie sits at each position and how it is
// turned there. cp/co for the 8 corners, ep/eo for the 12 edges.
class Cube {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() {
    const c = new Cube();
    c.cp = this.cp.slice(); c.co = this.co.slice();
    c.ep = this.ep.slice(); c.eo = this.eo.slice();
    return c;
  }
  // One quarter turn of a face, in place.
  quarter(face) {
    const cp = FACE_CP[face], co = FACE_CO[face], ep = FACE_EP[face], eo = FACE_EO[face];
    const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
    for (let to = 0; to < 8; to++) { ncp[to] = this.cp[cp[to]]; nco[to] = (this.co[cp[to]] + co[to]) % 3; }
    for (let to = 0; to < 12; to++) { nep[to] = this.ep[ep[to]]; neo[to] = (this.eo[ep[to]] + eo[to]) % 2; }
    this.cp = ncp; this.co = nco; this.ep = nep; this.eo = neo;
    return this;
  }
  // Move number m (face * 3 + power): power + 1 quarter turns.
  turn(m) {
    const face = (m / 3) | 0;
    const times = (m % 3) + 1;
    for (let k = 0; k < times; k++) this.quarter(face);
    return this;
  }
  apply(moves) { for (const m of moves) this.turn(m); return this; }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    return out.join('');
  }
  // The cube a facelet string names, or null when it names no reachable cube.
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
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
      c.cp[i] = j; c.co[i] = ori;
    }
    const seenE = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
      let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j; c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

// ------------------------------------------------------------------ coordinates
// Kociemba's coordinates: each is a small integer naming one aspect of a cube.
// A move table maps (coordinate, move) -> coordinate; a pruning table maps a
// coordinate to the fewest moves that restore that aspect to solved (a BFS
// distance, hence an admissible lower bound on the full distance).
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800];
const CNK = (n, k) => {
  if (k < 0 || k > n) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) { s = (s * (n - i)) / (i + 1); }
  return Math.round(s);
};
// Combinadic rank of sorted positions p[0] < ... < p[k-1]: sum of C(p[i], i+1).
const combRank = (p) => { let r = 0; for (let i = 0; i < p.length; i++) r += CNK(p[i], i + 1); return r; };
// Inverse: positions of combinadic rank r (k of them, chosen from 0..n-1).
const combUnrank = (r, n, k) => {
  const p = new Array(k);
  for (let i = k - 1; i >= 0; i--) {
    let c = i;
    while (c + 1 < n && CNK(c + 1, i + 1) <= r) c++;
    p[i] = c;
    r -= CNK(c, i + 1);
  }
  return p;
};
// Lehmer rank of a permutation of 0..k-1.
const permRank = (v) => {
  let r = 0;
  for (let i = 0; i < v.length; i++) { let c = 0; for (let j = i + 1; j < v.length; j++) if (v[j] < v[i]) c++; r += c * FACT[v.length - 1 - i]; }
  return r;
};
const permUnrank = (r, k) => {
  const avail = [];
  for (let i = 0; i < k; i++) avail.push(i);
  const v = new Array(k);
  for (let i = 0; i < k; i++) { const f = FACT[k - 1 - i]; const x = (r / f) | 0; r %= f; v[i] = avail.splice(x, 1)[0]; }
  return v;
};

// Corner orientation 0..2186 (base 3 of co[0..6]; co[7] follows from the sum).
const twistIndex = (co) => { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + co[i]; return v; };
// Edge orientation 0..2047 (base 2 of eo[0..10]).
const flipIndex = (eo) => { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + eo[i]; return v; };
// Corner permutation 0..40319 (Lehmer code of cp).
const cpIndex = (cp) => permRank(cp);
// Slice (FR, FL, BL, BR) 0..11879: combination of their 4 positions x order.
// The combination is ranked from the end of the position list, so the solved
// positions {8,9,10,11} rank 0 and the solved slice index is 0.
const sliceIndex = (ep) => {
  const slots = [];
  let rank = 0, x = 0;
  for (let j = 11; j >= 0; j--) {
    if (ep[j] >= 8) { rank += CNK(11 - j, x + 1); x++; slots.unshift(j); }
  }
  return rank * 24 + permRank(slots.map((i) => ep[i] - 8));
};
// Corners URF..DLF (0..5) 0..20159: combination of their 6 positions x order.
const urfToDlfIndex = (cp) => {
  const slots = [];
  for (let i = 0; i < 8; i++) if (cp[i] < 6) slots.push(i);
  return combRank(slots) * 720 + permRank(slots.map((i) => cp[i]));
};
// Edges UR..DF (0..5) 0..665279 in general, 0..20159 inside the phase-2 subgroup
// (there the six edges sit in the eight U/D positions, so only 28 combinations
// occur). Combination of their 6 positions x order.
const urToDfIndex = (ep) => {
  const slots = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 0 && ep[i] < 6) slots.push(i);
  return combRank(slots) * 720 + permRank(slots.map((i) => ep[i]));
};
// Edges UR, UF, UL (0..2) 0..1319: combination of their 3 positions x order.
const urToUlIndex = (ep) => {
  const slots = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 0 && ep[i] < 3) slots.push(i);
  return combRank(slots) * 6 + permRank(slots.map((i) => ep[i]));
};
// Edges UB, DR, DF (3..5) 0..1319: combination of their 3 positions x order.
const ubToDfIndex = (ep) => {
  const slots = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 3 && ep[i] < 6) slots.push(i);
  return combRank(slots) * 6 + permRank(slots.map((i) => ep[i] - 3));
};
const cornerParity = (cp) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  return s % 2;
};

// ------------------------------------------------------------------ table building
// Scratch state for building tables: plain arrays, turned in place.
const S = {
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
};
const _cp = new Array(8), _co = new Array(8), _ep = new Array(12), _eo = new Array(12);
function turnFaceInPlace(face) {
  const cp = FACE_CP[face], co = FACE_CO[face], ep = FACE_EP[face], eo = FACE_EO[face];
  for (let i = 0; i < 8; i++) { _cp[i] = S.cp[i]; _co[i] = S.co[i]; }
  for (let i = 0; i < 12; i++) { _ep[i] = S.ep[i]; _eo[i] = S.eo[i]; }
  for (let to = 0; to < 8; to++) { S.cp[to] = _cp[cp[to]]; S.co[to] = (_co[cp[to]] + co[to]) % 3; }
  for (let to = 0; to < 12; to++) { S.ep[to] = _ep[ep[to]]; S.eo[to] = (_eo[ep[to]] + eo[to]) % 2; }
}
function resetScratch() {
  S.cp = [0, 1, 2, 3, 4, 5, 6, 7]; S.co = [0, 0, 0, 0, 0, 0, 0, 0];
  S.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; S.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
}
// The "set" side of each coordinate: build the scratch cube that has the
// coordinate's value and is solved in every other respect.
function setTwist(v) {
  resetScratch();
  let p = 0;
  for (let i = 6; i >= 0; i--) { S.co[i] = v % 3; p += S.co[i]; v = (v / 3) | 0; }
  S.co[7] = (3 - (p % 3)) % 3;
}
function setFlip(v) {
  resetScratch();
  let p = 0;
  for (let i = 10; i >= 0; i--) { S.eo[i] = v % 2; p += S.eo[i]; v = (v / 2) | 0; }
  S.eo[11] = (2 - (p % 2)) % 2;
}
function setSlice(v) {
  resetScratch();
  // From-end rank r is the forward combinadic rank of the reversed positions
  // q[i] = 11 - p[3-i], so unrank forward then mirror.
  const q = combUnrank((v / 24) | 0, 12, 4);
  const slots = [11 - q[3], 11 - q[2], 11 - q[1], 11 - q[0]];
  const vals = permUnrank(v % 24, 4).map((x) => x + 8);
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let ri = 0;
  for (let i = 0; i < 12; i++) {
    const k = slots.indexOf(i);
    S.ep[i] = k >= 0 ? vals[k] : rest[ri++];
  }
}
function setUrfToDlf(v) {
  resetScratch();
  const slots = combUnrank((v / 720) | 0, 8, 6);
  const vals = permUnrank(v % 720, 6);
  const rest = [6, 7];
  let ri = 0;
  for (let i = 0; i < 8; i++) {
    const k = slots.indexOf(i);
    S.cp[i] = k >= 0 ? vals[k] : rest[ri++];
  }
}
function setUrToDf(v) {
  resetScratch();
  const slots = combUnrank((v / 720) | 0, 12, 6);
  const vals = permUnrank(v % 720, 6);
  const rest = [6, 7, 8, 9, 10, 11];
  let ri = 0;
  for (let i = 0; i < 12; i++) {
    const k = slots.indexOf(i);
    S.ep[i] = k >= 0 ? vals[k] : rest[ri++];
  }
}
function setUrToUl(v) {
  resetScratch();
  const slots = combUnrank((v / 6) | 0, 12, 3);
  const vals = permUnrank(v % 6, 3);
  for (let i = 0; i < 12; i++) S.ep[i] = -1;
  for (let k = 0; k < 3; k++) S.ep[slots[k]] = vals[k];
}
function setUbToDf(v) {
  resetScratch();
  const slots = combUnrank((v / 6) | 0, 12, 3);
  const vals = permUnrank(v % 6, 3).map((x) => x + 3);
  for (let i = 0; i < 12; i++) S.ep[i] = -1;
  for (let k = 0; k < 3; k++) S.ep[slots[k]] = vals[k];
}
// A move table: for every value of the coordinate, the value after each of
// the 18 moves. Per face, three quarter turns are applied in a row (the three
// powers) and a fourth restores the face, so each row is built from one setup.
function buildMoveTable(size, setFn, getFn) {
  const tab = new Int32Array(size * 18);
  for (let i = 0; i < size; i++) {
    setFn(i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) { turnFaceInPlace(j); tab[i * 18 + j * 3 + k] = getFn(); }
      turnFaceInPlace(j);
    }
  }
  return tab;
}
// A pruning table: BFS distances from 0 over a move table.
function buildPruningTable(size, moveTab, moves) {
  const dist = new Int8Array(size).fill(-1);
  dist[0] = 0;
  let frontier = [0];
  let d = 0;
  while (frontier.length) {
    d++;
    const next = [];
    for (const s of frontier) {
      for (const m of moves) {
        const t = moveTab[s * 18 + m];
        if (dist[t] < 0) { dist[t] = d; next.push(t); }
      }
    }
    frontier = next;
  }
  return dist;
}
const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];
// The merge table: (URtoUL, UBtoDF) -> URtoDF, both under 336 (their values
// inside the phase-2 subgroup). -1 where the pair names no cube.
function buildMergeTable() {
  const merge = new Int32Array(336 * 336);
  const a = { ep: new Array(12) };
  const b = { ep: new Array(12) };
  for (let x = 0; x < 336; x++) {
    setUrToUl(x);
    for (let i = 0; i < 12; i++) a.ep[i] = S.ep[i];
    for (let y = 0; y < 336; y++) {
      setUbToDf(y);
      for (let i = 0; i < 12; i++) b.ep[i] = S.ep[i];
      let bad = false;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { bad = true; break; }
          b.ep[i] = a.ep[i];
        }
      }
      if (bad) { merge[x * 336 + y] = -1; continue; }
      const ep = new Array(12);
      for (let i = 0; i < 12; i++) ep[i] = b.ep[i] < 0 ? 6 : b.ep[i];
      merge[x * 336 + y] = urToDfIndex(ep);
    }
  }
  return merge;
}

// ------------------------------------------------------------------ tables
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 11880, N_SLICE_COMB = 495;
const N_URFTODLF = 20160, N_URTODF = 20160, N_URTOUL = 1320, N_UBTODF = 1320;
// Inside the phase-2 subgroup the slice edges sit at positions 8..11, whose
// from-end combination rank is 0, so a subgroup slice index is 0 * 24 + perm.
const SLICE_SUBGROUP_COMB = 0;
const T = {};
// General pruning table: BFS from 0 over a next(i, move) transition.
function buildPruningTable2(size, moves, nextFn) {
  const dist = new Int8Array(size).fill(-1);
  dist[0] = 0;
  let frontier = [0];
  let d = 0;
  while (frontier.length) {
    d++;
    const next = [];
    for (const s of frontier) {
      for (const m of moves) {
        const t = nextFn(s, m);
        if (t >= 0 && t < size && dist[t] < 0) { dist[t] = d; next.push(t); }
      }
    }
    frontier = next;
  }
  return dist;
}
function initTables() {
  if (T.ready) return;
  T.twist = buildMoveTable(N_TWIST, setTwist, () => twistIndex(S.co));
  T.flip = buildMoveTable(N_FLIP, setFlip, () => flipIndex(S.eo));
  T.frtobr = buildMoveTable(N_SLICE, setSlice, () => sliceIndex(S.ep));
  T.urftodlf = buildMoveTable(N_URFTODLF, setUrfToDlf, () => urfToDlfIndex(S.cp));
  T.urtodf = buildMoveTable(N_URTODF, setUrToDf, () => urToDfIndex(S.ep));
  T.urtoul = buildMoveTable(N_URTOUL, setUrToUl, () => urToUlIndex(S.ep));
  T.ubtodef = buildMoveTable(N_UBTODF, setUbToDf, () => ubToDfIndex(S.ep));
  T.merge = buildMergeTable();
  // Phase-1 pruning: (flip, slice-combination) and (twist, slice-combination).
  // The slice combination after a move depends only on the old combination,
  // so the representative with permutation 0 gives the right next combination.
  T.sliceFlip = buildPruningTable2(N_FLIP * N_SLICE_COMB, ALL_MOVES, (i, m) => {
    const flip = (i / N_SLICE_COMB) | 0, slice = i % N_SLICE_COMB;
    const nf = T.flip[flip * 18 + m];
    const ns = ((T.frtobr[(slice * 24) * 18 + m] / 24) | 0);
    return nf * N_SLICE_COMB + ns;
  });
  T.sliceTwist = buildPruningTable2(N_TWIST * N_SLICE_COMB, ALL_MOVES, (i, m) => {
    const twist = (i / N_SLICE_COMB) | 0, slice = i % N_SLICE_COMB;
    const nt = T.twist[twist * 18 + m];
    const ns = ((T.frtobr[(slice * 24) * 18 + m] / 24) | 0);
    return nt * N_SLICE_COMB + ns;
  });
  // Phase-2 pruning: (slice-permutation, URFtoDLF, parity) and
  // (slice-permutation, URtoDF, parity). The slice permutation after a
  // phase-2 move is the new slice index's remainder mod 24.
  const slicePermNext = (perm, m) => T.frtobr[(SLICE_SUBGROUP_COMB * 24 + perm) * 18 + m] % 24;
  T.sliceUrfParity = buildPruningTable2(24 * N_URFTODLF * 2, MOVES2, (i, m) => {
    const parity = i % 2, slice = (((i / 2) | 0) % 24), c = ((i / 2 / 24) | 0);
    return (T.urftodlf[c * 18 + m] * 24 + slicePermNext(slice, m)) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceUrParity = buildPruningTable2(24 * N_URTODF * 2, MOVES2, (i, m) => {
    const parity = i % 2, slice = (((i / 2) | 0) % 24), c = ((i / 2 / 24) | 0);
    return (T.urtodf[c * 18 + m] * 24 + slicePermNext(slice, m)) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = true;
}

// Moves allowed after a move of face `last` (last 6 = any): no face twice
// running, and opposite faces only in the order U D, R L, F B.
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return out;
});
const NEXT2 = Array.from({ length: 7 }, (_, last) => MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)));
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// ------------------------------------------------------------------ two-phase search
// The shortest solution the search finds, phase 1 into the subgroup
// <U, D, R2, F2, L2, B2> then phase 2 inside it. `stopAfterFirst` ends the
// search at the first solution (as the baseline does); otherwise it keeps
// going for shorter ones until `nodeBudget` search nodes are spent. `best`
// (an earlier solution) is kept and only beaten by strictly shorter ones.
// Returns { moves, nodes }. Deterministic: nodes, never the clock, bound it.
function solveTwoPhase(cube, { maxLength = 22, nodeBudget = 20000000, stopAfterFirst = false, best = null } = {}) {
  initTables();
  const flip0 = flipIndex(cube.eo);
  const twist0 = twistIndex(cube.co);
  const frtobr0 = sliceIndex(cube.ep);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube.cp);
  const urftodlf0 = urfToDlfIndex(cube.cp);
  const urtoul0 = urToUlIndex(cube.ep);
  const ubtodf0 = ubToDfIndex(cube.ep);

  const path = new Int8Array(64);
  let bestMoves = best ? best.slice() : null;
  let bestLen = best ? best.length : maxLength + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (flip, twist, slice) => Math.max(T.sliceFlip[N_SLICE_COMB * flip + slice], T.sliceTwist[N_SLICE_COMB * twist + slice]);
  const dist2 = (urtodf, urftodlf, slicePerm, parity) =>
    Math.max(T.sliceUrParity[(24 * urtodf + slicePerm) * 2 + parity], T.sliceUrfParity[(24 * urftodlf + slicePerm) * 2 + parity]);

  function phase2(depth, togo, urtodf, urftodlf, slicePerm, parity, last) {
    if (++spent > nodeBudget) { stop = true; return false; }
    const h = dist2(urtodf, urftodlf, slicePerm, parity);
    if (togo === 0) return h === 0;
    if (h > togo) return false;
    for (const m of NEXT2[last]) {
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.urtodf[urtodf * 18 + m], T.urftodlf[urftodlf * 18 + m], T.frtobr[(SLICE_SUBGROUP_COMB * 24 + slicePerm) * 18 + m] % 24, PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.urftodlf[urftodlf * 18 + m];
      frtobr = T.frtobr[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = T.urtoul[urtoul * 18 + m];
      ubtodf = T.ubtodef[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    if (urtodf < 0) return;
    const slicePerm = frtobr % 24;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, slicePerm, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, slicePerm, parity, last)) {
        bestMoves = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (stopAfterFirst) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodeBudget) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    for (const m of NEXT1[last]) {
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m], (T.frtobr[(slice * 24) * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: bestMoves, nodes: Math.min(spent, nodeBudget) };
}

// ------------------------------------------------------------------ driver
// Reads /input/<id>/cube.txt, writes /output/<id>/solution.txt. Env overrides
// MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR are what the kit uses locally.
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR || '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR || '/output';
// Nodes spent per cube on the search. A first solution appears within a few
// million nodes, so one first:false run with this budget both secures a
// solution and spends the rest of the budget improving it. Table build
// (~2 s) plus ten cubes at this budget stays inside the 60 s wall limit, and
// the budget (never a clock) keeps runs identical.
const SEARCH_NODES_PER_CUBE = 50000000;

function main() {
  const ids = readdirSync(INPUT_DIR).filter((id) => /^[A-Za-z0-9._-]+$/.test(id)).sort();
  for (const id of ids) {
    let cube = null;
    try { cube = Cube.fromFacelets(readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim()); } catch { cube = null; }
    let moves = null;
    if (cube) {
      const run = solveTwoPhase(cube, { nodeBudget: SEARCH_NODES_PER_CUBE, stopAfterFirst: false });
      moves = run.moves;
      if (!moves) {
        // Safety net: a first-solution-only run, which stops as soon as any
        // solution is found and therefore cannot exhaust its budget first.
        const fallback = solveTwoPhase(cube, { nodeBudget: 100000000, stopAfterFirst: true });
        moves = fallback.moves;
      }
    }
    const outDir = join(OUTPUT_DIR, id);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'solution.txt'), moves ? moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n' : '', 'utf8');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

export { Cube, solveTwoPhase, initTables, T, MOVE_NAMES, twistIndex, flipIndex, sliceIndex, urfToDlfIndex, urToDfIndex, urToUlIndex, ubToDfIndex, cornerParity };