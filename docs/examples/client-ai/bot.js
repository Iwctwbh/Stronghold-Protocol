export default function decide({ context, own, feedback }) {
  if (feedback?.error) return null;
  if (context.kind === 'band' && context.bands.length) return { t: 'g.band', bandId: context.bands[0] };
  if (context.kind === 'prep') {
    const slot = own.shop.slots.findIndex(offer => offer?.kind === 'chess' && !offer.sold && offer.price <= own.funds);
    if (slot >= 0 && !own.hand.some(piece => piece?.kind === 'chess')) return { t: 'g.buy', slot };
  }
  // Let the built-in strategy finish deployment in this example.
  return null;
}
