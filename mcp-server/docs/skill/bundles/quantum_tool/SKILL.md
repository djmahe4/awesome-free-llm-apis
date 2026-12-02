---
name: quantum_tool
description: Multi-perspective reasoning via quantum-circuit metaphor — qubit branches, gate rotations, and LLM synthesis for hypothesis exploration.
---

# quantum_tool — Quantum Reasoning Aid

## When to Use

- Explore a question from multiple stances simultaneously (pro/con, personas, hypotheses).
- Compare alternatives with structured branch state instead of one linear answer.
- Amplify or verify a promising hypothesis (`grover_amplification`, `entangled_verification`).
- Research/exploration aid — NOT a production decision system.

## Parameters

- `action` (required): `'setup'` | `'step'` | `'pause'` | `'continue'` | `'modify'` | `'reset'` | `'status'` | `'get_state'` | `'analyze'`.
- `sessionId` (required): Unique session ID; state is in-memory per session only.
- `presetCircuit` (optional): `'superposition_exploration'` | `'adversarial_debate'` | `'consensus_alignment'` | `'grover_amplification'` | `'entangled_verification'`.
- `numBranches` (optional): Reasoning qubits/branches (default 3).
- `personas` (optional): Custom persona titles per branch.
- `gates` (optional): `H`, `X`, `Y`, `Z`, `RY`, `RZ`, `CNOT`, `CZ`, `SWAP`, `MEASURE`, `BARRIER` with real single-qubit rotation math.
- `query` (required for `analyze`): Question to synthesize across branches.
- `temperature` (optional): Symbol-density compression budget 0..1.

## Telemetry

Returns `executionMetrics` (latencies), `tokenEfficiencyMatrix` (compression stats, token savings %, tokens per branch/sec), and `quantumStateMetrics` (circuit depth, active gate count, confidence divergence, entropy score).

## Reference

| Task / Capability | Reference Path |
|---|---|
| Full action reference & schemas | [references/quantum_tool.md](../../references/quantum_tool.md) |

## Limitations

- In-memory per session only; state does not survive server restart.
- Research/exploration tool — not a production decision system.
- No real quantum hardware; rotations are classical math on confidence/stance values.

## Output format

1. Structured JSON per action (`state`, `metrics`, `analysis`, or `success` + entity).
2. `get_state` returns branch amplitudes/confidences; `analyze` returns the synthesized answer.
