export default function decide({ context, own, feedback }) {
  if (feedback?.error) return null;
  if (context.kind === 'band' && context.bands.length) {
    return { t: 'g.band', bandId: context.bands[0] };
  }
  if (context.kind === 'prep') {
    if (own.personalChoice?.cards.length) return { t: 'g.choice', idx: 0, choiceId: own.personalChoice.id };
    const slot = own.shop.slots.findIndex(item =>
      item?.kind === 'chess' && !item.sold && item.price <= own.funds);
    if (slot >= 0 && !own.hand.some(piece => piece?.kind === 'chess')) return { t: 'g.buy', slot };
  }
  return null;
}
