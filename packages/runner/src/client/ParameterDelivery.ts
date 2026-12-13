/**
 * The outcome of claiming a delivery key: `claimed` for a first claim, and
 * `duplicate` when the same `(name, in)` parameter claims its key again.
 * @internal
 */
export type ParameterClaimOutcome = 'claimed' | 'duplicate';

/**
 * A parameter claim: the delivery key the `(location, name)` pair encodes to,
 * and how the claim resolved against the map's earlier entries.
 * @internal
 */
export interface ParameterClaim {
  readonly key: string;
  readonly outcome: ParameterClaimOutcome;
}

/**
 * The parameters map an OpenAPI operation is executed with — the single owner
 * of the vendored swagger-client's parameter-addressing scheme.
 *
 * The client accepts two key shapes in its `parameters` map and, for each
 * parameter the operation declares, consults the bare `name` *before* the
 * qualified `'{in}.{name}'` key (deminified from the vendored bundle:
 * `r = m[e.name]; if (r === undefined) r = m[`${e.in}.${e.name}`]`). A bare
 * key silently outranks the qualified keys of every declared parameter
 * bearing that name, so every location is delivered under its qualified key —
 * which is also what lets parameters differing only in their location coexist:
 * the client builds the same key from the declared parameter and matches it
 * verbatim, never splitting it, so dots in a name are safe. Arazzo's
 * `querystring` is OpenAPI 3.2's `in: querystring`, which the vendored client
 * addresses through a local patch (see
 * `config/webpack/swagger-client-patches/BUILDING.md`).
 *
 * Keys are claimed first-wins. No location contains a dot, so a key names
 * exactly one `(location, name)` pair, and a second claim on it is always the
 * same parameter again.
 *
 * Diff this against the vendored bundle's lookup when bumping swagger-client.
 * @internal
 */
class ParameterDelivery {
  /**
   * The key a `(location, name)` pair is delivered under: `'{in}.{name}'`.
   */
  static keyFor(location: string, name: string): string {
    return `${location}.${name}`;
  }

  readonly #values: Record<string, unknown> = {};
  readonly #claimed = new Set<string>();

  /**
   * Claims the delivery key for a `(location, name)` pair, first-wins.
   * Only a `claimed` outcome entitles the caller to {@link ParameterDelivery.set}
   * the key; a `duplicate` means the same parameter already holds it.
   */
  claim(location: string, name: string): ParameterClaim {
    const key = ParameterDelivery.keyFor(location, name);
    if (this.#claimed.has(key)) return { key, outcome: 'duplicate' };
    this.#claimed.add(key);
    return { key, outcome: 'claimed' };
  }

  set(key: string, value: unknown): void {
    // defined rather than assigned: a key like `__proto__` hits the
    // Object.prototype accessor on bracket assignment, so no own property is
    // ever created and the parameter is silently lost — and an object value
    // additionally rewrites the record's prototype
    Object.defineProperty(this.#values, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  /**
   * The accumulated record, in the shape `buildRequest` consumes.
   */
  toRecord(): Record<string, unknown> {
    return this.#values;
  }
}

export default ParameterDelivery;
