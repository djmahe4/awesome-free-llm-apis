---
name: reverse_tool
description: Reverse engineering analysis engine and static artifact forensics inspector with authorization framing, GitHub recon, AST extraction, and a cryptographic evidence ledger.
---

# reverse_tool — Reverse Engineering & Forensics

## When to Use

- Analyzing JavaScript/TypeScript for AST-level security risks and call flows.
- Inspecting binaries (ELF, PE, WASM, ASAR, GGUF) for format, entropy, and embedded strings.
- Reconning a GitHub repo's releases, AST symbols, and wiki (`scan_github`).
- Tracing layer execution, quantizing layers, or other ML weight-space operations.
- Any deep analysis action that requires explicit authorization framing.

## Authorization Framing

Enforces `'ctf'` | `'lab'` | `'consent'` on all deep analysis actions (`analyze_javascript`, `analyze_artifact`, `get_evidence`, `scan_github`). Never run deep analysis without an authorized target.

## Key Capabilities

- **GitHub Recon & Asset Forensics**: Discovers release binaries/ASARs/models, indexes tree descriptors, extracts AST symbols/call flows on demand, and generates architectural wiki documentation (`scan_github`).
- **Resilient AST Extraction**: Sliding-window AST scanner for JavaScript/TypeScript routes, sinks, and API secrets.
- **Artifact Forensics**: Format detection (ELF, PE, WASM, ASAR, GGUF), Shannon entropy calculation, dual 1-byte/wide-character extraction, and Trojan Source detection.
- **Cryptographic Evidence Ledger**: SHA-256 evidence bundles with deterministic IDs and discrepancy tracking.

## Optional Dependencies (ML / Studio / Audio Forensics)

- Python 3.9+ with `numpy` for ML actions (`inspect_model`, `quantize_layer`, `reverse_vlm_generate`, `inspect_ocr_tokens`, etc.).
- `torch` and `torchvision` for NN engine execution (`run_yolo_nn`, layer extraction, model weights ablation).
- `PIL` (`Pillow`) and `cv2` (`opencv-python`) for object isolation, GrabCut, and 2.5D/3D parallax rendering (`run_depth_parallax`, `animate_still`, `run_scene_augmentation`).
- `demucs` or `torchaudio` for stem separation (`separate_audio_stems`).
- `fitz` (`PyMuPDF`) or `pytesseract` (with Tesseract binary) for vector glyphs and OCR bounding (`inspect_ocr_tokens`).

Install extras in the virtualenv:

```bash
pip install numpy pillow opencv-python torch torchvision torchaudio pymupdf
```

## Reference

| Task / Capability | Reference Path |
|---|---|
| Full action list & evidence schema | `references/reverse_tool.md` (via `skill 'free-llms'`) |
| Model-layer forensics source map | `docs/architecture/model-router.md` |

## Limitations

- Deep analysis actions require `authorization` of `ctf`, `lab`, or `consent`; missing/invalid framing is rejected.
- ML/studio/audio actions need the optional Python dependencies listed above; `action: status` reports what's available.
- Analysis is static — no dynamic execution of target artifacts.

## Output format

1. Action-specific JSON (AST findings, artifact metadata, evidence bundle IDs, capability status).
2. Evidence entries carry SHA-256 IDs with discrepancy tracking for reproducibility.

## Additional Actions
- `abort` — cancels an active reverse-engineering job.
- `list_capabilities` — lists available reverse-engineering capabilities.
- `infer_layer_roles` — infers semantic roles of model layers.
- `trace_layer_execution` — traces execution through model layers.
- `reconstruct_training_samples` — reconstructs candidate training samples.
- `extract_model_layer` — extracts an individual model layer.
- `analyze_model_layer` — analyzes weights/structure of a model layer.
- `assemble_moe` — assembles Mixture-of-Experts routing artifacts.
- `run_reasoning_model` — executes a reasoning-model analysis pass.
- `program_weight_space` — applies programmatic weight-space transformations.
- `animate_concept` — generates an animated concept visualization artifact.
