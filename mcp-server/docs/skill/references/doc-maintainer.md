# Documentation Maintainer: Context-Aware Best Practices

The vector indexer's **Semantic Profile Generator** extracts three pillars from each file:
1. **Module Purpose**: top-level block comment or docstring.
2. **Exports**: public class, interface, struct, or function signatures.
3. **Dependencies**: internal and external imports.

## Docstring Formats

| Language | Comment style | Example |
|---|---|---|
| TS / JS / Java / C++ / Solidity | `/** ... */` | `/** Coordinates memory storage. */` |
| Python | `""" ... """` | `"""Provides CLI dashboard."""` |
| Rust / Dart / Go | `/// ...` or `// ...` | `// Package router defines routing matrix.` |

## Structure & Re-indexing

- Keep exports explicit (`export class X`, `pub struct Y`) and files under 1,000 lines (profiler caps raw code snippets at 2,000 chars).
- After structural or docstring edits, run `index_workspace` to incrementally update the semantic vector index.
