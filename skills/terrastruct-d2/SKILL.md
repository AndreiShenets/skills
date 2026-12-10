---
name: terrastruct-d2
description: Terrastruct D2 repository conventions, layout selection, and features omitted from d2 mcp.
disable-model-invocation: true
---

# Terrastruct D2

Use `d2 mcp` for syntax, shapes, themes, formatting, validation, and visual review. When `d2 mcp` is unavailable or doesn't cover a D2 usage detail (syntax, layouts, composition, imports, exports, CLI flags, or installation), consult the official D2 docs at https://d2lang.com/tour/intro/. This skill adds only repository rules, layout selection, and D2 features omitted from the MCP `guide`.

## Rules

- Match existing `*.d2` conventions (layout, classes, imports, legend) in the repository first.
- Pin `vars.d2-config.layout-engine` in committed `.d2` files; preserve the user's or repository's choice, otherwise pick from the table below.
- Add `vars.d2-legend` whenever colors, dash patterns, shapes, or arrowheads carry meaning.
- Use `c4-person` for actors in C4 and context diagrams.
- Use the `d2` CLI to write compiled files (prefer `svg` unless another format is requested), export `pdf`/`pptx`/`gif`/`mp4`/`webm`, or compile diagrams with imports when `d2 mcp` runs without `--root` (`d2 fmt`, then compile once — `d2 validate` alone misses layout-engine and `d2-config` errors).

## Layout Engine Selection

| Diagram | Engine | Notes |
|---|---|---|
| Architecture, C4, system context, deployment, topology | `tala` | Built for architecture; supports row-targeted `sql-table` edges, object-to-object `near`, and `top`/`left` locking (use sparingly to fix placements). |
| ERDs (`sql-table`), large layered/hierarchical flows, pipelines | `elk` | Clean orthogonal routing; supports row-targeted `sql-table` edges. |
| Tiny linear flows | `dagre` | Fast; fails on container-to-descendant connections. |

`sequence-diagram` and grid diagrams use their own internal layout regardless of engine.

## D2 Features Not in MCP `guide`

### Legends

```d2
vars: {
  d2-legend: {
    label: "Key"
    svc: "Service"
    db: "Store" {shape: cylinder}
    svc -> db: "sync"
    svc -> db: "async" {style.stroke-dash: 3}
  }
}
```

### Globs and Filters

- `*` matches the current level; `**` matches descendants in scope; `***` matches globally across nested boards.
- Filter with `&field: value`, inverse `!&`, `&connected`, `&leaf`, `&level`, `&src`/`&dst`, and wildcard values (e.g. `&link: *`):

```d2
*: {&shape: cylinder; style.fill: "#fef3c7"}
(* -> *)[*]: {&src.class: external; style.stroke-dash: 3}
```

### Imports

- `shared: @shared` (value), `...@styles` (spread), and partial imports target specific objects from another file.
- Relative paths resolve from the importing `.d2` file, not the shell working directory.

### Model Slicing (`suspend` / `unsuspend`)

- Hide a master model with `**: suspend` and reveal a slice with `a: unsuspend` (useful with imports and `scenarios`).

### TALA Seeds

- `vars.d2-config.data.tala-seeds` takes a D2 integer array (`data: {tala-seeds: [4; 5; 6]}`), never a quoted string. Try alternate seeds if a TALA layout looks poor.
