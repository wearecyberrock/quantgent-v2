import { round2 } from '../util.js';

/**
 * Paper broker with a persistent ledger. Used for the JSE (which has no public trading API) and as an
 * offline stand-in for tests. Fills at the price you give it, with slippage and a fee charged against you.
 *
 * TicketBroker: when the JSE area is ARMED, nothing is auto-traded. Each order becomes a ticket for a human
 * to place with their broker (for example Barita or JMMB Joliso). The ledger only changes when you confirm
 * the fill, so it always matches what really happened.
 */
export class SimBroker {
  constructor({ ledger, startingCash = 1_000_000, currency = 'JMD', slippageBps = 10, feeBps = 50, isLive = false } = {}) {
    this.ledger = ledger; // an object persisted by the caller: { cash, positions: {sym:{qty,avg}}, fills: [] }
    if (!this.ledger.cash && !this.ledger.positions) Object.assign(this.ledger, { cash: startingCash, positions: {}, fills: [] });
    Object.assign(this, { currency, slippage: slippageBps / 1e4, fee: feeBps / 1e4, isLive });
    this.prices = {};
  }
  describe() { return { broker: 'simulator', live: this.isLive, note: 'No JSE trading API: paper ledger, tickets when armed.' }; }
  setPrice(symbol, price) { if (Number.isFinite(price) && price > 0) this.prices[symbol] = price; }
  async marketOpen() { return true; }
  async account() {
    const pos = Object.entries(this.ledger.positions);
    const value = pos.reduce((a, [s, p]) => a + p.qty * (this.prices[s] ?? p.avg), 0);
    return { id: 'sim', currency: this.currency, cash: round2(this.ledger.cash), equity: round2(this.ledger.cash + value), isLive: this.isLive };
  }
  async positions() {
    return Object.entries(this.ledger.positions).map(([symbol, p]) => ({ symbol, qty: p.qty, avgEntry: p.avg, marketValue: round2(p.qty * (this.prices[symbol] ?? p.avg)), side: 'long' }));
  }
  async submit({ symbol, side, qty, price, stopPrice, clientOrderId }) {
    if (!Number.isInteger(qty) || qty < 1) throw new Error('Quantity must be a whole number.');
    const px = price ?? this.prices[symbol];
    if (!Number.isFinite(px)) throw new Error(`No price for ${symbol}.`);
    return this._apply({ symbol, side, qty, price: px, stopPrice, clientOrderId });
  }
  _apply({ symbol, side, qty, price, stopPrice, clientOrderId }) {
    const fill = side === 'buy' ? price * (1 + this.slippage) : price * (1 - this.slippage);
    const gross = fill * qty, fee = gross * this.fee, L = this.ledger;
    if (side === 'buy') {
      if (gross + fee > L.cash + 1e-9) throw new Error('Not enough cash for this order.');
      const p = L.positions[symbol] || { qty: 0, avg: 0 };
      const newQty = p.qty + qty;
      L.positions[symbol] = { qty: newQty, avg: (p.avg * p.qty + gross + fee) / newQty, stop: stopPrice ?? p.stop };
      L.cash -= gross + fee;
    } else {
      const p = L.positions[symbol];
      if (!p || p.qty < qty) throw new Error('Cannot sell more than you hold.');
      L.cash += gross - fee;
      p.qty -= qty;
      if (p.qty === 0) delete L.positions[symbol];
    }
    const row = { t: new Date().toISOString(), symbol, side, qty, price: round2(fill), fee: round2(fee), clientOrderId };
    L.fills.push(row); if (L.fills.length > 500) L.fills.shift();
    return { id: clientOrderId || `sim-${L.fills.length}`, status: 'filled', fill: row };
  }
  async close(symbol) {
    const p = this.ledger.positions[symbol];
    if (!p) return { status: 'no_position' };
    return this.submit({ symbol, side: 'sell', qty: p.qty });
  }
  /** Simulated protective stops: call each session with the day's low to see if one triggered. */
  checkStops(symbol, { open, low }) {
    const p = this.ledger.positions[symbol];
    if (!p?.stop || !(low <= p.stop)) return null;
    return this._apply({ symbol, side: 'sell', qty: p.qty, price: Math.min(open ?? p.stop, p.stop), clientOrderId: `stop-${symbol}` });
  }
}

export class TicketBroker extends SimBroker {
  constructor(opts) { super({ ...opts, isLive: true }); this.tickets = opts.tickets; }
  describe() { return { broker: 'tickets', live: true, note: 'Armed: orders become tickets for you to place with your broker, then confirm.' }; }
  async submit({ symbol, side, qty, price, stopPrice, clientOrderId }) {
    const px = price ?? this.prices[symbol];
    const ticket = { id: clientOrderId || `tkt-${Date.now()}`, createdAt: new Date().toISOString(), symbol, side, qty, refPrice: px, stopPrice: stopPrice ?? null, status: 'open', instruction: `${side.toUpperCase()} ${qty} ${symbol} at market (reference ${px}). ${stopPrice ? `Then set a stop-loss at ${stopPrice}.` : ''} Place it with your broker, then confirm the fill price.` };
    this.tickets.push(ticket);
    return { id: ticket.id, status: 'ticket_issued', ticket };
  }
  async close(symbol) {
    const p = this.ledger.positions[symbol];
    return p ? this.submit({ symbol, side: 'sell', qty: p.qty }) : { status: 'no_position' };
  }
  /** The owner placed the order with their broker and reports what really filled. */
  confirm(id, { price, qty }) {
    const t = this.tickets.find((x) => x.id === id);
    if (!t || t.status !== 'open') throw new Error('No open ticket with that ID.');
    if (!Number.isFinite(price) || price <= 0) throw new Error('Give the real fill price.');
    const q = Number.isInteger(qty) ? qty : t.qty;
    const slip = this.slippage, fee = this.fee; this.slippage = 0; this.fee = 0; // the real fill already contains both
    try { this._apply({ symbol: t.symbol, side: t.side, qty: q, price, stopPrice: t.stopPrice, clientOrderId: t.id }); } finally { this.slippage = slip; this.fee = fee; }
    t.status = 'filled'; t.filledAt = new Date().toISOString(); t.fillPrice = price; t.fillQty = q;
    return t;
  }
}
