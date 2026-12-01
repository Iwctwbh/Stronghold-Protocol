// Minimal protocol example. The normal AI handles phases this package yields.
export default function decide({ context, own, feedback }) {
  if (context.kind !== 'prep' || feedback?.error || context.budgetMs < 150) return null;
  if (own.canReady && own.deployCount > 0) return { t: 'g.ready', ready: true };
  return null;
}
