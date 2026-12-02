---
name: movie_tool
description: Vibe Movie Engine — multi-lane media timeline, asset generation (keyframes, motion video, Kokoro TTS, MusicGen), DSP effects, ffmpeg compilation.
---

# movie_tool — Media Timeline Engine

## When to Use

- Build multi-track media timelines (video, VFX, BGM, vocals, dialogue, script).
- Generate keyframe images, motion video, speech, or music for a scene.
- Apply DSP effects and compile tracks into a final media artifact.
- Project-scoped: pass `sessionId`/`projectId` so state persists in the project manifest.

## Key Capabilities

- **Timeline Manifest Architecture**: JSON schema-driven clip manifest with timestamp windows, track separation, and reversible effect stacks (`_path_history`, `_original_path`).
- **Multi-Lane Media Routers**: Audio/TTS (Kokoro ONNX, Pollinations), Video (Wan-2.2, CogVideoX, LTX-Video), Music (MusicGen, Lyria), Lyrics/Story, SEO metadata.
- **Roleplaying Model Isolation**: Dedicated AionLabs models (`aion-3.5`, `aion-rp-llama-3.1-8b`) isolated from general reasoning/coding tasks.
- **Actions**: `init_project` | `get_timeline` | `propose_slots` | `add_artifact` | `approve_artifact` | `reroll_artifact` | `generate_assets` | `generate_story` | `update_artifact_bounds` | `apply_effect` | `undo_effect` | `compile_timeline`.
- **Tracks**: `video` | `vfx` | `bgm` | `bgm_drums` | `bgm_bass` | `bgm_melody` | `vocal` | `song` | `script` | `dialogue`.

## Parameters (common)

- `action` (required), `projectId` / `sessionId` (project scope).
- `artifactId`: For `approve_artifact`, `reroll_artifact`, `update_artifact_bounds`, `apply_effect`, `undo_effect`.
- `prompt`, `premise`: Generation prompts; `duration_ms`, `start_ms`, `end_ms`: bounds.
- `engine`: `wan2.2` | `wan2.1` | `wan2.1-i2v-14b` | `ltx` | `hunyuan-video` | `cogvideox-5b` (video track).
- `effect`: DSP descriptor (pitch, pan, tempo, reverb, eq, speed_ramp, lut, glitch).
- API keys: `apiKey` (Pollinations), `hfToken` (Hugging Face) — prefer env vars.

## Reference

| Task / Capability | Reference Path |
|---|---|
| Full action reference & schemas | [references/movie_tool.md](../../references/movie_tool.md) |

## Limitations

- Generation depends on external APIs (Pollinations, HF) and available keys.
- Effects are reversible via stacks; `undo_effect` restores `_original_path` history.
- Project state is per `projectId`; wrong ID reads a different timeline.

## Output format

1. Structured JSON per action (`timeline`, `artifact`, `slots`, `assets`, or `success` + entity).
2. `compile_timeline` returns the compiled artifact path / ffmpeg result.
