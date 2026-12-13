/**
 * The parameters map an OpenAPI operation is executed with — the single owner
 * of the vendored swagger-client's parameter-addressing scheme.
 *
 * The client accepts two key shapes in its `parameters` map and, for each
 * parameter the operation declares, consults the qualified `'{in}.{name}'`
 * key and then the bare `name` (an order a local patch sets, see
 * `config/webpack/swagger-client-patches/BUILDING.md`; upstream it is the
 * other way round). A bare key would reach every declared parameter bearing
 * that name, so every location is delivered under its qualified key — which
 * is also what lets parameters differing only in their location coexist: the
 * client builds the same key from the declared parameter and matches it
 * verbatim, never splitting it, so dots in a name are safe, even a name that
 * spells another parameter's key (`header.X-Foo` next to the header `X-Foo`):
 * such a name never falls back to the bare lookup.
 * Arazzo's `querystring` is OpenAPI 3.2's `in: querystring`, which the
 * vendored client addresses through a local patch as well.
 *
 * Keys are claimed first-wins: no location contains a dot, so a key names
 * exactly one `(location, name)` pair.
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

  /**
   * Claims the delivery key for a `(location, name)` pair, first-wins: the key
   * to {@link ParameterDelivery.set}, or `undefined` when the same parameter
   * already holds it.
   */
  claim(location: string, name: string): string | undefined {
    const key = ParameterDelivery.keyFor(location, name);
    return Object.hasOwn(this.#values, key) ? undefined : key;
  }

  set(key: string, value: unknown): void {
    this.#values[key] = value;
  }

  /**
   * The accumulated record, in the shape `buildRequest` consumes.
   */
  toRecord(): Record<string, unknown> {
    return this.#values;
  }
}

export default ParameterDelivery;
