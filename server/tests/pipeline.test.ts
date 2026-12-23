import { parseUtterance, ParserUnavailableError } from '../src/services/parser/pipeline.js';

function mockLlm(order: Record<string, unknown>): jest.Mock {
  const full = { side: null, quantity: null, symbol: null, orderType: null, limitPrice: null, stopPrice: null, confidence: 0.9, ...order };
  const fn = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content: JSON.stringify(full) } }] }),
  });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('side lexicon vs LLM (S2.3)', () => {
  it('the lexicon decides the side', async () => {
    mockLlm({ side: null, quantity: 25, symbol: 'Alphabet', orderType: 'MARKET' });
    const out = await parseUtterance('get me 25 shares of Alphabet at the market');
    expect(out.kind === 'order' && out.order.side).toBe('BUY');
  });

  it('disagreement → clarification + audit, never a choice', async () => {
    mockLlm({ side: 'SELL', quantity: 100, symbol: 'Apple', orderType: 'MARKET' });
    const out = await parseUtterance('load up on 100 Apple at market');
    expect(out).toMatchObject({
      kind: 'clarification',
      clarification: { code: 'LOW_CONFIDENCE', missingFields: ['side'] },
      audit: { reason: 'SIDE_CONFLICT', lexiconSide: 'BUY', llmSide: 'SELL' },
    });
  });

  it('a side from the model alone is not accepted', async () => {
    mockLlm({ side: 'BUY', quantity: 100, symbol: 'AAPL', orderType: 'LIMIT', limitPrice: 195 });
    const out = await parseUtterance('100 shares of AAPL at 195');
    expect(out).toMatchObject({ kind: 'clarification', clarification: { code: 'MISSING_FIELDS', missingFields: ['side'] } });
  });

  it('model unreachable → ParserUnavailableError', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch;
    await expect(parseUtterance('buy 100 Apple at market')).rejects.toBeInstanceOf(ParserUnavailableError);
  });
});
