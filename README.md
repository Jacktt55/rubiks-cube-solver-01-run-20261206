# rubiks-cube-solver-01

A Rubik's Cube solver for the make.fun bounty
[rubiks-cube-solver-01-run-20261206](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206):
10 scrambled 3×3×3 cubes per set, one 60-second run, deterministic, Node 22,
standard library only.

[![bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Jacktt55/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

## Approach

An original implementation of Herbert Kociemba's two-phase algorithm,
written from the algorithm's published description:

- **Phase 1** searches for the subgroup `<U, D, R2, F2, L2, B2>` (all corners
  and edges oriented, slice edges in the slice) using the coordinates
  corner-twist (2187), edge-flip (2048) and slice combination (495), with
  BFS pruning tables `sliceFlip` / `sliceTwist`.
- **Phase 2** finishes inside the subgroup using the coordinates
  URF-to-DLF (20160), UR-to-DF (20160, subgroup range), slice permutation
  (24) and corner parity, with BFS pruning tables
  `sliceURFtoDLFParity` / `sliceURtoDFParity` and a merge table that builds
  UR-to-DF from UR-to-UL and UB-to-DF.
- The search first secures a valid solution, then keeps improving it until
  a fixed **node budget** (50,000,000 search nodes per cube) is spent.
  The budget is counted in nodes, never in wall-clock time, so two runs
  are byte-identical.

All move tables, pruning tables and the merge table are built at startup
from the cube geometry (about 2 seconds); nothing is read from disk except
the input cubes, nothing is written except the solutions.

## Run

```
node main.ts
```

Reads `/input/<id>/cube.txt` (Kociemba facelet string, faces U,R,F,D,L,B)
and writes `/output/<id>/solution.txt` (moves separated by spaces,
half-turn metric: `U`, `U2`, `U'` each count one move).
`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override the directories, as
the kit's local tooling does.

## Results (practice set, 10 cubes, run-20261206 kit)

| cube | points |
|------|--------|
| i001 | 712.0 |
| i002 | 592.0 |
| i003 | 650.0 |
| i004 | 592.0 |
| i005 | 767.3 |
| i006 | 592.0 |
| i007 | 664.4 |
| i008 | 755.6 |
| i009 | 698.6 |
| i010 | 650.0 |

Mean **667.4 points**, total score **667,388** (out of 1,000,000),
verified with the kit's own grader (`makefun grade-local`):
all 10 solutions valid and solving. Total wall time 29.0 s for the set
(table build included), two consecutive runs byte-identical (L1 regrade
reproduced byte for byte).

The house two-phase 1.0.0 baseline scores **585,405** on the same set;
this entry beats it by ~82,000 (+14.0%).

## License

MIT. See `LICENSE`.
