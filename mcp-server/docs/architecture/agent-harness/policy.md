# Agent Harness Policy (`src/harness/policy.ts`)

- **Lane cycle caps**: `laneCycleMax`, `canStartLaneCycle`, `stripCycleSuffix` prevent unbounded retry loops.
- **Workspace guard**: `assertWorkspaceRootAllowed` restricts harness runs to approved workspace roots.
- **Integrity**: `evaluate`, `hashArgs`, and declaration integrity verification (`verifyDeclarationIntegrity` in `registry.ts`).
