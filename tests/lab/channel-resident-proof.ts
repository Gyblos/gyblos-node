import assert from 'node:assert/strict';

export function residentProof() {
  const accepted = new Map<string, number>();
  return {
    accept(id: string, amount: number) {
      assert.ok(!accepted.has(id), 'Reused terminal request ID');
      accepted.set(id, amount);
    },
    check(rows: ReadonlyMap<string, number>) {
      assert.equal(accepted.size, rows.size);
      for (const [id, amount] of rows)
        assert.equal(
          accepted.get(id),
          amount,
          'Terminal amount differs from response',
        );
    },
  };
}
