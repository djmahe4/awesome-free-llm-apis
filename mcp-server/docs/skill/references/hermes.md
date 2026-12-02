# Hermes Skill Loader (`src/hermes/`)

## Overview

Workspace-local skill manifest system for discovering and loading Hermes skills by ID or name.

## Components

- **`src/hermes/manifest.ts`**: defines `HERMES_ROOT` and `loadManifest()` to read the skill manifest.
- **`src/hermes/loader.ts`**:
  - `listHermesSkills()`: returns all `HermesSkillEntry` items from the manifest.
  - `findHermesSkill(nameOrId)`: case-insensitive, trimmed lookup by `id` or `name`.
- **`src/hermes/types.ts`**: defines `HermesSkillEntry` and `HermesSkillContent`.
