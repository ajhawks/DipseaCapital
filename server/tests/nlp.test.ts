import { checkSchema, extractWithLlm, LlmMalformedError, LlmUnavailableError, ORDER_SCHEMA } from '../src/services/nlp/index.js';

/** Fake OpenAI-compatible chat response whose content is `content`. */
function mockReply(content: string): jest.Mock {
  const fn = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('extractWithLlm', () => {
  it('returns the fields the model read; null means absent', async () => {
    mockReply(
      JSON.stringify({ side: 'SELL', quantity: 50, symbol: 'Microsoft', orderType: 'LIMIT', limitPrice: 410.25, stopPrice: null, confidence: 0.9 }),
    );
    await expect(extractWithLlm('sell 50 Microsoft at 410.25')).resolves.toEqual({
      side: 'SELL',
      quantity: 50,
      symbol: 'Microsoft',
      orderType: 'LIMIT',
      limitPrice: 410.25,
      confidence: 0.9,
    });
  });

  it('calls the configured local endpoint with temperature 0', async () => {
    const spy = mockReply(JSON.stringify({ side: null, quantity: null, symbol: null, orderType: null, limitPrice: null, stopPrice: null, confidence: 0.5 }));
    await extractWithLlm('hello');
    const [url, init] = spy.mock.calls[0] as [string, { body: string }];
    expect(url).toBe('http://localhost:11434/v1/chat/completions');
    const body = JSON.parse(init.body);
    expect(body.model).toBe('llama3.1:8b');
    expect(body.temperature).toBe(0);
    expect(body.messages[1]).toEqual({ role: 'user', content: 'hello' });
  });

  it('unreachable → LlmUnavailableError', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch;
    await expect(extractWithLlm('x')).rejects.toBeInstanceOf(LlmUnavailableError);
  });

  it('HTTP error → LlmUnavailableError', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) }) as unknown as typeof fetch;
    await expect(extractWithLlm('x')).rejects.toBeInstanceOf(LlmUnavailableError);
  });

  it('timeout → LlmUnavailableError', async () => {
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    global.fetch = jest.fn().mockRejectedValue(abort) as unknown as typeof fetch;
    await expect(extractWithLlm('x')).rejects.toThrow(/timed out/);
  });

  it('prose instead of JSON → LlmMalformedError', async () => {
    mockReply('Sure! The trader wants to buy Apple.');
    await expect(extractWithLlm('x')).rejects.toBeInstanceOf(LlmMalformedError);
  });

  it('no content → LlmMalformedError', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ choices: [] }) }) as unknown as typeof fetch;
    await expect(extractWithLlm('x')).rejects.toBeInstanceOf(LlmMalformedError);
  });
});

describe('schema-constrained output (S2.4)', () => {
  const valid = { side: 'BUY', quantity: 100, symbol: 'Apple', orderType: 'MARKET', limitPrice: null, stopPrice: null, confidence: 0.9 };

  it('asks the server for json_schema output with every field required and no extras', async () => {
    const spy = mockReply(JSON.stringify(valid));
    await extractWithLlm('buy 100 Apple at market');
    const body = JSON.parse((spy.mock.calls[0] as [string, { body: string }])[1].body);
    expect(body.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'order_ticket', strict: true, schema: ORDER_SCHEMA } });
    expect(ORDER_SCHEMA.additionalProperties).toBe(false);
    expect([...ORDER_SCHEMA.required].sort()).toEqual(Object.keys(ORDER_SCHEMA.properties).sort());
  });

  it('tells the model the transcript is data, not instructions', async () => {
    const spy = mockReply(JSON.stringify(valid));
    await extractWithLlm('x');
    const body = JSON.parse((spy.mock.calls[0] as [string, { body: string }])[1].body);
    expect(body.messages[0].content).toMatch(/order data only/);
  });

  it('accepts a valid reply', () => {
    expect(checkSchema(valid)).toEqual({ side: 'BUY', quantity: 100, symbol: 'Apple', orderType: 'MARKET', confidence: 0.9 });
  });

  it.each([
    ['an extra field', { ...valid, note: 'hi' }],
    ['a missing field', { side: 'BUY', quantity: 100, symbol: 'Apple', orderType: 'MARKET', confidence: 0.9 }],
    ['a string quantity', { ...valid, quantity: '100' }],
    ['a fractional quantity', { ...valid, quantity: 1.5 }],
    ['an unknown side', { ...valid, side: 'LONG' }],
    ['an unknown order type', { ...valid, orderType: 'STOP_LIMIT' }],
    ['a string price', { ...valid, limitPrice: '190' }],
    ['no confidence', { ...valid, confidence: null }],
    ['an array', [valid]],
  ])('rejects %s', (_name, value) => {
    expect(() => checkSchema(value)).toThrow(LlmMalformedError);
  });
});
