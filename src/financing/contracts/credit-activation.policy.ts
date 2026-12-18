/** A contractual advance is not permission to finance a rejected/returned service. */
export function permitsCreditActivationDelivery(
  kind: string,
  deliveryState: string,
  allowBeforeDelivery: boolean,
): boolean {
  return (
    deliveryState === 'delivered' ||
    (kind === 'document' &&
      allowBeforeDelivery === true &&
      ['pending', 'processing'].includes(deliveryState))
  );
}
