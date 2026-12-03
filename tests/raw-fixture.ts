import assert from "node:assert/strict";

type Path = readonly (string | number)[];
type Container = Record<string | number, unknown>;

/** Negative import fixtures intentionally contain values outside the contracts.
 * Navigate them as unknown data; assert the parent exists before mutating it. */
function parent(input: unknown, path: Path): [Container, string | number] {
  assert.ok(path.length > 0);
  let current: unknown = input;
  for (const key of path.slice(0, -1)) {
    assert.ok(
      current !== null && typeof current === "object",
      `Missing fixture parent: ${path.join(".")}`,
    );
    current = (current as Container)[key];
  }
  assert.ok(current !== null && typeof current === "object");
  return [current as Container, path[path.length - 1]!];
}

export function setFixture(input: unknown, path: Path, value: unknown): void {
  const [target, key] = parent(input, path);
  target[key] = value;
}

export function deleteFixture(input: unknown, path: Path): void {
  const [target, key] = parent(input, path);
  delete target[key];
}

export function appendFixture(
  input: unknown,
  path: Path,
  ...values: unknown[]
): void {
  const [target, key] = parent(input, path);
  const array = target[key];
  assert.ok(Array.isArray(array));
  array.push(...values);
}
