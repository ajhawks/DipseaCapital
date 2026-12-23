import { normalizeTranscript } from '../src/services/normalize/index.js';
import { parseDeterministic } from '../src/services/parser/deterministic.js';
import { findSideMentions, lexiconSide } from '../src/services/parser/sideLexicon.js';

const det = (s: string) => parseDeterministic(normalizeTranscript(s).tokens);
const words = (s: string) => s.split(' ');

describe('side lexicon', () => {
  it.each([
    ['buy', 'BUY'], ['purchase', 'BUY'], ['pick up', 'BUY'], ['grab', 'BUY'], ['get me', 'BUY'], ['add', 'BUY'],
    ['go long', 'BUY'], ['load up on', 'BUY'], ['take', 'BUY'], ['cover', 'BUY'], ['buy to cover', 'BUY'],
    ['sell', 'SELL'], ['unload', 'SELL'], ['dump', 'SELL'], ['get rid of', 'SELL'], ['short', 'SELL'],
    ['offload', 'SELL'], ['sell off', 'SELL'], ['dump out of', 'SELL'], ['sell short', 'SELL'],
  ])('"%s" → %s', (phrase, side) => {
    expect(lexiconSide(words(`${phrase} 100 Apple at market`))).toBe(side);
  });

  it('matches the longest phrase ("get rid of" is SELL, not "get")', () => {
    expect(findSideMentions(words('get rid of 100 Apple'))).toEqual([{ start: 0, end: 3, phrase: 'get rid of', side: 'SELL' }]);
  });

  it('"take profit" is a sell, not "take" = buy', () => {
    expect(lexiconSide(words('take profit on 100 Apple at 200'))).toBe('SELL');
  });

  it.each(['exit', 'liquidate', 'trim'])('"%s" has no side (long or short?) so it is asked', (verb) => {
    expect(lexiconSide(words(`${verb} 100 Apple at market`))).toBeUndefined();
  });

  it('is case-insensitive', () => {
    expect(lexiconSide(words('BUY 100 AAPL'))).toBe('BUY');
  });

  it('returns undefined when no side word was said', () => {
    expect(lexiconSide(words('100 shares of Apple at 195'))).toBeUndefined();
  });

  it('reports a conflict when both sides were said', () => {
    expect(lexiconSide(words('buy 100 Apple and sell 50 Tesla'))).toBe('conflict');
  });
});

describe('deterministic parse', () => {
  it('reads a canonical limit order and explains every word', () => {
    const d = det('Buy 100 shares of AAPL at 195.50');
    expect(d).toMatchObject({ side: 'BUY', quantity: 100, orderType: 'LIMIT', limitPrice: 195.5, unexplained: [] });
    expect(d.symbol!.candidates.map((c) => c.symbol)).toEqual(['AAPL']);
  });

  it.each([
    ['at market', 'MARKET'],
    ['at the market', 'MARKET'],
    ['at market price', 'MARKET'],
    [', market order', 'MARKET'],
    ['limit 190', 'LIMIT'],
    ['with a limit of 190', 'LIMIT'],
    ['with a stop at 180', 'STOP'],
    ['on a stop at 180', 'STOP'],
  ])('order type from "%s" → %s', (phrase, type) => {
    const d = det(`sell 100 shares of Apple ${phrase}`);
    expect(d.orderType).toBe(type);
    expect(d.unexplained).toEqual([]);
  });

  it('reads a spoken company name (multi-word, longest match)', () => {
    expect(det('pick up 120 shares of Bank of America at 39.80').symbol!.candidates.map((c) => c.symbol)).toEqual(['BAC']);
    expect(det('buy 5 United Airlines at market').symbol!.candidates.map((c) => c.symbol)).toEqual(['UAL']);
  });

  it('keeps every candidate for an ambiguous name', () => {
    expect(det('buy 100 United at market').symbol!.candidates.map((c) => c.symbol).sort()).toEqual(['UAL', 'UNH']);
  });

  it('takes the unknown words in the symbol position as an unknown symbol', () => {
    const d = det('buy 100 shares of Zorblex Industries at market');
    expect(d.unknownSymbol).toBe('Zorblex Industries');
    expect(d.unexplained).toEqual([]);
  });

  it('flags several orders', () => {
    expect(det('buy 100 Apple and sell 50 Tesla').multiOrder).toBeDefined();
    expect(det('buy 100 Apple and 200 Amazon at market').multiOrder).toBeDefined();
    expect(det('buy 100 shares each of Apple and Microsoft at market').multiOrder).toBeDefined();
  });

  it('flags stop + limit as an order-type conflict', () => {
    expect(det('buy 100 Apple stop 190 limit 191').orderTypeConflict).toBe(true);
  });

  it('leaves unknown words unexplained (so the LLM path is used)', () => {
    expect(det('how much is Apple trading at right now').unexplained).toEqual(['how', 'much', 'trading', 'right', 'now']);
  });

  it('does not assume a side', () => {
    expect(det('100 shares of AAPL at 195').side).toBeUndefined();
  });
});
