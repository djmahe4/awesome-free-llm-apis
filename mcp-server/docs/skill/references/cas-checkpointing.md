# CAS Checkpointing (`src/memory/ContentAddressableCheckpoint.ts`)

## Overview

OMP-style Content-Addressable Storage (CAS) for zero-waste workspace snapshotting and atomic multi-file rollback.

- Blobs are indexed by SHA-256 hash.
- Checkpoints store only manifests (`{ relPath -> sha256 }`), so unchanged files consume 0 duplicate bytes across checkpoints.

## File History Ring Buffer

- `recordFileVersions(resolvedWsRoot, versions)` records pre-apply file contents newest-first per `(workspaceRoot, relPath)`.
- Capped at `CAS_FILE_HISTORY_DEPTH` (default `3`); oldest entries are evicted.
- `undoFileVersionToDisk(resolvedWsRoot, relPath)` pops the newest version and restores it atomically (temp file + rename), or deletes the file if the pre-apply slot was `null`.

## Disk Persistence & Boot GC

- Default mode is memory-only (`persistenceDir = null`) until `initCasPersistence()` is called (`.free-llm-mcp/cas`).
- `pruneCasOnBoot()` garbage-collects orphan blobs not referenced by any checkpoint manifest.

## Environment Variables

- `CAS_FILE_HISTORY_DEPTH`: per-file undo ring depth (default `3`).
