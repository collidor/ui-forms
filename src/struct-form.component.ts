import {
  html,
  nothing,
  TemplateResult,
  type PropertyDeclarations,
  type PropertyValues,
} from "lit";
import { live } from "lit/directives/live.js";
import { styleMap } from "lit/directives/style-map.js";
import { repeat } from "lit/directives/repeat.js";
import {
  UIElement,
  adoptLightStyles,
  bool,
  type UIComboboxChangeEvent,
  type UIComboboxPageRequestEvent,
  type UIListPageRequestEvent,
  type UIStepperChangeEvent,
  type UITablePageRequestEvent,
  type UITableRowClickEvent,
  type UITabsChangeEvent,
} from "@collidor/ui";
import {
  HeadlessFormController,
  descriptorFieldNodes,
  flattenFieldNodes,
  getAt,
  setAt,
  type PathScope,
  formatPath,
  parsePath,
  type FormSession,
  type ScopedFormController,
} from "@collidor/struct/form";
import {
  fieldId,
  fieldsToSource,
  normalizeNodes,
  toFormSource,
  type StructFormField,
} from "./sources.ts";
import {
  FORM_EVENTS,
  STRUCT_FORM_TAG,
  type StructFormChangeEventDetail,
  type StructFormSubmitEventDetail,
  type UIStructFormEventMap,
  type UIStructFormSubmitEvent,
} from "./events.ts";

import { html as staticHtml, unsafeStatic } from "lit/static-html.js";
import { AsyncDirective, directive } from "lit/async-directive.js";

export interface StructFormComponentContext<TValue = unknown> {
  /** Field path/key (e.g. `address.zip` or `items[0].name`). */
  key: string;
  /** Normalized field node from the form tree. */
  field: StructFormField;
  /** Current field value. */
  value: TValue;
  /** Raw widget props from the schema/widget builder. */
  props: Record<string, unknown>;
  /** Custom widget config (`props.config` when using `custom({ name, config })`). */
  config: Record<string, unknown> | undefined;
  /** Resolved options (from dataSource, field.options, props.options, or enum). */
  options: Array<{
    value: string | number;
    label: string;
    description?: string;
  }>;
  /** Current validation error message, if any. */
  error: string | undefined;
  invalid: boolean;
  disabled: boolean;
  readonly: boolean;
  required: boolean;
  loading: boolean;
  /** Updates this field's value in the form controller. */
  onChange: (value: TValue) => void;
  /** Reference to the host form element. */
  form: UIStructForm<any>;
}

export type StructFormComponent<TValue = any> =
  | string
  | ((
      container: HTMLElement,
      ctx: StructFormComponentContext<TValue>,
    ) => void | (() => void));

class MountComponentDirective extends AsyncDirective {
  #host?: HTMLDivElement;
  #cleanup?: () => void;
  #lastFn?: (
    container: HTMLElement,
    ctx: StructFormComponentContext,
  ) => void | (() => void);
  #lastCtx?: StructFormComponentContext;

  render(
    fn: (
      container: HTMLElement,
      ctx: StructFormComponentContext,
    ) => void | (() => void),
    ctx: StructFormComponentContext,
  ) {
    if (!this.#host) {
      this.#host = document.createElement("div");
      this.#host.style.display = "contents";
    }
    if (this.#lastFn && this.#lastFn !== fn) {
      this.#cleanup?.();
      this.#cleanup = undefined;
    }
    this.#lastFn = fn;
    this.#lastCtx = ctx;
    const teardown = fn(this.#host, ctx);
    if (typeof teardown === "function") this.#cleanup = teardown;
    return this.#host;
  }

  override reconnected() {
    if (this.#host && this.#lastFn && this.#lastCtx) {
      const teardown = this.#lastFn(this.#host, this.#lastCtx);
      if (typeof teardown === "function") this.#cleanup = teardown;
    }
  }

  override disconnected() {
    this.#cleanup?.();
    this.#cleanup = undefined;
  }
}

const mountComponent = directive(MountComponentDirective);

export type StructFormComponents = Record<string, StructFormComponent>;

export type { StructFormWidgetType, StructFormField } from "./sources.ts";
export type { StructFormChangeEventDetail, StructFormSubmitEventDetail };

/** Structural equality for form values: primitives, dates, arrays and plain objects. */
interface KvRow {
  id: number;
  key: string;
  /** The typed value (for the JSON kind, the parsed text). */
  value: unknown;
  /** The JSON kind keeps what the user typed, valid or not. */
  text: string;
  touched: boolean;
  jsonInvalid: boolean;
  message?: string;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a instanceof Date && b instanceof Date)
    return a.getTime() === b.getTime();
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => sameValue(item, b[i]));
  }
  if (
    a &&
    b &&
    typeof a === "object" &&
    typeof b === "object" &&
    Object.getPrototypeOf(a) === Object.prototype &&
    Object.getPrototypeOf(b) === Object.prototype
  ) {
    const keys = Object.keys(a as object);
    return (
      keys.length === Object.keys(b as object).length &&
      keys.every(
        (k) => k in (b as object) && sameValue((a as any)[k], (b as any)[k]),
      )
    );
  }
  return false;
}

function containsStepsLayout(nodes: any[]): boolean {
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    if (
      node.kind === "layout" &&
      (node.layoutKind === "steps" || node.layoutKind === "wizard")
    ) {
      return true;
    }
    if (Array.isArray(node.children) && containsStepsLayout(node.children)) {
      return true;
    }
  }
  return false;
}

const TEXT_INPUT_TYPES = ["text", "email", "url", "password", "tel", "search"];

const STRUCT_FORM_LIGHT_STYLES = /*css*/ `
ui-struct-form {
  display: block;
  box-sizing: border-box;
  font-family: var(--ui-font-family, ui-sans-serif, system-ui);
  width: 100%;
}

ui-struct-form[hidden] {
  display: none !important;
}

ui-struct-form .struct-form-root {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-sm, 1em);
  box-sizing: border-box;
  background: var(--ui-card-bg, var(--ui-color-surface-elevated, oklch(0.22 0.025 260)));
  color: var(--ui-card-color, var(--ui-color-text, oklch(0.96 0.01 260)));
  border: none;
  border-radius: var(--ui-radius-md, 0.236em);
  padding: 0;
  overflow: hidden;
}

ui-struct-form .struct-form-root.bordered {
  border: 1px solid var(--ui-color-border-subtle, oklch(0.32 0.03 260 / 0.7));
  padding: var(--ui-space-sm, 1em);
}

/* Top Indeterminate Loader Bar */
ui-struct-form .form-loader-bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  background: color-mix(in oklch, var(--ui-color-primary, oklch(0.65 0.19 230)) 20%, transparent);
  overflow: hidden;
  z-index: 20;
  pointer-events: none;
}

ui-struct-form .form-loader-bar-indicator {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  background: var(--ui-color-primary, oklch(0.65 0.19 230));
  width: 40%;
  animation: ui-form-indeterminate-bar 1.2s cubic-bezier(0.4, 0, 0.2, 1) infinite;
}

@keyframes ui-form-indeterminate-bar {
  0% {
    left: -40%;
    width: 40%;
  }
  50% {
    left: 30%;
    width: 50%;
  }
  100% {
    left: 100%;
    width: 40%;
  }
}

@media (prefers-reduced-motion: reduce) {
  ui-struct-form .form-loader-bar-indicator {
    animation-duration: 2s;
  }
}

ui-struct-form .form-fields-container.layout-stacked {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-xs, 0.618em);
}

ui-struct-form .form-fields-container.layout-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--ui-space-xs, 0.618em);
}

ui-struct-form .struct-form-root.dense .form-fields-container.layout-stacked,
ui-struct-form .struct-form-root.dense .form-fields-container.layout-grid {
  gap: var(--ui-space-3xs, 0.236em);
}

/* Layout Containers */
ui-struct-form .form-row {
  display: flex;
  flex-direction: row;
  flex-wrap: wrap;
  gap: var(--ui-space-sm, 1em);
  align-items: flex-start;
  width: 100%;
}

ui-struct-form .form-row > * {
  flex: 1 1 200px;
}

ui-struct-form .form-grid {
  display: grid;
  gap: var(--ui-space-sm, 1em);
  width: 100%;
}

ui-struct-form .form-cell {
  min-width: 0;
  box-sizing: border-box;
}

ui-struct-form .form-split {
  display: flex;
  flex-direction: row;
  gap: var(--ui-space-sm, 1em);
  width: 100%;
  align-items: flex-start;
}

ui-struct-form .form-split.vertical {
  flex-direction: column;
  align-items: stretch;
}

ui-struct-form .form-split-pane {
  min-width: 0;
  box-sizing: border-box;
}

ui-struct-form .form-accordion {
  width: 100%;
}

ui-struct-form .form-accordion-body {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-xs, 0.618em);
  color: var(--ui-color-text, oklch(0.96 0.01 260));
}

ui-struct-form .form-table-title-group .required-star {
  color: var(--ui-color-danger, oklch(0.65 0.22 25));
}

ui-struct-form .form-section {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-xs, 0.618em);
  padding: var(--ui-space-sm, 1em);
  border: 1px solid var(--ui-color-border-subtle, oklch(0.32 0.03 260 / 0.7));
  border-radius: var(--ui-radius-md, 0.236em);
  background: var(--ui-color-surface, oklch(0.20 0.02 260));
  width: 100%;
  box-sizing: border-box;
}

ui-struct-form .form-section-title {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 600;
  color: var(--ui-color-text, oklch(0.96 0.01 260));
}

ui-struct-form .form-section-desc {
  margin: 0;
  font-size: 0.8rem;
  color: var(--ui-color-text-muted, oklch(0.70 0.02 260));
}

ui-struct-form .form-section-body {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-xs, 0.618em);
}

/* Multi-Step Wizard */
ui-struct-form .form-steps-container {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-sm, 1em);
  width: 100%;
}

ui-struct-form .form-stepper-nav {
  width: 100%;
  border-bottom: 1px solid var(--ui-color-border-subtle, oklch(0.32 0.03 260 / 0.7));
  padding-bottom: var(--ui-space-sm, 1em);
  margin-bottom: var(--ui-space-2xs, 0.382em);
}

ui-struct-form .stepper-list {
  display: flex;
  align-items: center;
  justify-content: space-between;
  list-style: none;
  padding: 0;
  margin: 0;
  width: 100%;
  gap: var(--ui-space-xs, 0.618em);
}

ui-struct-form .stepper-item {
  display: flex;
  align-items: center;
  gap: var(--ui-space-2xs, 0.382em);
  cursor: pointer;
  user-select: none;
  opacity: 0.6;
  transition: opacity 0.2s;
  flex: 1;
}

ui-struct-form .stepper-item:hover {
  opacity: 0.95;
}

ui-struct-form .stepper-item.active {
  opacity: 1;
  font-weight: 600;
}

ui-struct-form .stepper-item.completed {
  opacity: 0.85;
}

ui-struct-form .step-badge {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: var(--ui-color-surface-elevated, oklch(0.25 0.03 260));
  border: 2px solid var(--ui-color-border-subtle, oklch(0.35 0.03 260));
  font-size: 0.75rem;
  font-weight: 700;
  color: var(--ui-color-text-muted, oklch(0.70 0.02 260));
  transition: all 0.2s;
  flex-shrink: 0;
}

ui-struct-form .stepper-item.active .step-badge {
  background: var(--ui-color-primary, oklch(0.65 0.20 260));
  border-color: var(--ui-color-primary, oklch(0.65 0.20 260));
  color: white;
  box-shadow: 0 0 10px color-mix(in oklch, var(--ui-color-primary, oklch(0.65 0.20 260)) 50%, transparent);
}

ui-struct-form .stepper-item.completed .step-badge {
  background: var(--ui-color-success, oklch(0.65 0.18 150));
  border-color: var(--ui-color-success, oklch(0.65 0.18 150));
  color: white;
}

ui-struct-form .step-label {
  font-size: 0.85rem;
  color: var(--ui-color-text, oklch(0.96 0.01 260));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

ui-struct-form .form-step-content {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-sm, 1em);
  width: 100%;
}

ui-struct-form .form-step-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: var(--ui-space-sm, 1em);
  padding-top: var(--ui-space-sm, 1em);
  border-top: 1px solid var(--ui-color-border-subtle, oklch(0.32 0.03 260 / 0.7));
}

ui-struct-form .step-alert {
  margin-bottom: var(--ui-space-xs, 0.618em);
}

ui-struct-form .step-error-list {
  margin: 0.382em 0 0 1.236em;
  padding: 0;
  font-size: 0.82rem;
  line-height: 1.4;
}

/* Tabs Container */
ui-struct-form .form-tabs-container {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-sm, 1em);
  width: 100%;
}

ui-struct-form .form-tabs-header {
  display: flex;
  gap: 4px;
  border-bottom: 1px solid var(--ui-color-border-subtle, oklch(0.32 0.03 260 / 0.7));
}

ui-struct-form .form-tab-btn {
  padding: 8px 16px;
  background: transparent;
  border: none;
  border-bottom: 2px solid transparent;
  color: var(--ui-color-text-muted, oklch(0.70 0.02 260));
  font-size: 0.85rem;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.15s;
}

ui-struct-form .form-tab-btn:hover {
  color: var(--ui-color-text, oklch(0.96 0.01 260));
}

ui-struct-form .form-tab-btn.active {
  color: var(--ui-color-primary, oklch(0.65 0.20 260));
  border-bottom-color: var(--ui-color-primary, oklch(0.65 0.20 260));
  font-weight: 600;
}

ui-struct-form .form-tab-body {
  padding: var(--ui-space-2xs, 0.382em) 0;
}

/* UI-Only Nodes */
ui-struct-form .form-heading {
  margin: var(--ui-space-2xs, 0.382em) 0 0 0;
  font-weight: 700;
  color: var(--ui-color-text, oklch(0.96 0.01 260));
}

ui-struct-form .form-text {
  margin: 0;
  font-size: 0.875rem;
  color: var(--ui-color-text-muted, oklch(0.70 0.02 260));
}

ui-struct-form .form-divider {
  border: none;
  border-top: 1px solid var(--ui-color-border-subtle, oklch(0.32 0.03 260 / 0.7));
  margin: var(--ui-space-xs, 0.618em) 0;
  width: 100%;
}

ui-struct-form .form-spacer {
  width: 100%;
}

ui-struct-form .form-alert {
  margin-block-end: var(--ui-space-xs, 0.618em);
  width: 100%;
}

ui-struct-form .form-button-container {
  display: flex;
  align-items: center;
  margin: var(--ui-space-2xs, 0.382em) 0;
}

ui-struct-form .form-computed-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--ui-space-2xs, 0.382em) var(--ui-space-xs, 0.618em);
  background: var(--ui-color-surface-elevated, oklch(0.25 0.03 260));
  border: 1px dashed var(--ui-color-border-subtle, oklch(0.35 0.03 260));
  border-radius: var(--ui-radius-sm, 0.146em);
  font-size: 0.85rem;
  width: 100%;
  box-sizing: border-box;
}

ui-struct-form .form-computed-box .computed-label {
  font-weight: 600;
  color: var(--ui-color-text-muted, oklch(0.70 0.02 260));
}

ui-struct-form .form-computed-box .computed-val {
  font-family: var(--ui-font-family-mono, monospace);
  font-weight: 700;
  color: var(--ui-color-accent, oklch(0.8 0.15 150));
}

/* Table Widget using <ui-table> */
ui-struct-form .form-table-wrapper {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3xs, 0.236em);
  width: 100%;
  box-sizing: border-box;
  margin-block-end: var(--ui-space-xs, 0.618em);
}

ui-struct-form .form-table-header-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--ui-space-xs, 0.618em);
  margin-bottom: var(--ui-space-4xs, 0.146em);
}

ui-struct-form .form-table-title-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

ui-struct-form .form-table-title {
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--ui-color-text-muted, oklch(0.70 0.02 260));
  letter-spacing: 0.02em;
  text-transform: uppercase;
}

ui-struct-form .form-table-desc {
  font-size: 0.75rem;
  color: var(--ui-color-text-muted, oklch(0.60 0.02 260));
}

ui-struct-form .form-table-wrapper ui-table {
  width: 100%;
  min-height: 140px;
}

ui-struct-form .form-table-wrapper.invalid {
  outline: 1px solid var(--ui-color-danger, oklch(0.65 0.22 25));
  outline-offset: 2px;
  border-radius: var(--ui-radius-sm, 0.146em);
}

ui-struct-form .table-errors {
  margin: var(--ui-space-3xs, 0.236em) 0 0;
  padding: 0 0 0 1.236em;
  font-size: 0.8rem;
  color: var(--ui-color-danger, oklch(0.65 0.22 25));
}

ui-struct-form .table-foot-aggregations {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: var(--ui-space-3xs, 0.236em) var(--ui-space-xs, 0.618em);
  background: var(--ui-color-surface-elevated, oklch(0.21 0.02 260));
  border: 1px solid var(--ui-color-border-subtle, oklch(0.32 0.03 260 / 0.7));
  border-radius: var(--ui-radius-sm, 0.146em);
}

ui-struct-form .aggregations-list {
  display: flex;
  align-items: center;
  gap: var(--ui-space-sm, 1em);
}

ui-struct-form .aggregation-badge {
  font-size: 0.8rem;
  color: var(--ui-color-text, oklch(0.90 0.01 260));
}

ui-struct-form .aggregation-badge strong {
  color: var(--ui-color-text-muted, oklch(0.70 0.02 260));
}

ui-struct-form .subform-dialog-body {
  padding: var(--ui-space-xs, 0.618em);
  width: 100%;
  box-sizing: border-box;
}

ui-struct-form .subform-instance {
  width: 100%;
}

/* Tags Widget */
ui-struct-form .form-tags-wrapper {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3xs, 0.236em);
  width: 100%;
}

ui-struct-form .tags-container {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-3xs, 0.236em);
  padding: var(--ui-space-3xs, 0.236em) var(--ui-space-2xs, 0.382em);
  background: var(--ui-color-surface-elevated, oklch(0.22 0.025 260));
  border: 1px solid var(--ui-color-border-subtle, oklch(0.35 0.03 260 / 0.7));
  border-radius: var(--ui-radius-sm, 0.146em);
  min-height: 36px;
  box-sizing: border-box;
}

ui-struct-form .tags-container:focus-within {
  border-color: var(--ui-color-primary, oklch(0.65 0.20 260));
  box-shadow:
    0 0 0 1px var(--ui-color-primary, oklch(0.65 0.20 260)),
    0 0 0 4px var(--ui-color-focus-ring, oklch(0.65 0.19 230 / 0.5));
}

ui-struct-form .tags-container.invalid {
  border-color: var(--ui-color-danger, oklch(0.65 0.22 25));
}

ui-struct-form .tags-container.invalid:focus-within {
  border-color: var(--ui-color-danger, oklch(0.65 0.22 25));
  box-shadow: 0 0 0 1px var(--ui-color-danger, oklch(0.65 0.22 25));
  outline: 2px solid var(--ui-color-primary, oklch(0.65 0.19 230));
  outline-offset: 2px;
}

ui-struct-form .tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  background: color-mix(in oklch, var(--ui-color-primary, oklch(0.65 0.20 260)) 25%, var(--ui-color-surface, oklch(0.20 0.02 260)));
  border: 1px solid color-mix(in oklch, var(--ui-color-primary, oklch(0.65 0.20 260)) 45%, transparent);
  border-radius: 999px;
  font-size: 0.75rem;
  color: var(--ui-color-text, oklch(0.96 0.01 260));
}

ui-struct-form .tag-del-btn {
  background: transparent;
  border: none;
  color: var(--ui-color-text-muted, oklch(0.70 0.02 260));
  cursor: pointer;
  padding: 0;
  font-size: 0.75rem;
  line-height: 1;
}

ui-struct-form .tag-del-btn:hover {
  color: var(--ui-color-danger, oklch(0.65 0.22 25));
}

ui-struct-form .tag-input {
  flex: 1 1 120px;
  border: none;
  background: transparent;
  color: var(--ui-color-text, oklch(0.96 0.01 260));
  font-size: 0.85rem;
  padding: 4px;
}

ui-struct-form .tag-input:focus {
  outline: none;
}

ui-struct-form .form-textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 0.5em 0.75em;
  background: var(--ui-color-surface-elevated, oklch(0.22 0.025 260));
  border: 1px solid var(--ui-color-border-subtle, oklch(0.35 0.03 260 / 0.7));
  border-radius: var(--ui-radius-sm, 0.146em);
  color: var(--ui-color-text, oklch(0.96 0.01 260));
  font-family: inherit;
  font-size: 0.875rem;
  resize: vertical;
}

ui-struct-form .form-textarea:focus {
  outline: none;
  border-color: var(--ui-color-primary, oklch(0.65 0.20 260));
  box-shadow:
    0 0 0 1px var(--ui-color-primary, oklch(0.65 0.20 260)),
    0 0 0 4px var(--ui-color-focus-ring, oklch(0.65 0.19 230 / 0.5));
}

ui-struct-form .form-textarea.form-code {
  font-family: var(--ui-font-family-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 0.8rem;
  tab-size: 2;
  white-space: pre;
}

ui-struct-form .form-check,
ui-struct-form .form-radio {
  display: inline-flex;
  align-items: center;
  gap: var(--ui-space-2xs, 0.382em);
  font-size: 0.875rem;
  cursor: pointer;
}

ui-struct-form .form-radio-group {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3xs, 0.236em);
  border: none;
  margin: 0;
  padding: 0;
  min-width: 0;
}

ui-struct-form .form-radio-group.horizontal {
  flex-direction: row;
  flex-wrap: wrap;
  gap: var(--ui-space-sm, 1em);
}

ui-struct-form .form-radio-group.invalid {
  outline: 1px solid var(--ui-color-danger, oklch(0.65 0.22 25));
  outline-offset: 2px;
}

ui-struct-form .form-file {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2xs, 0.382em);
  font-size: 0.85rem;
}

ui-struct-form .form-file-name {
  font-weight: 600;
}

ui-struct-form .form-keyvalue {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2xs, 0.382em);
  width: 100%;
}

ui-struct-form .kv-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr) auto;
  gap: var(--ui-space-2xs, 0.382em);
  align-items: start;
}

ui-struct-form .kv-row-message {
  grid-column: 1 / -1;
  font-size: 0.75rem;
  color: var(--ui-color-danger, oklch(0.65 0.22 25));
}

ui-struct-form .kv-remove,
ui-struct-form .btn-record-remove {
  background: transparent;
  border: none;
  cursor: pointer;
  padding: 0.4em 0.6em;
  color: var(--ui-color-danger, oklch(0.65 0.22 25));
}

ui-struct-form .form-record-list {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-xs, 0.618em);
  width: 100%;
}

ui-struct-form .form-record-card {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2xs, 0.382em);
  padding: var(--ui-space-xs, 0.618em);
  border: 1px solid var(--ui-color-border-subtle, oklch(0.32 0.03 260 / 0.7));
  border-radius: var(--ui-radius-sm, 0.146em);
}

ui-struct-form .form-record-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--ui-color-text-muted, oklch(0.70 0.02 260));
}

ui-struct-form .form-list-wrapper {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3xs, 0.236em);
  width: 100%;
}

ui-struct-form .form-textarea.invalid {
  border-color: var(--ui-color-danger, oklch(0.65 0.22 25));
}

ui-struct-form .form-textarea.invalid:focus {
  border-color: var(--ui-color-danger, oklch(0.65 0.22 25));
  box-shadow: 0 0 0 1px var(--ui-color-danger, oklch(0.65 0.22 25));
  outline: 2px solid var(--ui-color-primary, oklch(0.65 0.19 230));
  outline-offset: 2px;
}

ui-struct-form .form-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--ui-space-xs, 0.618em);
  margin-top: var(--ui-space-xs, 0.618em);
}
`;

