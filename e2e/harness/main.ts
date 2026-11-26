import '@collidor/ui/tokens.css'
import '../../src/index.ts'
import { s } from '@collidor/struct'
import { f } from '@collidor/struct/form'
import type { UIStructForm } from '../../src/index.ts'

// ---------------------------------------------------------------------------------------------
// Scenarios: real struct schemas, one per behaviour under test.
// ---------------------------------------------------------------------------------------------

const hazard = 'some($root.warehouses, "bins[].hazard", true)'

/** A nested object rendered as a labeled group. */
const nested = f.struct({
  name: s.string().nonempty('Name is required'),
  address: f.struct({
    street: s.string(),
    city: s.string(),
  }),
})

/** A table of struct rows edited through a dialog. */
const table = f.struct({
  items: f.field(
    s.array(
      f.struct({
        sku: s.string().nonempty('SKU is required'),
        qty: s.number(),
      }),
    ),
    { widget: f.table(), label: 'Items' },
  ),
})

/** orders[] -> lines[] -> allocations[], each a table whose dialog is opened from the previous one. */
const deep = f.struct({
  orders: f.field(
    s.array(
      f.struct({
        ref: s.string(),
        lines: f.field(
          s.array(
            f.struct({
              sku: s.string(),
              allocations: f.field(
                s.array(
                  f.struct({
                    bin: s.string(),
                    qty: s.number(),
                  }),
                ),
                { widget: f.table(), label: 'Allocations' },
              ),
            }),
          ),
          { widget: f.table(), label: 'Lines' },
        ),
      }),
    ),
    { widget: f.table(), label: 'Orders' },
  ),
})

/** Warehouses -> bins, shipments -> packages, with conditions that read the other list and the row. */
const logistics = f.struct({
  warehouses: f.field(
    s.array(
      f.struct({
        name: s.string(),
        bins: f.field(
          s.array(s.struct({ code: s.string(), hazard: s.boolean() })),
          { widget: f.table(), label: 'Bins' },
        ),
      }),
    ),
    { widget: f.table(), label: 'Warehouses' },
  ),
  shipments: f.field(
    s.array(
      f.struct({
        priority: s.string(),
        // depends on ANOTHER list: any bin of any warehouse flagged hazardous
        certificate: f.when(hazard, { hazmatCert: s.string().nonempty('Certificate is required') }),
        // depends on the row itself
        rush: f.when('priority == "high"', { rushNote: s.string() }),
        packages: f.field(
          s.array(
            f.struct({
              label: s.string(),
              // two levels down: its parent's priority AND the other list
              express: f.when(`$parent.priority == "high" && ${hazard}`, { courier: s.string() }),
            }),
          ),
          { widget: f.table(), label: 'Packages' },
        ),
      }),
    ),
    { widget: f.table(), label: 'Shipments' },
  ),
})

/** Required fields on the form and in a row dialog. */
const validation = f.struct({
  name: s.string().nonempty('Name is required'),
  email: s.string().nonempty('Email is required'),
  contacts: f.field(
    s.array(
      f.struct({
        who: s.string().nonempty('Who is required'),
        phone: s.string(),
      }),
    ),
    { widget: f.table(), label: 'Contacts' },
  ),
})

/** A three-step wizard. */
const wizard = f.struct({
  flow: f.steps({
    account: f.section('Account', { username: s.string().nonempty('Username is required') }),
    profile: f.section('Profile', { bio: s.string() }),
    confirm: f.section('Confirm', { nickname: s.string() }),
  }),
})

/** Two tab containers that use the SAME tab keys. */
const tabs = f.struct({
  left: f.tabs({
    general: f.section('General', { leftGeneral: s.string() }),
    advanced: f.section('Advanced', { leftAdvanced: s.string() }),
  }),
  right: f.tabs({
    general: f.section('General', { rightGeneral: s.string() }),
    advanced: f.section('Advanced', { rightAdvanced: s.string() }),
  }),
})

const cityByCountry = {
  type: 'provider' as const,
  key: 'cities',
  params: { country: '$values.country' },
  dependsOn: ['country'],
}

/** Same field names in two nested objects, and in table rows: their data sources must not mix. */
const datasource = f.struct({
  shipFrom: f.struct({
    country: s.string(),
    city: f.field(s.string(), { widget: f.combobox(), dataSource: cityByCountry }),
  }),
  shipTo: f.struct({
    country: s.string(),
    city: f.field(s.string(), { widget: f.combobox(), dataSource: cityByCountry }),
  }),
})

const datasourceRows = f.struct({
  stops: f.field(
    s.array(
      f.struct({
        country: s.string(),
        city: f.field(s.string(), { widget: f.combobox(), dataSource: cityByCountry }),
      }),
    ),
    { widget: f.table(), label: 'Stops' },
  ),
})

const scenarios = {
  nested,
  table,
  deep,
  logistics,
  validation,
  wizard,
  tabs,
  datasource,
  datasourceRows,
} as const

export type ScenarioName = keyof typeof scenarios

// ---------------------------------------------------------------------------------------------
// Deterministic data providers (small delay, so loading states are real).
// ---------------------------------------------------------------------------------------------

const CITIES: Record<string, string[]> = {
  DE: ['Berlin', 'Munich'],
  FR: ['Paris', 'Lyon'],
  IT: ['Rome', 'Milan'],
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

interface ProviderCall {
  key: string
  params: Record<string, unknown>
}

const providerCalls: ProviderCall[] = []

const dataProviders = {
  cities: async (params: Record<string, unknown>) => {
    providerCalls.push({ key: 'cities', params: { ...params } })
    await delay(40)
    const cities = CITIES[String(params.country)] ?? []
    return { items: cities.map((label) => ({ value: label.toLowerCase(), label })), total: cities.length }
  },
}

// ---------------------------------------------------------------------------------------------
// window API used by the specs
// ---------------------------------------------------------------------------------------------

interface LoggedEvent {
  type: string
  detail: unknown
}

declare global {
  interface Window {
    mountScenario: (name: ScenarioName, values?: Record<string, unknown>) => Promise<void>
    form: UIStructForm
    events: LoggedEvent[]
    providerCalls: ProviderCall[]
  }
}

const LOGGED = [
  'ui-form-change',
  'ui-form-submit',
  'ui-form-invalid',
  'ui-form-step-error',
] as const

const settle = async (form: UIStructForm) => {
  await form.updateComplete
  // let data sources finish and nested dialogs/tables render
  for (let i = 0; i < 100 && form.isFetching; i++) await delay(20)
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  await form.updateComplete
}

window.events = []
window.providerCalls = providerCalls

window.mountScenario = async (name, values) => {
  const schema = scenarios[name]
  if (!schema) throw new Error(`unknown scenario "${name}"`)

  const app = document.getElementById('app')!
  app.replaceChildren()
  window.events = []
  providerCalls.length = 0

  const form = document.createElement('ui-struct-form') as UIStructForm
  for (const type of LOGGED) {
    form.addEventListener(type, (event) => {
      // clone: later edits must not rewrite what an earlier event reported
      const detail = JSON.parse(JSON.stringify((event as CustomEvent).detail ?? null))
      window.events.push({ type, detail })
    })
  }
  form.dataProviders = dataProviders
  if (values) form.values = values
  form.schema = schema
  window.form = form
  app.append(form)
  await settle(form)
}
