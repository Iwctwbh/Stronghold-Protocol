// Buy the cheapest affordable operator once, then hand off to normal preparation.
export default function decide({ context, own, feedback }) {
  if (context.kind !== 'prep' || feedback || context.budgetMs < 300 || !own.shop) return null;
  let pick = -1;
  let price = Infinity;
  for (const [slot, card] of own.shop.slots.entries()) {
    if (card?.kind !== 'chess' || card.sold || card.price > own.funds || card.price >= price) continue;
    pick = slot;
    price = card.price;
  }
  return pick === -1 ? null : { t: 'g.buy', slot: pick };
}
