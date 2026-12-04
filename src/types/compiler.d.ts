/**
 * The compiler contract (a pure type module).
 *
 * markdown-it / marked / remark share this one type and each pulls it in with
 * `import type {Compiler} from '...'` — a type import is erased at compile time, so no
 * runtime import is left behind and every compiler still bundles into a self-contained
 * IIFE.
 *
 * The `globalThis.mdv` namespace type deliberately does **not** live here: it belongs to
 * `src/content/namespace.ts`, and putting it here would tie the namespace module's
 * location to the compiler bundles.
 */
export type Compiler = {
  name: string
  compile(markdown: string): string
}