export class UIStructForm<TValues = Record<string, unknown>> extends UIElement<
  UIStructFormEventMap<TValues>
> {
  static override properties: PropertyDeclarations = {
    submitLabel: { type: String, attribute: "submit-label", reflect: true },
    bordered: bool(),
    dense: bool(),
    loading: bool(),
    layout: { type: String, reflect: true },
    baseUrl: { type: String, attribute: "base-url" },
    fetchInterceptor: { attribute: false },
    dataProviders: { attribute: false },
    controller: { attribute: false },
    fields: { attribute: false },
    values: { attribute: false },
    schema: { attribute: false },
    ariaLabel: { type: String, attribute: "aria-label" },
    components: { attribute: false },
  };

  protected override createRenderRoot(): HTMLElement {
    return this;
  }

  submitLabel = "Submit";
  bordered = false;
  dense = false;
  loading = false;
  layout: "stacked" | "grid" = "stacked";
  ariaLabel = "";
  components?: StructFormComponents;

  get isFetching(): boolean {
    if (this.loading) return true;
    for (const cache of this.#dataSourceCache.values()) {
      if (cache.loading) return true;
    }
    return false;
  }
  baseUrl?: string;
  fetchInterceptor?: (
    url: string,
    init: RequestInit,
  ) => Promise<Response | RequestInit | void> | Response | RequestInit | void;
  dataProviders?: Record<
    string,
    (
      params: Record<string, unknown>,
    ) => Promise<{ items: unknown[]; total?: number; nextCursor?: string }>
  >;

  /** Fields currently in the tree, for data sources and the signature check in willUpdate. */
  #fields: StructFormField[] = [];
  #schema: unknown = null;
  #controller: FormSession<any> | null = null;
  /** The controller this element created itself (not one handed in with `.controller`). */
  #owned: HeadlessFormController<any> | null = null;
  #unwatch: (() => void) | null = null;
  #unlisten: (() => void) | null = null;
  /** Values assigned before there was a schema to hold them. */
  #pendingValues: Record<string, unknown> = {};
  #pendingErrors: Record<string, string> | null = null;

  // Data source runtime cache and controllers
  #dataSourceCache = new Map<
    string,
    {
      items: unknown[];
      total?: number;
      nextCursor?: string;
      loading?: boolean;
      page?: number;
    }
  >();
  #abortControllers = new Map<string, AbortController>();
  #dependentFields = new Map<string, Set<string>>();

  // Row dialog: a draft of one list row, edited in a nested form and committed on submit
  #dialog: { field: StructFormField; row: ScopedFormController<any> } | null =
    null;

  // Consumer-supplied light DOM children with slot="<name>", captured before or after initial
  // render. `header` and `actions` have fixed places; any other name is rendered where the form
  // tree has a `slot` node (`f.slot('<name>')`).
  #slots = new Map<string, Element[]>();
  #slotObserver: MutationObserver | null = null;

  get #headerNodes(): Element[] {
    return this.#slots.get("header") ?? [];
  }

  get #actionNodes(): Element[] {
    return this.#slots.get("actions") ?? [];
  }

  #captureLightSlots(): boolean {
    let changed = false;
    for (const child of Array.from(this.children)) {
      if (child.tagName === "FORM" || child.tagName === "UI-DIALOG") continue;
      const slotName = child.getAttribute("slot");
      if (!slotName) continue;
      child.removeAttribute("slot");
      child.remove();
      const list = this.#slots.get(slotName) ?? [];
      list.push(child);
      this.#slots.set(slotName, list);
      changed = true;
    }
    this.#slotObserver?.takeRecords();
    return changed;
  }

  override connectedCallback(): void {
    adoptLightStyles(this, "ui-struct-form", STRUCT_FORM_LIGHT_STYLES);
    this.#captureLightSlots();
    if (this.#controller && !this.#unwatch) {
      this.#bind(this.#controller);
    }
    super.connectedCallback();
    this.#initDataSources();
    if (!this.#slotObserver && typeof MutationObserver !== "undefined") {
      this.#slotObserver = new MutationObserver(() => {
        if (this.#captureLightSlots()) {
          this.requestUpdate();
        }
      });
      this.#slotObserver.observe(this, { childList: true });
    }
  }

  override disconnectedCallback(): void {
    this.#slotObserver?.disconnect();
    this.#slotObserver = null;
    this.#unwatch?.();
    this.#unwatch = null;
    this.#unlisten?.();
    this.#unlisten = null;
    super.disconnectedCallback();
    for (const controller of this.#abortControllers.values()) {
      controller.abort();
    }
    this.#abortControllers.clear();
  }

  get errors(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [path, messages] of Object.entries(
      this.#controller?.getErrors() ?? {},
    )) {
      if (messages[0] !== undefined) out[path] = messages[0];
    }
    return out;
  }

  set errors(errs: Record<string, string>) {
    if (this.#controller) {
      this.#controller.setErrors(
        Object.fromEntries(
          Object.entries(errs ?? {}).map(([k, v]) => [k, [v]]),
        ),
      );
    } else {
      this.#pendingErrors = errs ? { ...errs } : null;
    }
    this.requestUpdate("errors", null);
  }

  get fields(): StructFormField[] {
    return this.#fields;
  }

  set fields(f: StructFormField[]) {
    this.#schema = null;
    this.#useSource(fieldsToSource(Array.isArray(f) ? f : []));
    this.requestUpdate("fields", null);
  }

  get values(): TValues {
    return (
      this.#controller
        ? this.#controller.getValues()
        : { ...this.#pendingValues }
    ) as TValues;
  }

  set values(v: Partial<TValues>) {
    const next =
      typeof v === "object" && v !== null
        ? { ...(v as Record<string, unknown>) }
        : {};
    this.#pendingValues = next;
    if (this.#owned)
      this.#owned.reset(this.#withDefaults(this.#owned.source, next));
    this.#syncFields(true);
    this.requestUpdate("values", null);
  }

  get schema(): unknown {
    return this.#schema;
  }

  set schema(s: unknown) {
    this.#schema = s;
    const source = toFormSource(s);
    if (source) this.#useSource(source);
    this.requestUpdate("schema", null);
  }

  /**
   * A controller to render, instead of building one from `.schema`. Row dialogs use this to
   * edit a draft; pass a ScopedFormController (or any FormSession) to drive the form yourself.
   */
  get controller(): FormSession<any> | null {
    return this.#controller;
  }

  set controller(c: FormSession<any> | null) {
    this.#owned = null;
    if (c && this.#pendingErrors) {
      c.setErrors(
        Object.fromEntries(
          Object.entries(this.#pendingErrors).map(([k, v]) => [k, [v]]),
        ),
      );
      this.#pendingErrors = null;
    }
    this.#bind(c);
    this.#syncFields(true);
    this.requestUpdate("controller", null);
  }

  /** Builds this element's own controller for a source, keeping the values assigned so far. */
  #useSource(source: import("@collidor/struct/form").FormSource): void {
    const values = this.#owned ? this.#owned.getValues() : this.#pendingValues;
    const controller = new HeadlessFormController<any>(source, {
      initialValues: this.#withDefaults(source, values),
      validateOnChange: false,
      onChange: (all, path) => this.#onControllerChange(all, path),
      onStepError: (_container, stepKey, errors) =>
        this.emit(FORM_EVENTS.STEP_ERROR, { stepKey, errors }),
    });
    if (this.#pendingErrors) {
      controller.setErrors(
        Object.fromEntries(
          Object.entries(this.#pendingErrors).map(([k, v]) => [k, [v]]),
        ),
      );
      this.#pendingErrors = null;
    }
    this.#owned = controller;
    this.#bind(controller);
    this.#syncFields(true);
  }

  #bind(controller: FormSession<any> | null): void {
    this.#unwatch?.();
    this.#unlisten?.();
    this.#controller = controller;
    this.#unwatch = controller
      ? controller.watch(() => this.requestUpdate())
      : null;
    // A field that depends on another reloads when that one changes. This must hold for a
    // controller handed in from outside too (a row dialog's draft), so it is not left to onChange.
    this.#unlisten = controller
      ? controller.onValueChange((path) => {
          if (!this.#quiet) this.#handleFieldDependencies(path);
        })
      : null;
  }

  /** Fills in declared defaults for fields that have no value yet. Only fields outside lists. */
  #withDefaults(
    source: import("@collidor/struct/form").FormSource,
    values: Record<string, unknown>,
  ): Record<string, unknown> {
    let out = values;
    try {
      for (const field of flattenFieldNodes(source.toFormTree(values).nodes)) {
        if (field.defaultValue === undefined || field.path.includes("["))
          continue;
        if (getAt(out, field.path) === undefined)
          out = setAt(out, field.path, field.defaultValue);
      }
    } catch (err) {
      console.error("Error applying field defaults:", err);
    }
    return out;
  }

  /** The fields in the current tree. The tree changes with the values (a `when`), so check it. */
  #fieldSignature = "";

  #syncFields(force = false): void {
    const tree = this.#tree();
    const fields = tree
      ? (flattenFieldNodes(tree.nodes) as unknown as StructFormField[])
      : [];
    const signature = fields.map(fieldId).join("|");
    if (!force && signature === this.#fieldSignature) return;
    this.#fieldSignature = signature;
    this.#fields = fields;
    this.#initDataSources();
  }

  /** The tree built for the update in progress, so one keystroke builds it once, not per reader. */
  #cachedTree: { nodes: any[] } | null = null;

  #tree(): { nodes: any[] } | null {
    return this.#cachedTree ?? this.#buildTree();
  }

  #buildTree(): { nodes: any[] } | null {
    if (!this.#controller) return null;
    try {
      return this.#controller.getTree();
    } catch (err) {
      console.error("Error generating form tree in UIStructForm:", err);
      return null;
    }
  }

  #onControllerChange(all: Record<string, unknown>, path: string): void {
    if (this.#quiet) return;
    // Writing a whole row (`items[0]`, as a committed dialog does) changes the list it is in.
    const key = path.replace(/\[\d+\]$/, "");
    const detail: StructFormChangeEventDetail<TValues> = {
      values: { ...all } as TValues,
      fieldKey: key,
      fieldValue: getAt(all, key),
    };
    this.emit(FORM_EVENTS.CHANGE, detail);
  }

  /** While true, controller writes are bookkeeping (resetting a dependent field), not user edits. */
  #quiet = false;

  /**
   * Where this render put error text: the paths of fields that show their own message, and the
   * lists (tables) that show the errors of their rows. An error outside both has no visible
   * place, and goes in the form-level summary instead.
   */
  #placed = new Set<string>();
  #placedLists = new Set<string>();
  /** Records and lists of records: they show the errors of every entry below their path. */
  #placedRecords = new Set<string>();

  /** Messages that have no field to show them: a form-level refinement, a field nothing renders. */
  #unplacedErrors(): string[] {
    const out: string[] = [];
    for (const [path, messages] of Object.entries(
      this.#controller?.getErrors() ?? {},
    )) {
      if (this.#placed.has(path)) continue;
      if (
        [...this.#placedLists].some(
          (list) => path === list || path.startsWith(`${list}[`),
        )
      )
        continue;
      if (
        [...this.#placedRecords].some(
          (base) => path.startsWith(`${base}.`) || path.startsWith(`${base}[`),
        )
      )
        continue;
      const label =
        path === "_root" ? undefined : this.#controller?.findField(path)?.label;
      for (const message of messages)
        out.push(label ? `${label}: ${message}` : message);
    }
    return out;
  }

  #valueOf(path: string): unknown {
    return this.#controller?.getValue(path);
  }

  #errorOf(path: string): string | undefined {
    return this.#controller?.getFieldError(path);
  }

  public getFieldValue<K extends keyof TValues & string>(key: K): TValues[K];
  public getFieldValue(key: string): unknown;
  public getFieldValue(key: string): unknown {
    return this.#valueOf(key);
  }

  public setFieldValue<K extends keyof TValues & string>(
    key: K,
    value: TValues[K],
  ): void;
  public setFieldValue(key: string, value: unknown): void;
  public setFieldValue(key: string, value: unknown): void {
    if (!this.#controller) {
      this.#pendingValues = setAt(this.#pendingValues, key, value);
      return;
    }
    // Writing what is already there changes nothing, so it must not look like a change: no
    // `ui-form-change`, and no refetch of the fields that depend on this one. (A widget reports
    // the same value more than once: on input, then again on blur.)
    if (sameValue(this.#valueOf(key), value)) return;
    this.#controller.setValue(key, value);
    this.#syncFields();
  }

  /** Scope of the object that holds `field`, so sibling and `$root`/`$parent` references resolve. */
  #scopeFor(field?: { key: string; path?: string }) {
    const own = field ? parsePath(fieldId(field)).slice(0, -1) : [];
    return this.#controller!.scope(formatPath(own));
  }

  /** Path from the outermost form of a path inside this one. */
  #absolute(path: string): string {
    return formatPath([...(this.#controller?.base ?? []), ...parsePath(path)]);
  }

  #initDataSources(): void {
    this.#dependentFields.clear();
    const fieldsToInspect = this.#fields;
    for (const field of fieldsToInspect) {
      if (field.dataSource) {
        const deps: string[] = field.dataSource.dependsOn || [];
        const scope = this.#scopeFor(field);
        for (const dep of deps) {
          // `dependsOn` names are relative to the object holding the field, so the same
          // name in two rows or two nested objects refers to different values.
          const target = formatPath(scope.resolve(dep));
          if (!this.#dependentFields.has(target)) {
            this.#dependentFields.set(target, new Set());
          }
          this.#dependentFields.get(target)!.add(fieldId(field));
        }

        // Trigger initial fetch if not cached
        if (!this.#dataSourceCache.has(fieldId(field))) {
          this.#fetchDataSource(fieldId(field), field.dataSource, {
            page: 1,
            append: false,
            field,
          });
        }
      }
    }
  }

  #handleFieldDependencies(
    parentKey: string,
    visited = new Set<string>(),
  ): void {
    const absParent = this.#absolute(parentKey);
    if (visited.has(absParent)) return;
    visited.add(absParent);

    const dependents = this.#dependentFields.get(absParent);
    if (!dependents || dependents.size === 0) return;

    for (const depKey of dependents) {
      const depField = this.#fields.find((f) => fieldId(f) === depKey);
      if (!depField || !depField.dataSource) continue;

      // Reset dependent value in form values
      if (this.#valueOf(depKey) !== undefined) {
        this.#quiet = true;
        try {
          this.#controller?.setValue(depKey, undefined);
        } finally {
          this.#quiet = false;
        }
      }

      // Invalidate cache
      this.#dataSourceCache.delete(depKey);

      // Cascading dependency invalidation if another field depends on this one
      this.#handleFieldDependencies(depKey, visited);

      // Fresh fetch with new parent values
      this.#fetchDataSource(depKey, depField.dataSource, {
        page: 1,
        append: false,
        field: depField,
      });
    }
  }

  #interpolateString(str: string, context: Record<string, any>): string {
    const scope: PathScope = context.scope ?? this.#scopeFor();
    return str
      .replace(
        /\$(values|root|parent|item)((?:\.[a-zA-Z0-9_$-]+|\[\d+\])*)/g,
        (_, kind, rest) => {
          const ref =
            kind === "values" ? rest.replace(/^\./, "") : "$" + kind + rest;
          const val = scope.get(ref);
          return val !== undefined && val !== null ? String(val) : "";
        },
      )
      .replace(/\$index/g, scope.index !== undefined ? String(scope.index) : "")
      .replace(/\$search/g, context.search ?? "")
      .replace(/\$page/g, String(context.page ?? 1))
      .replace(/\$pageSize/g, String(context.pageSize ?? 20))
      .replace(/\$cursor/g, context.cursor ?? "");
  }

  #interpolateValue(val: unknown, context: Record<string, any>): unknown {
    if (typeof val === "string") {
      if (val === "$page") return context.page ?? 1;
      if (val === "$pageSize") return context.pageSize ?? 20;
      if (val === "$search") return context.search ?? "";
      if (val === "$cursor") return context.cursor ?? "";
      const whole =
        /^\$(values|root|parent|item)((?:\.[a-zA-Z0-9_$-]+|\[\d+\])*)$/.exec(
          val,
        );
      if (whole) {
        const scope: PathScope = context.scope ?? this.#scopeFor();
        const ref =
          whole[1] === "values"
            ? whole[2].replace(/^\./, "")
            : "$" + whole[1] + whole[2];
        const direct = scope.get(ref);
        if (direct !== undefined) return direct;
      }
      return this.#interpolateString(val, context);
    }
    if (Array.isArray(val)) {
      return val.map((item) => this.#interpolateValue(item, context));
    }
    if (typeof val === "object" && val !== null) {
      const res: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val)) {
        res[k] = this.#interpolateValue(v, context);
      }
      return res;
    }
    return val;
  }

  async #fetchDataSource(
    fieldKey: string,
    ds: any,
    options: {
      page?: number;
      search?: string;
      cursor?: string;
      append?: boolean;
      field?: StructFormField;
    } = {},
  ): Promise<void> {
    if (!ds || typeof ds !== "object") return;

    const deps = ds.dependsOn || [];
    const fieldScope = this.#scopeFor(
      options.field || this.#fields.find((f) => fieldId(f) === fieldKey),
    );
    const hasUnsatisfiedDep = deps.some((depKey: string) => {
      const val = fieldScope.get(depKey);
      return val === undefined || val === null || val === "";
    });

    if (hasUnsatisfiedDep) {
      this.#dataSourceCache.set(fieldKey, {
        items: [],
        loading: false,
        page: 1,
      });
      this.requestUpdate();
      return;
    }

    const field =
      options.field || this.#fields.find((f) => fieldId(f) === fieldKey);
    const pageSize = field?.pagination?.pageSize || 20;
    const page = options.page ?? 1;
    const search = options.search ?? "";
    const cursor = options.cursor;
    const append = Boolean(options.append);

    const context: Record<string, any> = {
      page,
      pageSize,
      search,
      cursor,
      values: this.#controller?.getValues() ?? {},
      scope: fieldScope,
    };

    const prevCache = this.#dataSourceCache.get(fieldKey);
    this.#dataSourceCache.set(fieldKey, {
      items: prevCache?.items || [],
      total: prevCache?.total,
      loading: true,
      page,
    });
    this.emit(FORM_EVENTS.LOADING, { loading: true, fieldKey });
    this.requestUpdate();

    const prevController = this.#abortControllers.get(fieldKey);
    if (prevController) {
      prevController.abort();
    }
    const controller = new AbortController();
    this.#abortControllers.set(fieldKey, controller);

    try {
      let payload: { items: any[]; total?: number; nextCursor?: string };
      if (ds.type === "provider") {
        payload = await this.#executeProviderFetch(ds, context);
        if (controller.signal.aborted) return;
        if (!this.dataProviders?.[ds.key]) {
          this.#dataSourceCache.set(fieldKey, {
            items: prevCache?.items || [],
            total: prevCache?.total,
            loading: false,
            page,
          });
          this.emit(FORM_EVENTS.LOADING, { loading: false, fieldKey });
          this.requestUpdate();
          return;
        }
      } else {
        const url = this.#buildHttpUrl(ds.url, ds.query, context);
        const responseData = await this.#executeHttpFetch(
          url,
          ds,
          context,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        payload = this.#extractDataPayload(responseData, ds);
      }

      const widget =
        field?.collectionView?.mode === "combobox" ? "combobox" : field?.widget;
      const isOptionPicker =
        widget === "combobox" ||
        widget === "select" ||
        widget === "tags" ||
        !widget ||
        widget === "text";

      const mappedItems =
        isOptionPicker && widget !== "table" && widget !== "list"
          ? this.#normalizeOptionPickerItems(payload.items, ds)
          : payload.items;

      const existingItems =
        (append && this.#dataSourceCache.get(fieldKey)?.items) || [];
      const combinedItems = append
        ? [...existingItems, ...mappedItems]
        : mappedItems;

      this.#dataSourceCache.set(fieldKey, {
        items: combinedItems,
        total: payload.total,
        nextCursor: payload.nextCursor,
        loading: false,
        page,
      });
      this.emit(FORM_EVENTS.LOADING, { loading: false, fieldKey });
      this.requestUpdate();
    } catch (err: any) {
      if (err?.name === "AbortError" || controller.signal.aborted) {
        return;
      }
      console.error(`Error fetching data source for field "${fieldKey}":`, err);
      const prev = this.#dataSourceCache.get(fieldKey);
      this.#dataSourceCache.set(fieldKey, {
        items: prev?.items || [],
        total: prev?.total,
        loading: false,
        page: prev?.page || 1,
      });
      this.emit(FORM_EVENTS.LOADING, { loading: false, fieldKey });
      this.requestUpdate();
    }
  }

  async #executeProviderFetch(
    dataSource: any,
    context: Record<string, any>,
  ): Promise<{ items: any[]; total?: number; nextCursor?: string }> {
    const provider = this.dataProviders?.[dataSource.key];
    if (!provider) {
      console.warn(
        `[UIStructForm] Data provider "${dataSource.key}" not found on form`,
      );
      return { items: [] };
    }

    const params =
      (this.#interpolateValue(dataSource.params || {}, context) as Record<
        string,
        unknown
      >) || {};
    const result = await provider({
      ...params,
      page: context.page,
      pageSize: context.pageSize,
      search: context.search,
      cursor: context.cursor,
    });

    return {
      items: Array.isArray(result?.items) ? result.items : [],
      total: typeof result?.total === "number" ? result.total : undefined,
      nextCursor: result?.nextCursor,
    };
  }

  #buildHttpUrl(
    rawUrl: string,
    queryConfig: any,
    context: Record<string, any>,
  ): string {
    let finalUrl = this.#interpolateString(rawUrl || "", context);
    if (
      this.baseUrl &&
      !finalUrl.startsWith("http://") &&
      !finalUrl.startsWith("https://")
    ) {
      const base = this.baseUrl.endsWith("/")
        ? this.baseUrl.slice(0, -1)
        : this.baseUrl;
      const path = finalUrl.startsWith("/") ? finalUrl : `/${finalUrl}`;
      finalUrl = `${base}${path}`;
    }

    if (queryConfig) {
      const interpolatedQuery = this.#interpolateValue(
        queryConfig,
        context,
      ) as Record<string, any>;
      const isAbsolute =
        finalUrl.startsWith("http://") || finalUrl.startsWith("https://");
      const urlObj = new URL(
        finalUrl,
        isAbsolute ? undefined : "http://dummy.local",
      );
      for (const [key, value] of Object.entries(interpolatedQuery)) {
        if (value !== undefined && value !== null && value !== "") {
          urlObj.searchParams.set(key, String(value));
        }
      }
      finalUrl = isAbsolute
        ? urlObj.toString()
        : urlObj.pathname + urlObj.search;
    }

    return finalUrl;
  }

  async #executeHttpFetch(
    url: string,
    dataSource: any,
    context: Record<string, any>,
    signal: AbortSignal,
  ): Promise<any> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...((this.#interpolateValue(dataSource.headers || {}, context) as Record<
        string,
        string
      >) || {}),
    };

    const method = (dataSource.method || "GET").toUpperCase();
    let body: string | undefined = undefined;
    if (method === "POST" && dataSource.body) {
      headers["Content-Type"] = headers["Content-Type"] || "application/json";
      body = JSON.stringify(this.#interpolateValue(dataSource.body, context));
    }

    let fetchInit: RequestInit = {
      method,
      headers,
      signal,
      ...(body ? { body } : {}),
    };

    let response: Response;
    if (this.fetchInterceptor) {
      const intercepted = await this.fetchInterceptor(url, fetchInit);
      if (
        intercepted instanceof Response ||
        (intercepted && typeof (intercepted as any).json === "function")
      ) {
        response = intercepted as Response;
      } else if (intercepted && typeof intercepted === "object") {
        fetchInit = { ...fetchInit, ...(intercepted as RequestInit) };
        response = await fetch(url, fetchInit);
      } else {
        response = await fetch(url, fetchInit);
      }
    } else {
      response = await fetch(url, fetchInit);
    }

    if (!response.ok) {
      throw new Error(`HTTP error ${response.status}: ${response.statusText}`);
    }

    return response.json();
  }

  #extractDataPayload(
    data: any,
    dataSource: any,
  ): { items: any[]; total?: number; nextCursor?: string } {
    let items: any[] = [];
    let total: number | undefined = undefined;
    let nextCursor: string | undefined = undefined;

    if (dataSource.responseItemsPath) {
      items =
        (getAt(data, dataSource.responseItemsPath) as any[] | undefined) || [];
    } else if (Array.isArray(data)) {
      items = data;
    } else if (Array.isArray(data?.items)) {
      items = data.items;
    } else if (Array.isArray(data?.data)) {
      items = data.data;
    }

    if (dataSource.responseTotalPath) {
      const totalCount = getAt(data, dataSource.responseTotalPath);
      if (typeof totalCount === "number") total = totalCount;
    } else if (typeof data?.total === "number") {
      total = data.total;
    } else if (typeof data?.count === "number") {
      total = data.count;
    }

    if (dataSource.responseNextCursorPath) {
      nextCursor = getAt(data, dataSource.responseNextCursorPath) as
        string | undefined;
    } else if (data?.nextCursor) {
      nextCursor = String(data.nextCursor);
    }

    return { items, total, nextCursor };
  }

  #normalizeOptionPickerItems(rawItems: any[], dataSource: any): any[] {
    const valueKey = dataSource.valueKey || "value";
    const labelKey = dataSource.labelKey || "label";
    const descKey = dataSource.descriptionKey || "description";

    return rawItems.map((item: any) => {
      if (
        typeof item === "string" ||
        typeof item === "number" ||
        typeof item === "boolean"
      ) {
        return { value: item, label: String(item) };
      }
      if (item && typeof item === "object") {
        const value =
          item[valueKey] !== undefined
            ? item[valueKey]
            : item.id !== undefined
              ? item.id
              : item.key;
        const label =
          item[labelKey] !== undefined
            ? item[labelKey]
            : item.title !== undefined
              ? item.title
              : item.name !== undefined
                ? item.name
                : String(value);
        const description =
          item[descKey] !== undefined ? item[descKey] : item.description;
        return {
          value,
          label: String(label ?? value),
          ...(description ? { description: String(description) } : {}),
          ...item,
        };
      }
      return { value: String(item), label: String(item) };
    });
  }

  async #onFieldGetPage(
    fieldKey: string,
    field: StructFormField,
    detail: {
      page?: number;
      search?: string;
      cursor?: string;
      append?: boolean;
    },
  ): Promise<void> {
    if (!field.dataSource) return;
    await this.#fetchDataSource(fieldKey, field.dataSource, {
      page: detail.page,
      search: detail.search,
      cursor: detail.cursor,
      append: detail.append,
      field,
    });
  }

  /** The container id a caller means: an id, or a key or path of a steps container. */
  #containerId(key?: string): string | undefined {
    if (key === undefined || !this.#controller) return key;
    const walk = (nodes: any[]): string | undefined => {
      for (const node of nodes) {
        if (node.kind === "layout") {
          if (node.id === key || node.path === key || node.key === key)
            return node.id;
          const inner = walk(node.children ?? []);
          if (inner) return inner;
        }
      }
      return undefined;
    };
    return walk(this.#tree()?.nodes ?? []) ?? key;
  }

  protected override willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    this.#cachedTree = this.#buildTree();
    this.#syncFields();
  }

  protected override updated(changed: PropertyValues): void {
    super.updated(changed);
    // handlers that run between updates must see the current values, not this update's tree
    this.#cachedTree = null;
  }

  public validate(): boolean {
    const ok = this.#controller ? this.#controller.validate() : true;
    this.requestUpdate();
    return ok;
  }

  public validateStep(
    stepIndexOrNode: number | any,
    containerKey?: string,
  ): boolean {
    if (!this.#controller) return true;
    const id = this.#containerId(containerKey);
    let index = stepIndexOrNode;
    if (typeof stepIndexOrNode === "object" && stepIndexOrNode) {
      const container = id ? this.#controller.findContainer(id) : undefined;
      index = container
        ? container.children.findIndex(
            (c: any) => c === stepIndexOrNode || c.id === stepIndexOrNode.id,
          )
        : -1;
      if (index < 0) return true;
    }
    return this.#controller.validateStep(index, id);
  }

  #focusFirstInvalid(): void {
    const formEl = this.querySelector(":scope > form.struct-form-root");
    if (!formEl) return;
    const invalid = formEl.querySelector<HTMLElement>(
      '[aria-invalid="true"], [invalid], .invalid',
    );
    if (!invalid) {
      // nothing on screen to blame: the summary of unplaced errors is where the user is sent
      formEl.querySelector<HTMLElement>(".form-error-summary")?.focus();
      return;
    }
    const focusTarget = invalid.matches(".tags-container")
      ? invalid.querySelector<HTMLElement>("input")
      : invalid;
    focusTarget?.focus();
  }

  public submit(): boolean {
    const isValid = this.validate();
    if (!isValid) {
      this.#focusFirstInvalid();
      // the controls and the summary only show their errors after the next render
      void this.updateComplete.then(() => this.#focusFirstInvalid());
      this.emit(FORM_EVENTS.INVALID, {
        errors: this.errors,
        values: this.values,
      });
      return false;
    }
    // Hand over what the schema makes of the values (defaults applied, inactive fields dropped).
    const raw = this.values;
    const parsed = this.#controller?.source.safeParse(
      this.#controller.readRoot(),
    );
    const detail: StructFormSubmitEventDetail<TValues> = {
      values: (this.#controller?.base.length === 0 && parsed?.success
        ? parsed.data
        : raw) as TValues,
    };
    this.emit(FORM_EVENTS.SUBMIT, detail);
    return true;
  }

  /**
   * Enter in a text field submits, as in a native form. The real `<input>` sits in the shadow
   * root of `<ui-input>`, so the browser's implicit submission never sees it. Selects and
   * comboboxes keep Enter for choosing an option, and the tag editor handles its own.
   */
  #onKeydown = (event: KeyboardEvent): void => {
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.isComposing ||
      event.defaultPrevented
    )
      return;
    const target = event
      .composedPath()
      .find(
        (node): node is HTMLElement =>
          node instanceof HTMLElement && node.hasAttribute("data-key"),
      );
    const tag = target?.tagName.toLowerCase();
    if (tag !== "ui-input" && tag !== "ui-number-input") return;
    event.preventDefault();
    this.submit();
  };

  #onSubmit = (event: Event): void => {
    event.preventDefault();
    this.submit();
  };

  #onWidgetEvent = (event: Event): void => {
    const path = event.composedPath();
    const widget = path.find(
      (node): node is HTMLElement =>
        node instanceof HTMLElement && node.hasAttribute("data-key"),
    );
    if (!widget) return;
    const key = widget.getAttribute("data-key");
    if (!key) return;

    const detail = (
      event as CustomEvent<{ value?: unknown; checked?: boolean }>
    ).detail;
    const tag = widget.tagName.toLowerCase();
    const withValue = widget as HTMLElement & {
      value?: unknown;
      checked?: boolean;
    };
    let value: unknown;
    if (tag === "ui-switch") {
      if (detail && typeof detail === "object" && "checked" in detail)
        value = detail.checked;
      else value = withValue.checked ?? widget.hasAttribute("checked");
    } else if (detail && typeof detail === "object" && "value" in detail) {
      value = detail.value;
    } else if ("value" in withValue && withValue.value !== undefined) {
      value = withValue.value;
    } else {
      value = widget.getAttribute("value");
    }
    this.setFieldValue(
      key,
      this.#toModel(
        this.#fields.find((f) => fieldId(f) === key),
        value,
      ),
    );
  };

  #attrIfDefined(value: unknown): unknown {
    return typeof value === "number" || typeof value === "string"
      ? value
      : nothing;
  }

  // --- row dialog --------------------------------------------------------------------------

  /** Fields for a row of a list whose field carries no row template (hand-written trees). */
  #fallbackItemNodes(field: StructFormField): any[] {
    const desc = (field as any).descriptor;
    const itemFields = desc?.items?.fields ?? desc?.items?.descriptor?.fields;
    if (itemFields) {
      return descriptorFieldNodes(itemFields as Record<string, any>);
    }
    const props = (field.widgetProps || {}) as Record<string, any>;
    const columns: any[] = Array.isArray(props.columns) ? props.columns : [];
    return columns
      .filter((col) => col.key !== "__actions")
      .map((col) => ({
        kind: "field",
        key: col.key,
        path: col.key,
        id: col.key,
        label: col.label || col.key,
        widget: col.widget || (col.type === "number" ? "number" : "text"),
        widgetProps: {},
        required: false,
        type: col.type,
      }));
  }

  /**
   * What the node says about editing a field. `disabled` and `readonly` come from the form tree
   * (already resolved against the current values); `widgetProps.disabled` stays honoured.
   *
   * @collidor/ui supports `readonly` on <ui-input> only (the textarea is native). Every other
   * component has `disabled` and nothing else, so a readonly field there is rendered disabled AND
   * `aria-readonly="true"`: the user can read it but cannot change it. Lists, tables and tags have
   * no such state at all, so a locked one simply offers no add / edit / delete.
   */
  #editState(field: StructFormField): {
    disabled: boolean;
    readonly: boolean;
    locked: boolean;
  } {
    const disabled = Boolean(
      field.disabled ||
      (field.widgetProps as Record<string, unknown> | undefined)?.disabled,
    );
    const readonly = Boolean(field.readonly);
    return { disabled, readonly, locked: disabled || readonly };
  }

  #openSubformDialog(field: StructFormField, index: number = -1) {
    if (!this.#controller) return;
    if (this.#editState(field).locked) return;
    const row = this.#controller.scoped(
      fieldId(field),
      index >= 0 ? index : undefined,
      {
        fallbackNodes: () => normalizeNodes(this.#fallbackItemNodes(field)),
      },
    );
    this.#dialog = { field, row };
    this.requestUpdate();
  }

  #closeSubformDialog(discard = true) {
    if (discard) this.#dialog?.row.discard();
    this.#dialog = null;
    this.requestUpdate();
  }

  #onSubformSubmit = (event: UIStructFormSubmitEvent) => {
    event.stopPropagation();
    if (!this.#dialog) return;
    // The row was already checked against the whole form; this writes it into the list.
    if (this.#dialog.row.commit()) {
      this.#closeSubformDialog(false);
      this.#syncFields();
    }
  };

  #removeTableRow = (fieldKey: string, rowIndex: number) => {
    this.#controller?.arrayRemove(fieldKey, rowIndex);
    this.#syncFields();
  };

  #onTagInputKeydown = (
    fieldKey: string,
    e: KeyboardEvent,
    maxTags?: number,
  ) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      const input = e.target as HTMLInputElement;
      const val = input.value.trim();
      if (val) {
        const value = this.#valueOf(fieldKey);
        const current = Array.isArray(value) ? [...(value as unknown[])] : [];
        if (
          !current.includes(val) &&
          (maxTags === undefined || current.length < maxTags)
        ) {
          current.push(val);
          this.setFieldValue(fieldKey, current);
        }
        input.value = "";
      }
    }
  };

  #removeTag = (fieldKey: string, tagIndex: number) => {
    const value = this.#valueOf(fieldKey);
    const current = Array.isArray(value) ? [...(value as unknown[])] : [];
    current.splice(tagIndex, 1);
    this.setFieldValue(fieldKey, current);
  };

  #handleButtonAction(action: unknown) {
    if (action === "submit") {
      this.submit();
    } else if (typeof action === "function") {
      try {
        action({ values: this.values });
      } catch (e) {
        console.error("Error executing form button action:", e);
      }
    }
  }

  #renderTableWidget(
    field: StructFormField,
    value: unknown,
    cell?: Record<string, string>,
  ) {
    const key = fieldId(field);
    const label = field.label || key;
    const props = (field.widgetProps || {}) as Record<string, unknown>;
    let columns = Array.isArray(props.columns)
      ? [...(props.columns as Array<Record<string, unknown>>)]
      : [];
    const cached = this.#dataSourceCache.get(key);
    const rows =
      cached?.items && cached.items.length > 0
        ? (cached.items as Array<Record<string, unknown>>)
        : Array.isArray(value)
          ? [...(value as Array<Record<string, unknown>>)]
          : [];

    // If columns not explicitly configured, infer from descriptor or first row
    if (columns.length === 0) {
      const desc = (field as any).descriptor;
      if (desc?.items?.fields) {
        columns = Object.entries(desc.items.fields).map(
          ([colK, colDesc]: [string, any]) => ({
            key: colK,
            label: colDesc.metadata?.label || colDesc.title || colK,
            type: colDesc.kind,
          }),
        );
      } else if (
        rows.length > 0 &&
        typeof rows[0] === "object" &&
        rows[0] !== null
      ) {
        columns = Object.keys(rows[0]).map((colK) => ({
          key: colK,
          label: colK,
          type: typeof (rows[0] as any)[colK] === "number" ? "number" : "text",
        }));
      }
    }

    // What is wrong with this list: its own error (a required list that is missing) and each
    // row's, so a refused submit always says where and why.
    const tableErrors = Object.entries(
      this.#controller?.getErrors() ?? {},
    ).flatMap(([path, messages]) => {
      if (path === key) return messages;
      const row = new RegExp(
        `^${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\[(\\d+)\\]`,
      ).exec(path);
      return row ? messages.map((m) => `Row ${Number(row[1]) + 1}: ${m}`) : [];
    });

    const locked = this.#editState(field).locked;
    // `allowAdd`, `allowRemove`, `addLabel`, `maxItems` and `minItems` shape what is offered
    const count = Array.isArray(value) ? value.length : 0;
    const { min: minItems, max: maxItems } = this.#itemBounds(field, props);
    const canAdd =
      !locked &&
      props.allowAdd !== false &&
      (maxItems === undefined || count < maxItems);
    const canRemove = props.allowRemove !== false && count > minItems;
    const aggregations = Array.isArray(props.aggregations)
      ? (props.aggregations as Array<{
          column: string;
          op: string;
          label?: string;
        }>)
      : [];

    // Build columns for <ui-table>, including action column with Edit & Delete triggers
    const tableColumns = [
      ...columns.map((col: any) => ({
        key: col.key,
        label: col.label || col.key,
        width: col.width,
        align: col.align || "left",
        sortable:
          col.sortable !== undefined
            ? Boolean(col.sortable)
            : props.sortable !== false,
        formatter:
          col.formatter ??
          (col.type === "array"
            ? (v: unknown) =>
                Array.isArray(v)
                  ? `${v.length} item${v.length === 1 ? "" : "s"}`
                  : ""
            : col.type === "struct"
              ? (v: unknown) =>
                  v && typeof v === "object"
                    ? Object.values(v)
                        .filter((x) => typeof x !== "object")
                        .join(", ")
                    : ""
              : undefined),
      })),
      ...(locked
        ? []
        : [
            {
              key: "__actions",
              label: "",
              width: "90px",
              align: "center" as const,
              sortable: false,
              formatter: (_val: unknown, _row: unknown, index: number) => {
                const container = document.createElement("div");
                container.style.display = "inline-flex";
                container.style.alignItems = "center";
                container.style.justifyContent = "center";
                container.style.gap = "6px";

                const editBtn = document.createElement("button");
                editBtn.type = "button";
                editBtn.className = "btn-action-edit";
                editBtn.title = "Edit Entry";
                editBtn.textContent = "✎ Edit";
                editBtn.style.padding = "2px 8px";
                editBtn.style.fontSize = "0.75rem";
                editBtn.style.cursor = "pointer";
                editBtn.style.background =
                  "var(--ui-color-surface-hover, oklch(0.26 0.025 260))";
                editBtn.style.border =
                  "1px solid var(--ui-color-border-subtle, oklch(0.35 0.03 260 / 0.7))";
                editBtn.style.borderRadius = "var(--ui-radius-sm, 0.146em)";
                editBtn.style.color =
                  "var(--ui-color-text, oklch(0.96 0.01 260))";
                editBtn.onclick = (e) => {
                  e.stopPropagation();
                  this.#openSubformDialog(field, index);
                };

                const delBtn = document.createElement("button");
                delBtn.type = "button";
                delBtn.className = "btn-action-del";
                delBtn.title = "Delete Entry";
                delBtn.setAttribute("aria-label", `Delete row ${index + 1}`);
                delBtn.textContent = "✕";
                delBtn.style.padding = "2px 6px";
                delBtn.style.fontSize = "0.75rem";
                delBtn.style.cursor = "pointer";
                delBtn.style.background = "transparent";
                delBtn.style.border = "none";
                delBtn.style.color =
                  "var(--ui-color-danger, oklch(0.65 0.22 25))";
                delBtn.onclick = (e) => {
                  e.stopPropagation();
                  this.#removeTableRow(key, index);
                };

                container.appendChild(editBtn);
                if (canRemove) container.appendChild(delBtn);
                return container;
              },
            },
          ]),
    ];

    return html`
      <div
        class="form-table-wrapper ${tableErrors.length ? "invalid" : ""}"
        tabindex=${tableErrors.length ? "-1" : nothing}
        aria-invalid=${tableErrors.length ? "true" : nothing}
        aria-disabled=${this.#editState(field).disabled ? "true" : nothing}
        aria-readonly=${this.#editState(field).readonly ? "true" : nothing}
        style=${cell ? styleMap(cell) : nothing}
      >
        <div class="form-table-header-row">
          <div class="form-table-title-group">
            <span class="form-table-title">${label}</span>
            ${field.required ? html`<span class="required-star" aria-hidden="true">*</span>` : nothing}
            ${
              field.description
                ? html`<span class="form-table-desc"
                    >${field.description}</span
                  >`
                : nothing
            }
            ${
              field.helpText
                ? html`<span class="form-table-desc form-table-help"
                    >${field.helpText}</span
                  >`
                : nothing
            }
          </div>
          ${
            canAdd
              ? html`<div class="form-table-top-actions">
                  <ui-button
                    size="sm"
                    variant="secondary"
                    class="btn-table-add"
                    @click=${() => this.#openSubformDialog(field)}
                  >
                    ${typeof props.addLabel === "string" ? props.addLabel : `+ Add ${label || "Item"}`}
                  </ui-button>
                </div>`
              : nothing
          }
        </div>

        <ui-table
          .columns=${tableColumns}
          .data=${rows}
          .virtual=${this.#virtualOf(field, props)}
          ?remote=${Boolean(field.dataSource || props.remote)}
          ?loading=${Boolean(cached?.loading || props.loading)}
          .total=${cached?.total ?? (props.total as number | undefined)}
          bordered
          hoverable
          compact
          empty-text="No items added yet. Click '+ Add' to create an entry."
          @ui-page-request=${(e: UITablePageRequestEvent) => this.#onFieldGetPage(key, field, e.detail)}
          @ui-row-click=${(e: UITableRowClickEvent) => {
            if (!locked) this.#openSubformDialog(field, e.detail.index);
          }}
        ></ui-table>

        ${
          tableErrors.length > 0
            ? html`<ul class="table-errors" role="alert">
                ${tableErrors.map((message) => html`<li>${message}</li>`)}
              </ul>`
            : nothing
        }
        ${
          aggregations.length > 0
            ? html`
                <div class="table-foot-aggregations">
                  <div class="aggregations-list">
                    ${aggregations.map((agg) => {
                      const nums = rows.map(
                        (r) => Number((r as any)?.[agg.column]) || 0,
                      );
                      let valStr = "0";
                      if (agg.op === "sum") {
                        valStr = String(nums.reduce((a, b) => a + b, 0));
                      } else if (agg.op === "avg") {
                        valStr = nums.length
                          ? (
                              nums.reduce((a, b) => a + b, 0) / nums.length
                            ).toFixed(2)
                          : "0";
                      } else if (agg.op === "count") {
                        valStr = String(rows.length);
                      } else if (agg.op === "min") {
                        valStr = nums.length ? String(Math.min(...nums)) : "0";
                      } else if (agg.op === "max") {
                        valStr = nums.length ? String(Math.max(...nums)) : "0";
                      }
                      return html`
                        <span class="aggregation-badge">
                          <strong>${agg.label || agg.column}:</strong> ${valStr}
                        </span>
                      `;
                    })}
                  </div>
                </div>
              `
            : nothing
        }
      </div>
    `;
  }

  /** `minItems` / `maxItems` of a list: the widget config first, else the schema's own bounds. */
  #itemBounds(
    field: StructFormField,
    props: Record<string, unknown>,
  ): { min: number; max: number | undefined } {
    const descriptor = (field as any).descriptor as
      { minItems?: number; maxItems?: number } | undefined;
    const min =
      typeof props.minItems === "number"
        ? props.minItems
        : descriptor?.minItems;
    const max =
      typeof props.maxItems === "number"
        ? props.maxItems
        : descriptor?.maxItems;
    return { min: min ?? 0, max };
  }

  // --- records (key / value editor) ---------------------------------------------------------
  //
  // A record is edited as rows of (key, value). The rows are a draft: a row with an empty or
  // duplicate key, or a value that is not valid JSON, is marked and NOT written; the form keeps the
  // last record that was fine. Every valid change writes the WHOLE record with one setFieldValue,
  // so no path is ever built from a key (keys may contain '.' or '[').

  #kvStates = new Map<
    string,
    { last: Record<string, unknown> | undefined; rows: KvRow[] }
  >();
  #kvSeq = 0;

  #kvKind(kind: unknown): "string" | "number" | "boolean" | "json" {
    return kind === "string" || kind === "number" || kind === "boolean"
      ? kind
      : "json";
  }

  #kvNewRow(
    key: string,
    value: unknown,
    kind: "string" | "number" | "boolean" | "json",
  ): KvRow {
    const text =
      kind === "json"
        ? value === undefined
          ? ""
          : (JSON.stringify(value) ?? "")
        : "";
    return {
      id: ++this.#kvSeq,
      key,
      value,
      text,
      touched: false,
      jsonInvalid: false,
    };
  }

  #kvState(
    base: string,
    record: unknown,
    kind: "string" | "number" | "boolean" | "json",
  ) {
    const current =
      record && typeof record === "object" && !Array.isArray(record)
        ? (record as Record<string, unknown>)
        : undefined;
    let state = this.#kvStates.get(base);
    // what the form holds is the truth: a draft is kept only while the form still has the record
    // it was last in step with
    if (!state || !sameValue(state.last, current)) {
      state = {
        last: current,
        rows: Object.entries(current ?? {}).map(([k, v]) =>
          this.#kvNewRow(k, v, kind),
        ),
      };
      this.#kvStates.set(base, state);
    }
    return state;
  }

  #kvCommit(
    base: string,
    state: { last: Record<string, unknown> | undefined; rows: KvRow[] },
  ): void {
    const seen = new Set<string>();
    let ok = true;
    for (const row of state.rows) {
      row.message = undefined;
      if (row.key === "") {
        if (row.touched) row.message = "Key is required";
        ok = false;
      } else if (seen.has(row.key)) {
        row.message = "Duplicate key";
        ok = false;
      } else seen.add(row.key);
      if (row.jsonInvalid) {
        row.message ??= "Not valid JSON";
        ok = false;
      }
    }
    if (ok) {
      const record = Object.fromEntries(
        state.rows.map((row) => [row.key, row.value]),
      );
      state.last = record;
      this.setFieldValue(base, record);
    }
    this.requestUpdate();
  }

  #kvEdit(
    base: string,
    state: { last: Record<string, unknown> | undefined; rows: KvRow[] },
    row: KvRow,
    change: Partial<KvRow>,
  ): void {
    Object.assign(row, change, { touched: true });
    this.#kvCommit(base, state);
  }

  /**
   * The rows of one record, at `base` (the path of the record in the form's values).
   * `label` names the controls for assistive technology.
   */
  #renderKeyValueEditor(
    field: StructFormField,
    base: string,
    record: unknown,
    kind: unknown,
    label: string,
  ) {
    const valueKind = this.#kvKind(kind);
    const props = field.widgetProps || {};
    const { disabled, readonly, locked } = this.#editState(field);
    const state = this.#kvState(base, record, valueKind);
    this.#placedRecords.add(base);
    const errors = this.#controller?.getErrors() ?? {};
    const keyPlaceholder =
      typeof props.keyPlaceholder === "string" ? props.keyPlaceholder : "Key";
    const valuePlaceholder =
      typeof props.valuePlaceholder === "string"
        ? props.valuePlaceholder
        : valueKind === "json"
          ? "JSON value"
          : "Value";
    const mutate = (row: KvRow, change: Partial<KvRow>) =>
      this.#kvEdit(base, state, row, change);

    const valueEditor = (row: KvRow, i: number) => {
      const name = `${label} value ${i + 1}`;
      if (valueKind === "number") {
        return html`<ui-number-input
          class="kv-value"
          label=${name}
          .value=${Number(row.value ?? 0)}
          ?disabled=${locked}
          aria-readonly=${readonly ? "true" : nothing}
          @ui-input=${(e: CustomEvent<{ value: number }>) => {
            e.stopPropagation();
            if (
              typeof e.detail.value === "number" &&
              !Number.isNaN(e.detail.value)
            )
              mutate(row, { value: e.detail.value });
          }}
          @ui-change=${(e: Event) => e.stopPropagation()}
        ></ui-number-input>`;
      }
      if (valueKind === "boolean") {
        return html`<ui-switch
          class="kv-value"
          aria-label=${name}
          ?checked=${row.value === true}
          ?disabled=${locked}
          aria-readonly=${readonly ? "true" : nothing}
          @ui-change=${(e: CustomEvent<{ checked: boolean }>) => {
            e.stopPropagation();
            mutate(row, { value: Boolean(e.detail.checked) });
          }}
        ></ui-switch>`;
      }
      const json = valueKind === "json";
      return html`<ui-input
        class="kv-value"
        label=${name}
        placeholder=${valuePlaceholder}
        .value=${json ? row.text : String(row.value ?? "")}
        ?invalid=${row.jsonInvalid}
        ?disabled=${disabled}
        ?readonly=${readonly}
        @ui-input=${(e: CustomEvent<{ value: string }>) => {
          e.stopPropagation();
          const text = String(e.detail.value ?? "");
          if (!json) return mutate(row, { value: text });
          try {
            mutate(row, { text, value: JSON.parse(text), jsonInvalid: false });
          } catch {
            mutate(row, { text, jsonInvalid: true });
          }
        }}
        @ui-change=${(e: Event) => e.stopPropagation()}
      ></ui-input>`;
    };

    return html`<div class="form-keyvalue" data-kv=${base}>
      ${repeat(
        state.rows,
        (row) => row.id,
        (row, i) => {
          // what validation said about this entry (its path ends with the key, whatever the key holds)
          const issue = errors[`${base}.${row.key}`]?.[0];
          const message = row.message ?? issue;
          return html`<div class="kv-row" data-kv-row=${i}>
            <ui-input
              class="kv-key"
              label=${`${label} key ${i + 1}`}
              placeholder=${keyPlaceholder}
              .value=${row.key}
              ?invalid=${Boolean(message) && (row.message === "Key is required" || row.message === "Duplicate key")}
              ?disabled=${disabled}
              ?readonly=${readonly}
              @ui-input=${(e: CustomEvent<{ value: string }>) => {
                e.stopPropagation();
                mutate(row, { key: String(e.detail.value ?? "") });
              }}
              @ui-change=${(e: Event) => e.stopPropagation()}
            ></ui-input>
            ${valueEditor(row, i)}
            ${
              locked
                ? nothing
                : html`<button
                    type="button"
                    class="kv-remove"
                    title="Remove entry"
                    aria-label=${`Remove ${label} entry ${i + 1}`}
                    @click=${() => {
                      state.rows.splice(i, 1);
                      this.#kvCommit(base, state);
                    }}
                  >
                    ✕
                  </button>`
            }
            ${message ? html`<div class="kv-row-message" role="alert">${message}</div>` : nothing}
          </div>`;
        },
      )}
      ${
        locked
          ? nothing
          : html`<div>
              <ui-button
                size="sm"
                variant="secondary"
                class="kv-add"
                @click=${() => {
                  state.rows.push(
                    this.#kvNewRow(
                      "",
                      valueKind === "number"
                        ? 0
                        : valueKind === "boolean"
                          ? false
                          : valueKind === "string"
                            ? ""
                            : undefined,
                      valueKind,
                    ),
                  );
                  this.requestUpdate();
                }}
              >
                ${typeof props.addLabel === "string" ? props.addLabel : "Add entry"}
              </ui-button>
            </div>`
      }
    </div>`;
  }

  #renderKeyValueWidget(
    field: StructFormField,
    value: unknown,
    props: Record<string, unknown>,
  ) {
    const key = fieldId(field);
    const own = this.#errorOf(key);
    return html`${own ? html`<div class="error-text kv-field-error" role="alert">${own}</div>` : nothing}
    ${this.#renderKeyValueEditor(field, key, value, props.valueKind, field.label || field.key)}`;
  }

  /** A list whose rows are records: each row is edited inline, as a card holding a key / value editor. */
  #renderRecordList(
    field: StructFormField,
    value: unknown,
    props: Record<string, unknown>,
  ) {
    const key = fieldId(field);
    const items = Array.isArray(value) ? value : [];
    const { locked } = this.#editState(field);
    const { min, max } = this.#itemBounds(field, props);
    const canAdd =
      !locked &&
      props.allowAdd !== false &&
      (max === undefined || items.length < max);
    const canRemove =
      !locked && props.allowRemove !== false && items.length > min;
    const label = field.label || field.key;
    const kind = (
      field.item?.widgetProps as Record<string, unknown> | undefined
    )?.valueKind;
    this.#placedRecords.add(key);
    return html`<div class="form-record-list" data-kv-list=${key}>
      ${items.map(
        (item, i) =>
          html`<div class="form-record-card" data-row=${i}>
            <div class="form-record-head">
              <span>${label} ${i + 1}</span>
              ${
                canRemove
                  ? html`<button
                      type="button"
                      class="btn-record-remove"
                      title="Remove"
                      aria-label=${`Remove ${label} ${i + 1}`}
                      @click=${() => {
                        for (let j = i; j < items.length; j++) {
                          this.#kvStates.delete(`${key}[${j}]`);
                        }
                        this.setFieldValue(
                          key,
                          items.filter((_, j) => j !== i),
                        );
                      }}
                    >
                      ✕
                    </button>`
                  : nothing
              }
            </div>
            ${this.#renderKeyValueEditor(field, `${key}[${i}]`, item, kind, `${label} ${i + 1}`)}
          </div>`,
      )}
      ${
        canAdd
          ? html`<div>
              <ui-button
                size="sm"
                variant="secondary"
                class="btn-record-add"
                @click=${() => this.setFieldValue(key, [...items, {}])}
              >
                ${typeof props.addLabel === "string" ? props.addLabel : `+ Add ${label}`}
              </ui-button>
            </div>`
          : nothing
      }
    </div>`;
  }

  /**
   * The virtual-scroll setting for a table, list or combobox, as the UI components take it: `false`,
   * `true`, or a config object. It has to be set as a property: as an attribute these components
   * parse it as JSON, get nothing, and fail.
   */
  #virtualOf(
    field: StructFormField,
    props: Record<string, unknown>,
  ): boolean | Record<string, unknown> {
    const config = field.virtual ?? props.virtual;
    if (config === undefined || config === null || config === false)
      return false;
    if (typeof config === "object")
      return (config as { enabled?: boolean }).enabled === false
        ? false
        : (config as Record<string, unknown>);
    return Boolean(config);
  }

  #renderTagsWidget(field: StructFormField, value: unknown) {
    const key = fieldId(field);
    const tags = Array.isArray(value) ? [...value].map(String) : [];
    const props = field.widgetProps || {};
    const { disabled, readonly, locked } = this.#editState(field);
    // `maxTags` caps the chips; `creatable: false` means tags cannot be typed in (only removed).
    const maxTags =
      typeof props.maxTags === "number" && props.maxTags > 0
        ? props.maxTags
        : undefined;
    const full = maxTags !== undefined && tags.length >= maxTags;
    const canType =
      !(readonly && !disabled) && !full && props.creatable !== false;

    return html`
      <div class="form-tags-wrapper">
        <div
          class="tags-container ${this.#errorOf(key) ? "invalid" : ""}"
          aria-disabled=${disabled ? "true" : nothing}
          aria-readonly=${readonly ? "true" : nothing}
        >
          ${tags.map(
            (tag, tagIndex) => html`
              <span class="tag-chip">
                <span class="tag-text">${tag}</span>
                ${
                  locked
                    ? nothing
                    : html`<button
                        type="button"
                        class="tag-del-btn"
                        title="Remove tag"
                        aria-label=${`Remove ${tag}`}
                        @click=${() => this.#removeTag(key, tagIndex)}
                      >
                        ✕
                      </button>`
                }
              </span>
            `,
          )}
          ${
            canType
              ? html`<input
                  type="text"
                  class="tag-input"
                  placeholder=${field.placeholder || (props.placeholder as string) || "Add tag + Enter..."}
                  ?disabled=${disabled}
                  @keydown=${(e: KeyboardEvent) => this.#onTagInputKeydown(key, e, maxTags)}
                />`
              : nothing
          }
        </div>
      </div>
    `;
  }

  #resolveFieldOptions(
    field: StructFormField,
    props: Record<string, unknown>,
  ): Array<{ value: string | number; label: string; description?: string }> {
    const cached = this.#dataSourceCache.get(fieldId(field));
    if (
      cached?.items &&
      Array.isArray(cached.items) &&
      cached.items.length > 0
    ) {
      return cached.items as any[];
    }
    // The node's own options follow the other fields (cascading choices). An empty list is an
    // answer too ("no cities for this country"), so it must not fall back to static props.
    if (Array.isArray(field.options)) {
      return field.options;
    }
    if (Array.isArray(props.options) && props.options.length > 0) {
      return props.options as any[];
    }
    const descriptor = (field as any).descriptor;
    if (descriptor?.kind === "enum" && Array.isArray(descriptor.values)) {
      return descriptor.values.map((v: any) => ({
        value: String(v),
        label: descriptor.labels?.[String(v)] || String(v),
      }));
    }
    return [];
  }

  #renderSliderWidget(
    field: StructFormField,
    valStr: string,
    props: Record<string, unknown>,
  ) {
    const { locked, readonly } = this.#editState(field);
    const min = typeof props.min === "number" ? props.min : 0;
    const max = typeof props.max === "number" ? props.max : 100;
    const step = typeof props.step === "number" ? props.step : 1;
    const currentValue = valStr || String(min);
    return html`<ui-slider
      data-key=${fieldId(field)}
      label=${field.label || field.key}
      min=${min}
      max=${max}
      step=${step}
      value=${live(currentValue)}
      ?disabled=${locked}
      ?show-value=${Boolean(props.showValue)}
      aria-readonly=${readonly ? "true" : nothing}
    ></ui-slider>`;
  }

  #renderNumberWidget(
    field: StructFormField,
    valStr: string,
    props: Record<string, unknown>,
  ) {
    const currentValue = valStr !== "" ? valStr : nothing;
    const { locked, readonly } = this.#editState(field);
    return html`<ui-number-input
      data-key=${fieldId(field)}
      label=${field.label || field.key}
      min=${this.#attrIfDefined(props.min)}
      max=${this.#attrIfDefined(props.max)}
      step=${this.#attrIfDefined(props.step)}
      value=${live(currentValue)}
      ?invalid=${Boolean(this.#errorOf(fieldId(field)))}
      ?disabled=${locked}
      aria-readonly=${readonly ? "true" : nothing}
      ?required=${Boolean(field.required)}
    ></ui-number-input>`;
  }

  #renderSwitchWidget(
    field: StructFormField,
    value: unknown,
    _props: Record<string, unknown>,
  ) {
    const { locked, readonly } = this.#editState(field);
    return html`<ui-switch
      data-key=${fieldId(field)}
      ?checked=${Boolean(value)}
      ?disabled=${locked}
      aria-readonly=${readonly ? "true" : nothing}
      >${field.label || field.key}</ui-switch
    >`;
  }

  #renderComboboxWidget(
    field: StructFormField,
    value: unknown,
    props: Record<string, unknown>,
    forceMultiple = false,
  ) {
    const key = fieldId(field);
    const cached = this.#dataSourceCache.get(key);
    const options = this.#resolveFieldOptions(field, props);
    const virtualConfig = this.#virtualOf(field, props);
    const isRemote = Boolean(field.dataSource || props.remote);
    const isLoading = Boolean(cached?.loading || props.loading);
    const totalCount = cached?.total ?? (props.total as number | undefined);
    const { locked, readonly } = this.#editState(field);
    const multiple = forceMultiple || Boolean(props.multiple);

    return html`<ui-combobox
      data-key=${key}
      label=${field.label || key}
      .value=${multiple ? (Array.isArray(value) ? value : []) : (value ?? "")}
      .options=${options}
      .placeholder=${field.placeholder || (props.placeholder as string) || "Select or search..."}
      .virtual=${virtualConfig}
      ?remote=${isRemote}
      ?loading=${isLoading}
      .total=${totalCount}
      .page=${cached?.page || 1}
      ?disabled=${locked}
      aria-readonly=${readonly ? "true" : nothing}
      ?required=${Boolean(field.required)}
      ?invalid=${Boolean(this.#errorOf(key))}
      ?multiple=${multiple}
      searchable=${props.searchable === false ? "false" : nothing}
      ?creatable=${Boolean(props.creatable || (field as any).descriptor?.metadata?.creatable)}
      @ui-change=${(e: UIComboboxChangeEvent) => {
        e.stopPropagation();
        this.setFieldValue(key, e.detail.value);
      }}
      @ui-page-request=${(e: UIComboboxPageRequestEvent) => this.#onFieldGetPage(key, field, e.detail)}
    ></ui-combobox>`;
  }

  #renderSelectWidget(
    field: StructFormField,
    valStr: string,
    props: Record<string, unknown>,
  ) {
    const key = fieldId(field);
    const cached = this.#dataSourceCache.get(key);
    const options = this.#resolveFieldOptions(field, props);
    const { locked, readonly } = this.#editState(field);

    return html`<ui-select
      data-key=${key}
      label=${field.label || key}
      value=${live(valStr)}
      placeholder=${field.placeholder ?? (typeof props.placeholder === "string" ? props.placeholder : nothing)}
      .options=${options}
      ?invalid=${Boolean(this.#errorOf(key))}
      ?disabled=${locked || Boolean(cached?.loading)}
      aria-readonly=${readonly ? "true" : nothing}
      ?loading=${Boolean(cached?.loading || props.loading)}
      ?required=${Boolean(field.required)}
    >
      ${options.map(
        (option) =>
          html`<option value=${String(option.value)}>
            ${option.label ?? option.value}
          </option>`,
      )}
    </ui-select>`;
  }

  /** Title of an item in an editable list: `{key}` template, a property name, else the first text. */
  #itemTitle(spec: unknown, item: unknown, index: number): string {
    const record = (
      item && typeof item === "object" ? item : { value: item }
    ) as Record<string, unknown>;
    const text = (v: unknown) =>
      v === undefined || v === null ? "" : String(v);
    if (typeof spec === "string" && spec.includes("{")) {
      return spec.replace(/\{([^}]+)\}/g, (_, k: string) =>
        text(record[k.trim()]),
      );
    }
    if (typeof spec === "string" && spec in record) return text(record[spec]);
    const first = Object.values(record).find(
      (v) => typeof v === "string" || typeof v === "number",
    );
    return first !== undefined ? String(first) : `Item ${index + 1}`;
  }

  #renderListWidget(
    field: StructFormField,
    value: unknown,
    props: Record<string, unknown>,
    widget: string,
  ) {
    if (field.item?.widget === "keyvalue" || field.item?.type === "record") {
      return this.#renderRecordList(field, value, props);
    }
    const key = fieldId(field);
    const cached = this.#dataSourceCache.get(key);
    const items =
      cached?.items && cached.items.length > 0
        ? cached.items
        : Array.isArray(value)
          ? value
          : [];
    const isRemote = Boolean(field.dataSource || props.remote);
    const isLoading = Boolean(cached?.loading || props.loading);
    const { disabled, readonly, locked } = this.#editState(field);

    // A list of rows is edited like a table: add / edit / delete through the row dialog.
    // `allowAdd`, `allowRemove`, `maxItems` and `minItems` decide which of them are offered.
    const editable =
      !locked &&
      !isRemote &&
      Boolean(
        field.item?.children?.length ||
        (field as any).resolveItem ||
        this.#fallbackItemNodes(field).length,
      );
    const count = Array.isArray(value) ? value.length : 0;
    const { min, max } = this.#itemBounds(field, props);
    const canAdd =
      editable &&
      props.allowAdd !== false &&
      (max === undefined || count < max);
    const canRemove = editable && props.allowRemove !== false && count > min;
    const label = field.label || field.key;
    const renderItem = editable
      ? (item: unknown, index: number) => {
          const row = document.createElement("div");
          row.className = "form-list-item";
          row.style.cssText =
            "display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%";
          const text = document.createElement("div");
          const title = document.createElement("div");
          title.className = "form-list-item-title";
          title.textContent = this.#itemTitle(props.itemTitle, item, index);
          text.append(title);
          if (typeof props.itemSubtitle === "string") {
            const sub = document.createElement("div");
            sub.className = "form-list-item-subtitle";
            sub.style.cssText = "font-size:0.75rem;opacity:0.7";
            sub.textContent = this.#itemTitle(props.itemSubtitle, item, index);
            text.append(sub);
          }
          const actions = document.createElement("div");
          actions.style.cssText = "display:inline-flex;gap:6px";
          const edit = document.createElement("button");
          edit.type = "button";
          edit.className = "btn-action-edit";
          edit.textContent = "✎ Edit";
          edit.style.cssText =
            "padding:2px 8px;font-size:0.75rem;cursor:pointer";
          edit.onclick = (e) => {
            e.stopPropagation();
            this.#openSubformDialog(field, index);
          };
          actions.append(edit);
          if (canRemove) {
            const del = document.createElement("button");
            del.type = "button";
            del.className = "btn-action-del";
            del.title = "Delete Entry";
            del.setAttribute("aria-label", `Delete item ${index + 1}`);
            del.textContent = "✕";
            del.style.cssText =
              "padding:2px 6px;font-size:0.75rem;cursor:pointer;background:transparent;border:none;color:var(--ui-color-danger, oklch(0.65 0.22 25))";
            del.onclick = (e) => {
              e.stopPropagation();
              this.#removeTableRow(key, index);
            };
            actions.append(del);
          }
          row.append(text, actions);
          return row;
        }
      : null;

    return html`<div class="form-list-wrapper">
      <ui-list
        data-key=${key}
        aria-disabled=${disabled ? "true" : nothing}
        aria-readonly=${readonly ? "true" : nothing}
        ?inert=${disabled}
        layout=${widget === "cards" ? "auto-fit" : nothing}
        .renderItem=${renderItem}
        .data=${items}
        .virtual=${this.#virtualOf(field, props)}
        ?remote=${isRemote}
        ?loading=${isLoading}
        .total=${cached?.total}
        @ui-item-click=${(e: CustomEvent<{ index: number }>) => {
          e.stopPropagation();
          if (editable) this.#openSubformDialog(field, e.detail.index);
        }}
        @ui-page-request=${(e: UIListPageRequestEvent) => this.#onFieldGetPage(key, field, e.detail)}
      ></ui-list>
      ${
        canAdd
          ? html`<div>
              <ui-button
                size="sm"
                variant="secondary"
                class="btn-list-add"
                @click=${() => this.#openSubformDialog(field)}
              >
                ${typeof props.addLabel === "string" ? props.addLabel : `+ Add ${label}`}
              </ui-button>
            </div>`
          : nothing
      }
    </div>`;
  }

  #renderTextareaWidget(
    field: StructFormField,
    valStr: string,
    props: Record<string, unknown>,
    code = false,
  ) {
    const isInvalid = Boolean(this.#errorOf(fieldId(field)));
    const placeholder =
      field.placeholder || (props.placeholder as string) || "";
    const rows = Number(props.rows) > 0 ? Number(props.rows) : code ? 8 : 3;
    return html`<textarea
      class="form-textarea ${code ? "form-code" : ""} ${isInvalid ? "invalid" : ""}"
      data-key=${fieldId(field)}
      rows=${rows}
      cols=${Number(props.cols) > 0 ? Number(props.cols) : nothing}
      spellcheck=${code ? "false" : nothing}
      data-language=${code && typeof props.language === "string" ? props.language : nothing}
      placeholder=${placeholder}
      aria-label=${field.label || field.key}
      ?disabled=${this.#editState(field).disabled}
      ?readonly=${this.#editState(field).readonly}
      ?required=${Boolean(field.required)}
      aria-invalid=${isInvalid ? "true" : nothing}
      .value=${live(valStr)}
      @input=${(e: Event) => this.setFieldValue(fieldId(field), (e.target as HTMLTextAreaElement).value)}
    ></textarea>`;
  }

  /** The real `<input type>` for a text-like widget; anything unknown is plain text. */
  #inputType(field: StructFormField, widget: string): string {
    if (widget === "password") return "password";
    if (widget === "date") return "date";
    if (widget === "datetime") return "datetime-local";
    if (widget === "color") return "color";
    const props = field.widgetProps ?? {};
    const wanted = props.inputType ?? props.type;
    return typeof wanted === "string" && TEXT_INPUT_TYPES.includes(wanted)
      ? wanted
      : "text";
  }

  #renderInputWidget(
    field: StructFormField,
    valStr: string,
    props: Record<string, unknown>,
    widget = "text",
  ) {
    const { disabled, readonly } = this.#editState(field);
    const type = this.#inputType(field, widget);
    // a colour picker has no readonly mode: it is disabled instead
    const noReadonly = type === "color";
    return html`<ui-input
      data-key=${fieldId(field)}
      label=${field.label || field.key}
      value=${live(valStr)}
      placeholder=${field.placeholder || (props.placeholder as string) || ""}
      type=${type}
      ?invalid=${Boolean(this.#errorOf(fieldId(field)))}
      ?disabled=${disabled || (noReadonly && readonly)}
      ?readonly=${readonly && !noReadonly}
      aria-readonly=${readonly && noReadonly ? "true" : nothing}
      ?required=${Boolean(field.required)}
    ></ui-input>`;
  }

  #renderCheckboxWidget(field: StructFormField, value: unknown) {
    const key = fieldId(field);
    const { locked, readonly } = this.#editState(field);
    const invalid = Boolean(this.#errorOf(key));
    return html`<label class="form-check">
      <input
        type="checkbox"
        data-key=${key}
        .checked=${Boolean(value)}
        ?disabled=${locked}
        ?required=${Boolean(field.required)}
        aria-readonly=${readonly ? "true" : nothing}
        aria-invalid=${invalid ? "true" : nothing}
        @change=${(e: Event) => this.setFieldValue(key, (e.target as HTMLInputElement).checked)}
      />
      <span class="form-check-label"
        >${field.label || field.key}${field.required ? html`<span class="required-star" aria-hidden="true"> *</span>` : nothing}</span
      >
    </label>`;
  }

  #renderRadioWidget(
    field: StructFormField,
    value: unknown,
    props: Record<string, unknown>,
  ) {
    const key = fieldId(field);
    const { locked, readonly } = this.#editState(field);
    const invalid = Boolean(this.#errorOf(key));
    const options = this.#resolveFieldOptions(field, props);
    return html`<fieldset
      class="form-radio-group ${props.orientation === "horizontal" ? "horizontal" : ""} ${invalid ? "invalid" : ""}"
      role="radiogroup"
      data-key=${key}
      aria-label=${field.label || field.key}
      aria-required=${field.required ? "true" : nothing}
      aria-readonly=${readonly ? "true" : nothing}
      aria-invalid=${invalid ? "true" : nothing}
      ?disabled=${locked}
    >
      ${options.map(
        (option) =>
          html`<label class="form-radio">
            <input
              type="radio"
              name=${key}
              value=${String(option.value)}
              .checked=${value !== undefined && value !== null && String(value) === String(option.value)}
              @change=${() => this.setFieldValue(key, option.value)}
            />
            <span>${option.label ?? option.value}</span>
          </label>`,
      )}
    </fieldset>`;
  }

  #renderFileWidget(
    field: StructFormField,
    value: unknown,
    props: Record<string, unknown>,
  ) {
    const key = fieldId(field);
    const { locked, readonly } = this.#editState(field);
    const has = typeof value === "string" && value !== "";
    const name =
      this.#fileNames.get(key) ??
      (has ? (/^data:([^;,]+)/.exec(value as string)?.[1] ?? "file") : "");
    return html`<div class="form-file">
      <input
        type="file"
        data-key=${key}
        accept=${typeof props.accept === "string" ? props.accept : nothing}
        ?disabled=${locked}
        ?required=${Boolean(field.required) && !has}
        aria-readonly=${readonly ? "true" : nothing}
        aria-invalid=${this.#errorOf(key) ? "true" : nothing}
        @change=${(e: Event) => this.#onFileChosen(key, e.target as HTMLInputElement)}
      />
      ${
        has
          ? html`<span class="form-file-name">${name}</span> ${
                locked
                  ? nothing
                  : html`<button
                      type="button"
                      class="form-file-clear"
                      @click=${(e: Event) => {
                        const input = (e.target as HTMLElement)
                          .closest(".form-file")
                          ?.querySelector("input");
                        if (input) input.value = "";
                        this.#fileNames.delete(key);
                        this.setFieldValue(key, undefined);
                      }}
                    >
                      Clear
                    </button>`
              }`
          : nothing
      }
    </div>`;
  }

  /** Display names of the files chosen in this session (a data URL does not carry one). */
  #fileNames = new Map<string, string>();

  #onFileChosen(key: string, input: HTMLInputElement): void {
    const file = input.files?.[0];
    if (!file) {
      this.#fileNames.delete(key);
      this.setFieldValue(key, undefined);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      this.#fileNames.set(key, file.name);
      this.setFieldValue(key, String(reader.result));
    };
    reader.readAsDataURL(file);
  }

  #widgetKind(field: StructFormField): string {
    return field.collectionView?.mode === "combobox"
      ? "combobox"
      : field.widget || "text";
  }

  /** What an `<input type=date|datetime-local>` shows for a form value (a Date, or a string). */
  #toDateInput(value: unknown, withTime: boolean): string {
    if (value === undefined || value === null || value === "") return "";
    const date = value instanceof Date ? value : new Date(String(value));
    const text = String(value);
    if (!(value instanceof Date)) {
      if (!withTime && /^\d{4}-\d{2}-\d{2}/.test(text))
        return text.slice(0, 10);
      if (
        withTime &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text) &&
        !/(Z|[+-]\d{2}:?\d{2})$/.test(text)
      )
        return text.slice(0, 16);
    }
    if (Number.isNaN(date.getTime())) return "";
    if (!withTime) return date.toISOString().slice(0, 10); // date-only values round-trip through UTC
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  /**
   * What the form should hold for what a widget reported: numbers stay numbers, `s.date()` fields
   * get a Date back (a string would fail validation), date-like strings stay strings.
   */
  #toModel(field: StructFormField | undefined, raw: unknown): unknown {
    if (!field || typeof raw !== "string") return raw;
    const widget = this.#widgetKind(field);
    if (
      widget === "number" ||
      widget === "stepper" ||
      widget === "slider" ||
      widget === "range"
    ) {
      if (raw.trim() === "") return undefined;
      const n = Number(raw);
      return Number.isNaN(n) ? raw : n;
    }
    if (widget === "date" || widget === "datetime") {
      if (field.type === "date") {
        if (raw === "") return undefined;
        const d = new Date(raw);
        return Number.isNaN(d.getTime()) ? raw : d;
      }
    }
    return raw;
  }

  static #VALID_TAG = /^[a-z][a-z0-9._-]*-[a-z0-9._-]*$/;

  #hasComponent(name: unknown): name is string {
    return (
      typeof name === "string" &&
      Boolean(this.components) &&
      Object.prototype.hasOwnProperty.call(this.components, name)
    );
  }

  #resolveComponent(
    widget: string,
    props: Record<string, unknown>,
  ): StructFormComponent | undefined {
    if (!this.components) return undefined;
    if (this.#hasComponent(props.as)) return this.components[props.as];
    if (widget === "custom" && this.#hasComponent(props.name)) {
      return this.components[props.name];
    }
    if (this.#hasComponent(widget)) return this.components[widget];
    return undefined;
  }

  #renderCustomComponent(
    component: StructFormComponent,
    field: StructFormField,
    value: unknown,
    props: Record<string, unknown>,
  ): TemplateResult | typeof nothing {
    const key = fieldId(field);
    const { disabled, readonly } = this.#editState(field);
    const error =
      this.#errorOf(key) ||
      (field.path ? this.#errorOf(field.path) : undefined);
    const cached = this.#dataSourceCache.get(key);

    const ctx: StructFormComponentContext = {
      key,
      field,
      value,
      props,
      config:
        props.config && typeof props.config === "object"
          ? (props.config as Record<string, unknown>)
          : undefined,
      options: this.#resolveFieldOptions(field, props),
      error,
      invalid: Boolean(error),
      disabled,
      readonly,
      required: Boolean(field.required),
      loading: Boolean(cached?.loading || (field as any).loading),
      onChange: (next) => this.setFieldValue(key, next),
      form: this,
    };

    if (typeof component === "function") {
      return html`${mountComponent(component, ctx)}`;
    }

    if (!UIStructForm.#VALID_TAG.test(component)) {
      console.warn(
        `[UIStructForm] Invalid custom component tag "${component}" for field "${key}"`,
      );
      return nothing;
    }

    const tag = unsafeStatic(component);
    return staticHtml`<${tag}
        data-key=${key}
        label=${field.label || field.key}
        placeholder=${field.placeholder || (props.placeholder as string) || ""}
        .value=${ctx.value}
        .field=${field}
        .props=${props}
        .config=${ctx.config}
        .options=${ctx.options}
        .error=${ctx.error}
        ?invalid=${ctx.invalid}
        ?disabled=${ctx.disabled}
        ?readonly=${ctx.readonly}
        ?required=${ctx.required}
        ?loading=${ctx.loading}
        @change=${(e: Event) => {
          const detail = (e as CustomEvent<{ value?: unknown }>).detail;
          if (detail && typeof detail === "object" && "value" in detail) {
            ctx.onChange(detail.value);
            return;
          }
          const target = e.currentTarget as HTMLElement & { value?: unknown };
          if ("value" in target) ctx.onChange(target.value);
        }}
      ></${tag}>`;
  }

  #renderWidget(
    field: StructFormField,
    value: unknown,
  ): TemplateResult | typeof nothing {
    const widget = this.#widgetKind(field);
    const props = (field.widgetProps || {}) as Record<string, unknown>;

    const customComp = this.#resolveComponent(widget, props);
    if (customComp !== undefined) {
      return this.#renderCustomComponent(customComp, field, value, props);
    }

    if (
      widget === "custom" &&
      props.default &&
      typeof props.default === "object"
    ) {
      const fallback = props.default as {
        kind?: string;
        props?: Record<string, unknown>;
      };
      if (typeof fallback.kind === "string" && fallback.kind !== "custom") {
        return this.#renderWidget(
          {
            ...field,
            widget: fallback.kind as StructFormField["widget"],
            widgetProps: { ...(fallback.props ?? {}) },
          },
          value,
        );
      }
    }

    const valStr =
      typeof value === "string"
        ? value
        : typeof value === "number" || typeof value === "boolean"
          ? String(value)
          : "";

    switch (widget) {
      case "slider":
      case "range":
        return this.#renderSliderWidget(field, valStr, props);
      case "number":
      case "stepper":
        return this.#renderNumberWidget(field, valStr, props);
      case "switch":
        return this.#renderSwitchWidget(field, value, props);
      case "checkbox":
        return this.#renderCheckboxWidget(field, value);
      case "radio":
        return this.#renderRadioWidget(field, value, props);
      case "combobox":
        return this.#renderComboboxWidget(field, value, props);
      case "multiselect":
        return this.#renderComboboxWidget(field, value, props, true);
      case "select":
        return this.#renderSelectWidget(field, valStr, props);
      case "list":
      case "cards":
      case "tabs":
        return this.#renderListWidget(field, value, props, widget);
      case "tags":
        return this.#renderTagsWidget(field, value);
      case "keyvalue":
        return this.#renderKeyValueWidget(field, value, props);
      case "textarea":
        return this.#renderTextareaWidget(field, valStr, props);
      case "code":
        return this.#renderTextareaWidget(field, valStr, props, true);
      case "file":
        return this.#renderFileWidget(field, value, props);
      case "date":
        return this.#renderInputWidget(
          field,
          this.#toDateInput(value, false),
          props,
          widget,
        );
      case "datetime":
        return this.#renderInputWidget(
          field,
          this.#toDateInput(value, true),
          props,
          widget,
        );
      default:
        // text, password, color, and anything unknown (a `custom` widget without children)
        return this.#renderInputWidget(field, valStr, props, widget);
    }
  }

  /** Nested object: its children are edited in place, at paths below this field. */
  #renderGroupField(field: StructFormField, cell?: Record<string, string>) {
    const label = field.label || field.key;
    return html`
      <div
        class="form-section form-group"
        data-path=${fieldId(field)}
        style=${cell ? styleMap(cell) : nothing}
      >
        <h4 class="form-section-title">${label}</h4>
        ${
          field.description
            ? html`<p class="form-section-desc">${field.description}</p>`
            : nothing
        }
        ${field.helpText ? html`<p class="form-section-desc form-section-help">${field.helpText}</p>` : nothing}
        <div class="form-section-body">
          ${(field.children ?? []).map((child: any) => this.#renderNode(child))}
        </div>
      </div>
    `;
  }

  /**
   * @param cell inline style of the grid cell this field sits in (`grid-column: span N`), when it
   *   sits in a grid; set on the field's own wrapper.
   */
  #renderField(field: StructFormField, cell?: Record<string, string>) {
    // A hidden field renders nothing; its value stays in the form (and is validated by the schema).
    if (field.hidden) return nothing;

    // A nested object is a group of its children, unless a registered component takes it over
    // (`custom({ name })` / `as` / a widget name in `components`): then the component gets the
    // whole nested value, and the children are not rendered separately.
    if (
      field.children?.length &&
      field.widget !== "table" &&
      field.widget !== "list" &&
      !this.#resolveComponent(
        this.#widgetKind(field),
        (field.widgetProps || {}) as Record<string, unknown>,
      )
    ) {
      return this.#renderGroupField(field, cell);
    }

    // A derived field shows what it computes right now, not whatever was stored under its key.
    const shown =
      "derivedValue" in field
        ? field.derivedValue
        : this.#valueOf(fieldId(field));

    if (field.widget === "table") {
      this.#placedLists.add(fieldId(field));
      return this.#renderTableWidget(field, shown, cell);
    }
    this.#placed.add(fieldId(field));
    if (field.path) this.#placed.add(field.path);

    const cached = this.#dataSourceCache.get(fieldId(field));
    const isLoading = Boolean(cached?.loading || (field as any).loading);
    const label = field.label || field.key;
    const desc = field.description;
    const errorMsg =
      this.#errorOf(fieldId(field)) ||
      (field.path ? this.#errorOf(field.path) : undefined);

    // <ui-field> has one message line (`helper`; an error replaces it): the description, then the
    // field's help text. The description also stays on `hint` for consumers that style it.
    const helper = [desc, field.helpText].filter(Boolean).join(" - ");

    // a checkbox carries its own label (inside the <label> that wraps the input)
    const ownLabel = this.#widgetKind(field) === "checkbox";

    return html`<ui-field
      label=${ownLabel ? nothing : label}
      hint=${desc ?? nothing}
      helper=${helper || nothing}
      error=${this.#widgetKind(field) === "keyvalue" ? nothing : (errorMsg ?? nothing)}
      ?required=${Boolean(field.required)}
      ?loading=${isLoading}
      style=${cell ? styleMap(cell) : nothing}
    >
      ${this.#renderWidget(field, shown)}
    </ui-field>`;
  }

  /** `grid-column` for a child: the grid's `spans` (keyed by child key), else the field's own colSpan. */
  #cellOf(
    child: any,
    spans: Record<string, number | string> | undefined,
  ): Record<string, string> | undefined {
    const span =
      spans?.[child?.key] ??
      (child?.kind === "field" ? child.colSpan : undefined);
    if (span === undefined || span === null || span === "") return undefined;
    const text = String(span).trim();
    return { "grid-column": /^\d+$/.test(text) ? `span ${text}` : text };
  }

  /** `grid-template-columns`: a count (3 or "3"), or any template ("1fr 2fr", "repeat(...)"). */
  #columnsOf(columns: unknown): string {
    if (columns === undefined || columns === null || columns === "")
      return "repeat(2, minmax(0, 1fr))";
    const text = String(columns).trim();
    return /^\d+$/.test(text) ? `repeat(${text}, minmax(0, 1fr))` : text;
  }

  #panelTitle(panel: any): string {
    return (
      panel.options?.title || panel.options?.label || panel.label || panel.key
    );
  }

  #renderLayoutNode(node: any): unknown {
    const layoutKind = node.layoutKind;
    const options = node.options || {};
    const children = Array.isArray(node.children) ? node.children : [];

    switch (layoutKind) {
      case "row":
        return html`
          <div
            class="form-row"
            style=${styleMap({
              ...(options.gap ? { gap: String(options.gap) } : {}),
              ...(options.align
                ? { "align-items": String(options.align) }
                : {}),
            })}
          >
            ${children.map((child: any) => this.#renderNode(child))}
          </div>
        `;
      case "grid":
        return html`
          <div
            class="form-grid"
            style=${styleMap({
              "grid-template-columns": this.#columnsOf(options.columns),
              ...(options.gap ? { gap: String(options.gap) } : {}),
              ...(options.align
                ? { "align-items": String(options.align) }
                : {}),
            })}
          >
            ${children.map((child: any) => this.#renderNode(child, this.#cellOf(child, options.spans), true))}
          </div>
        `;
      case "section": {
        const title = options.title || options.label;
        return html`
          <div class="form-section">
            ${title ? html`<h4 class="form-section-title">${title}</h4>` : nothing}
            ${options.description ? html`<p class="form-section-desc">${options.description}</p>` : nothing}
            <div class="form-section-body">
              ${children.map((child: any) => this.#renderNode(child))}
            </div>
          </div>
        `;
      }
      case "accordion": {
        const containerId = node.id ?? node.path ?? node.key;
        return html`
          <ui-accordion class="form-accordion" multiple>
            ${children.map((panel: any) => {
              // The controller owns which panels are open, so it survives any re-render.
              const open = Boolean(
                this.#controller?.isOpen(containerId, panel.key),
              );
              const body =
                panel.kind === "layout" ? (panel.children ?? []) : [panel];
              return html`
                <ui-accordion-item
                  data-panel=${panel.key}
                  title=${this.#panelTitle(panel)}
                  .open=${live(open)}
                  @ui-toggle=${(e: CustomEvent<{ open: boolean }>) => {
                    e.stopPropagation();
                    if (e.target !== e.currentTarget) return;
                    this.#controller?.setOpen(
                      containerId,
                      panel.key,
                      e.detail.open,
                    );
                  }}
                >
                  <div class="form-accordion-body">
                    ${
                      panel.kind === "layout" && panel.options?.description
                        ? html`<p class="form-section-desc">
                            ${panel.options.description}
                          </p>`
                        : nothing
                    }
                    ${body.map((child: any) => this.#renderNode(child))}
                  </div>
                </ui-accordion-item>
              `;
            })}
          </ui-accordion>
        `;
      }
      case "split": {
        const vertical = options.orientation === "vertical";
        const ratio: unknown[] = Array.isArray(options.ratio)
          ? options.ratio
          : [];
        return html`
          <div
            class="form-split ${vertical ? "vertical" : "horizontal"}"
            style=${styleMap(options.gap ? { gap: String(options.gap) } : {})}
          >
            ${children.map((pane: any, index: number) => {
              // `flex: <ratio> 1 0` splits the free width in proportion to the ratio. A stacked
              // split has no height to share out, so its panes just follow each other.
              const share = Number(ratio[index]);
              const flex =
                !vertical && Number.isFinite(share) && share > 0
                  ? `${share} 1 0%`
                  : vertical
                    ? ""
                    : "1 1 0%";
              return html`<div
                class="form-split-pane"
                data-pane=${pane.key}
                style=${styleMap(flex ? { flex } : {})}
              >
                ${this.#renderNode(pane)}
              </div>`;
            })}
          </div>
        `;
      }
      case "steps":
      case "wizard": {
        const containerKey = node.id ?? node.path ?? node.key;
        const stepIndex = this.#controller?.getStep(containerKey) ?? 0;
        const stepsList = children;
        const currentStep = stepsList[stepIndex] || stepsList[0];
        const isFirst = stepIndex === 0;
        const isLast = stepIndex === stepsList.length - 1;

        return html`
          <div class="form-steps-container">
            <ui-stepper
              .activeStep=${live(stepIndex)}
              @ui-change=${(e: UIStepperChangeEvent) => {
                e.stopPropagation();
                this.#controller?.setStep(e.detail.activeStep, containerKey);
              }}
            >
              ${stepsList.map((stepNode: any, idx: number) => {
                const stepTitle =
                  stepNode.options?.title ||
                  stepNode.label ||
                  stepNode.key ||
                  `Step ${idx + 1}`;
                const stepDesc = stepNode.options?.description || "";
                return html`
                  <ui-step
                    .step=${idx + 1}
                    .label=${stepTitle}
                    .description=${stepDesc}
                    ?active=${idx === stepIndex}
                    ?completed=${idx < stepIndex}
                  ></ui-step>
                `;
              })}
            </ui-stepper>

            <div class="form-step-content">
              ${
                this.#controller?.getStepErrors(containerKey).length
                  ? html`
                      <ui-alert
                        variant="danger"
                        title="Validation Required"
                        class="step-alert"
                      >
                        Please correct the issue(s) before proceeding:
                        <ul class="step-error-list">
                          ${this.#controller?.getStepErrors(containerKey).map((err: string) => html`<li>${err}</li>`)}
                        </ul>
                      </ui-alert>
                    `
                  : nothing
              }
              ${currentStep ? this.#renderNode(currentStep) : nothing}
            </div>

            <div class="form-step-actions">
              <ui-button
                variant="secondary"
                size="md"
                class="btn-step-back"
                ?disabled=${isFirst}
                @click=${() => this.#controller?.prevStep(containerKey)}
              >
                ← Back
              </ui-button>

              ${
                isLast
                  ? html`
                      <ui-button
                        type="submit"
                        variant="primary"
                        size="md"
                        class="btn-submit"
                      >
                        ${this.submitLabel || "Submit"}
                      </ui-button>
                    `
                  : html`
                      <ui-button
                        variant="primary"
                        size="md"
                        class="btn-step-next"
                        @click=${() => this.#controller?.nextStep(containerKey)}
                      >
                        Next Step →
                      </ui-button>
                    `
              }
            </div>
          </div>
        `;
      }
      case "tabs": {
        const containerKey = node.id ?? node.path ?? node.key;
        const tabKey =
          this.#controller?.getTab(containerKey) ?? children[0]?.key ?? "";
        const activeChild =
          children.find((c: any) => c.key === tabKey) || children[0];

        return html`
          <div class="form-tabs-container">
            <ui-tabs
              .value=${live(activeChild?.key || "")}
              @ui-change=${(e: UITabsChangeEvent) => {
                e.stopPropagation();
                this.#controller?.setTab(containerKey, e.detail.value);
              }}
            >
              ${children.map((tabNode: any) => {
                const title = this.#panelTitle(tabNode);
                const isActive = tabNode.key === activeChild?.key;
                return html`
                  <ui-tab .value=${tabNode.key} ?active=${isActive}>
                    ${title}
                  </ui-tab>
                `;
              })}
            </ui-tabs>
            <div class="form-tab-body">
              ${activeChild ? this.#renderNode(activeChild) : nothing}
            </div>
          </div>
        `;
      }
      default:
        return html`
          <div class="form-layout-container layout-${layoutKind}">
            ${children.map((child: any) => this.#renderNode(child))}
          </div>
        `;
    }
  }

  #renderUIOnlyNode(node: any): unknown {
    const uiKind = node.uiKind;
    const desc = node.descriptor || {};

    switch (uiKind) {
      case "alert": {
        const tone = desc.tone === "error" ? "danger" : desc.tone || "info";
        return html`
          <ui-alert
            variant=${tone}
            title=${desc.title || nothing}
            class="form-alert"
          >
            ${desc.content || ""}
          </ui-alert>
        `;
      }
      case "heading": {
        const level = typeof desc.level === "number" ? desc.level : 3;
        const title = desc.title || desc.content || "";
        if (level === 1) return html`<h1 class="form-heading">${title}</h1>`;
        if (level === 2) return html`<h2 class="form-heading">${title}</h2>`;
        if (level === 4) return html`<h4 class="form-heading">${title}</h4>`;
        return html`<h3 class="form-heading">${title}</h3>`;
      }
      case "text":
        return html`<p class="form-text">
          ${desc.content || desc.title || ""}
        </p>`;
      case "divider":
        return html`<hr class="form-divider" />`;
      case "spacer": {
        const sz =
          typeof desc.size === "number" ? `${desc.size}px` : desc.size || "1em";
        return html`<div
          class="form-spacer"
          style=${styleMap({ height: String(sz) })}
        ></div>`;
      }
      case "button":
        return html`
          <div class="form-button-container">
            <ui-button
              variant=${desc.variant || "secondary"}
              @click=${() => this.#handleButtonAction(desc.action)}
            >
              ${desc.title || desc.content || "Action"}
            </ui-button>
          </div>
        `;
      case "slot": {
        // what the consumer put in the light DOM with slot="<name>"
        const nodes = this.#slots.get(String(desc.slotName ?? node.key)) ?? [];
        return nodes.length > 0
          ? html`<div
              class="form-slot"
              data-slot=${String(desc.slotName ?? node.key)}
            >
              ${nodes}
            </div>`
          : nothing;
      }
      case "computedDisplay":
        return html`
          <div class="form-computed-box">
            <span class="computed-label"
              >${desc.title || node.key || "Computed"}:</span
            >
            <span class="computed-val"
              >${node.computedValue !== undefined ? String(node.computedValue) : "—"}</span
            >
          </div>
        `;
      default:
        return nothing;
    }
  }

  /** @param cell grid cell style, when the node is a child of a `grid` layout. */
  #renderNode(
    node: any,
    cell?: Record<string, string>,
    inGrid = false,
  ): unknown {
    if (!node || typeof node !== "object") return nothing;

    if (node.kind === "field") {
      return this.#renderField(node, cell);
    }

    // Non-field children need a wrapper to carry their grid cell.
    const wrap = (content: unknown) =>
      cell && inGrid
        ? html`<div class="form-cell" style=${styleMap(cell)}>${content}</div>`
        : content;

    if (node.kind === "layout") {
      return wrap(this.#renderLayoutNode(node));
    }

    if (node.kind === "ui_only") {
      return wrap(this.#renderUIOnlyNode(node));
    }

    return nothing;
  }

  protected override render(): unknown {
    const layout = this.layout || "stacked";
    const tree = this.#tree();
    const hasSteps = tree ? containsStepsLayout(tree.nodes) : false;

    this.#placed.clear();
    this.#placedLists.clear();
    this.#placedRecords.clear();
    // rendered first: it is what records which errors found a place
    const body = tree
      ? tree.nodes.map((node: any) => this.#renderNode(node))
      : nothing;
    const unplaced = this.#unplacedErrors();

    return html`
      <form
        novalidate
        class="struct-form-root ${this.bordered ? "bordered" : ""} ${this.dense ? "dense" : ""} ${this.isFetching ? "fetching" : ""}"
        aria-label=${this.ariaLabel || nothing}
        aria-busy=${this.isFetching ? "true" : nothing}
        @submit=${this.#onSubmit}
        @keydown=${this.#onKeydown}
        @ui-input=${this.#onWidgetEvent}
        @ui-change=${this.#onWidgetEvent}
      >
        ${
          this.isFetching
            ? html`<div
                class="form-loader-bar"
                role="progressbar"
                aria-label="Loading form data"
              >
                <div class="form-loader-bar-indicator"></div>
              </div>`
            : nothing
        }
        ${this.#headerNodes.length > 0 ? this.#headerNodes : nothing}
        ${
          unplaced.length > 0
            ? html`<ui-alert
                variant="danger"
                role="alert"
                tabindex="-1"
                title="Please correct the form"
                class="form-error-summary"
              >
                <ul class="step-error-list">
                  ${unplaced.map((message) => html`<li>${message}</li>`)}
                </ul>
              </ui-alert>`
            : nothing
        }
        <div class="form-fields-container layout-${layout}">${body}</div>
        ${
          !hasSteps && (this.submitLabel || this.#actionNodes.length > 0)
            ? html`
                <div class="form-actions">
                  ${
                    this.#actionNodes.length > 0
                      ? this.#actionNodes
                      : html`
                          <ui-button
                            type="submit"
                            variant="primary"
                            size="md"
                            class="btn-submit"
                            >${this.submitLabel}</ui-button
                          >
                        `
                  }
                </div>
              `
            : nothing
        }
      </form>

      <!-- Row dialog: a nested form over a draft of one list row -->
      <ui-dialog
        ?open=${this.#dialog !== null}
        title=${
          this.#dialog?.row.isNew === false
            ? `Edit ${this.#dialog.field.label || "Item"}`
            : `Add ${this.#dialog?.field.label || "Item"}`
        }
        @ui-open=${(e: Event) => e.stopPropagation()}
        @ui-close=${(e: Event) => {
          e.stopPropagation();
          this.#closeSubformDialog();
        }}
      >
        <div class="subform-dialog-body">
          ${
            this.#dialog
              ? html`
                  <ui-struct-form
                    class="subform-instance"
                    .components=${this.components}
                    .dataProviders=${this.dataProviders}
                    .fetchInterceptor=${this.fetchInterceptor}
                    .baseUrl=${this.baseUrl}
                    .controller=${this.#dialog.row}
                    submit-label=${this.#dialog.row.isNew ? "Add Item" : "Update Item"}
                    @ui-form-submit=${this.#onSubformSubmit}
                    @ui-form-change=${(e: Event) => e.stopPropagation()}
                    @ui-form-invalid=${(e: Event) => e.stopPropagation()}
                    @ui-form-loading=${(e: Event) => e.stopPropagation()}
                    @ui-form-step-error=${(e: Event) => e.stopPropagation()}
                  ></ui-struct-form>
                `
              : nothing
          }
        </div>
      </ui-dialog>
    `;
  }
}

if (!customElements.get(STRUCT_FORM_TAG)) {
  customElements.define(STRUCT_FORM_TAG, UIStructForm);
}
