/**
 * Resolve orders whose outcome is unknown (an intent in the journal with no result).
 * Alpaca orders carry a deterministic client order ID, so the broker can answer exactly.
 * Deriv contracts cannot be matched automatically: check the Deriv statement and acknowledge by hand.
 */
export async function reconcile(sup, { ack = false } = {}) {
  const out = [];
  for (const intent of sup.store.uncertain()) {
    const cfg = sup.areas[intent.area];
    if (cfg?.broker === 'alpaca') {
      const rt = sup.area(intent.area);
      const broker = rt.broker || sup.build(intent.area).broker;
      const found = await broker.getByClientId(intent.id);
      if (found) { sup.store.journalResult(intent.id, { ok: true, status: found.status, brokerId: found.id, via: 'reconcile' }); out.push({ id: intent.id, resolved: `found at broker: ${found.status}` }); }
      else { sup.store.reconcile(intent.id, 'not found at broker: never submitted'); out.push({ id: intent.id, resolved: 'not found at broker (never submitted)' }); }
    } else if (ack) {
      sup.store.reconcile(intent.id, 'acknowledged by owner after checking the broker statement');
      out.push({ id: intent.id, resolved: 'acknowledged by owner' });
    } else out.push({ id: intent.id, area: intent.area, needsOwner: 'Check the broker statement, then run `quantgent reconcile --ack`.', intent });
  }
  return out;
}
