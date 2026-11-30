# Cube Solver — Rubik's Cube Solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/0xzur4/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/0xzur4/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver written from scratch for the [make.fun](https://make.fun/c/rubiks-cube-solver-01-run-20261129)
"Build the best Rubik's Cube solver" bounty. One program, `main.ts`, reads each
scrambled cube and writes a short move string that solves it.

## How it works

Herbert Kociemba's two-phase algorithm, implemented from scratch in plain
JavaScript (no dependencies, no network, no clock):

- The cubie model is derived from the facelet net geometry: face turns are
  3D rotations of the facelet positions, and the corner/edge tables follow
  from the net, so the model was verified against the kit's own cube model
  on hundreds of random move sequences.
- Phase 1 searches to the subgroup `<U, D, R2, F2, L2, B2>` with combined
  twist+slice and flip+slice pruning tables; phase 2 finishes inside the
  subgroup with corner+slice and edge+slice pruning tables. All tables are
  built at startup by breadth-first search.
- Each cube is solved six ways and the shortest solution wins: the cube as
  given and its inverse, each under three choices of the phase-1 axis
  (U/D, F/B, R/L) reached by conjugating with a 90-degree whole-cube
  rotation.
- Every search runs on a fixed node budget, never the wall clock, so two
  runs write byte-identical outputs.

## Results on the practice set

| | score (of 1,000,000) | solution lengths |
| --- | --- | --- |
| This entry | 711,317 | 16, 19, 18, 20, 17, 20, 20, 19, 20, 17 |
| House baseline (two-phase 1.0.0) | 564,967 | 21, 22, 22, 22, 22, 22, 22, 22, 22, 21 |

The entry answers all 10 instances in about 22 seconds on one CPU, inside
the 60-second wall budget, and is deterministic across runs.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

It reads `/input/<id>/cube.txt` (or `MAKEFUN_INPUT_DIR`) and writes
`/output/<id>/solution.txt` (or `MAKEFUN_OUTPUT_DIR`) for every instance.

## License

MIT. See [LICENSE](LICENSE).
