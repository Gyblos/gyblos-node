export async function poolUnresolved(buyer: {
  doubtful(): Promise<string[]>;
  unresolved(sellerNodeId: string): Promise<boolean>;
}) {
  const sellers = await buyer.doubtful();
  const results = await Promise.all(sellers.map((id) => buyer.unresolved(id)));
  return results.some(Boolean);
}
