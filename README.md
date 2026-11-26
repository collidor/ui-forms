# @collidor/ui-forms

Renders [`@collidor/struct`](https://github.com/collidor/struct) forms with [`@collidor/ui`](https://github.com/collidor/ui) components.

```ts
import '@collidor/ui-forms' // registers <ui-struct-form> (and the @collidor/ui components it uses)
import { s } from '@collidor/struct'
import { f } from '@collidor/struct/form'

const schema = f.struct({
  warehouses: f.field(s.array(f.struct({ name: s.string(), bins: s.array(s.struct({ hazard: s.boolean() })) })), { widget: f.table() }),
  shipments: f.field(
    s.array(
      f.struct({
        priority: s.string(),
        // shown only while ANY bin of ANY warehouse is hazardous
        certificate: f.when('some($root.warehouses, "bins[].hazard", true)', { hazmatCert: s.string() }),
      }),
    ),
    { widget: f.table() },
  ),
})

const form = document.querySelector('ui-struct-form')
form.schema = schema
form.addEventListener('ui-form-submit', (e) => console.log(e.detail.values))
```

## Why a separate package

`@collidor/ui` is a generic component library and knows nothing about schemas. `@collidor/struct` is headless and knows
nothing about components. This package is the only place that knows about both, and it reuses struct's own path resolver
(`PathScope`) rather than carrying a copy.

## Rows, nesting and scopes

Every field is addressed by a path (`orders[2].lines[0].sku`). Inside a row, a bare name means that row's field, and
`$root`, `$parent`, `$item` and `$index` reach outward. Conditions and data-source references (`dependsOn`,
`$values.x`, `$root.x`) resolve from the object that holds the field, at any depth.

Editing a list row opens a dialog with a nested `<ui-struct-form>` over a **row draft** (`controller.scoped(listPath, index?)`).
The draft is validated against the whole form with itself substituted in, so a `when` inside a row (including one that reads
another list) shows and hides fields live, and nothing reaches the form until the row is committed. Drafts nest to any depth.

## Architecture

`<ui-struct-form>` is a renderer over a struct controller; it holds no form state of its own.

| Concern | Lives in |
| --- | --- |
| values, errors, touched, steps, tabs, list operations, validation | `HeadlessFormController` / `ScopedFormController` (`@collidor/struct/form`) |
| which fields exist, and when | the form tree (`schema.toFormTree`) |
| widgets, layout, dialogs, focus, events | this package |
| data sources (fetching, caching, `dependsOn`) | this package |

You can drive the form yourself and hand the element a controller:

```ts
const controller = f.createController(schema, { initialValues })
form.controller = controller          // instead of form.schema = schema
```

Anything with `toFormTree` and `safeParse` works as a schema. A plain `{ descriptor: { fields } }`, a Standard Schema, or an
object with `validate` is adapted (see `src/sources.ts`).

## Local development

`@collidor/ui` 3 and `@collidor/struct` 2 are not published yet, so `vite.config.ts` and `tsconfig.json` alias the sibling
checkouts (`../ui`, `../../struct`). `pnpm install` is configured not to fetch those peers.

```sh
pnpm install
pnpm test        # unit tests (vitest + jsdom)
pnpm e2e         # browser tests (Playwright, uses your installed Google Chrome)
pnpm typecheck
```
