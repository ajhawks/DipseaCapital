/**
 * S5.2a: OrderDraft → CreateOrder mapping, Silexx order → R-VERIFY status, and
 * the configuration lock. Pure functions; no network.
 */
import type { OrderFields } from '@silexx/shared';
import { classifyHost, LIVE_UNLOCK_PHRASE, loadSilexxConfig, SilexxConfigError } from '../src/services/handoff/silexx/config.js';
import type { ListedOrder } from '../src/services/handoff/silexx/contract.js';
import {
  MappingRefusal,
  mismatchedFields,
  orderIdFrom,
  snapshotOf,
  statusOf,
  toCreateOrderRequest,
} from '../src/services/handoff/silexx/mapping.js';
import { LIMIT, MARKET, STOP, STOP_LIMIT } from './silexxFixtures.js';

describe('OrderDraft → CreateOrder', () => {
  it('limit order: documented names, STAGE route, price as {value}', () => {
    expect(toCreateOrderRequest(LIMIT, 1232)).toEqual({
      account_id: 1232,
      ord_type: 'ORD_TYPE_LIMIT',
      position_effect: 'POSITION_EFFECT_AUTO',
      price: { value: 195.5 },
      price_type: 'PRICE_TYPE_PER_UNIT',
      qty: 100,
      route: 'STAGE',
      side: 'SIDE_BUY',
      symbol: { value: 'AAPL' },
      tif: 'TIF_DAY',
    });
  });

  it('market order carries no prices', () => {
    const r = toCreateOrderRequest(MARKET, 1232);
    expect(r).toMatchObject({ ord_type: 'ORD_TYPE_MARKET', side: 'SIDE_SELL', qty: 10 });
    expect(r.price).toBeUndefined();
    expect(r.aux_price).toBeUndefined();
  });

  it('stop order: stop price goes in aux_price only', () => {
    const r = toCreateOrderRequest(STOP, 1232);
    expect(r).toMatchObject({ ord_type: 'ORD_TYPE_STOP', aux_price: { value: 120 } });
    expect(r.price).toBeUndefined();
  });

  it('stop-limit order: limit in price, stop in aux_price', () => {
    expect(toCreateOrderRequest(STOP_LIMIT, 1232)).toMatchObject({
      ord_type: 'ORD_TYPE_STOP_LIMIT', price: { value: 561.25 }, aux_price: { value: 560 }, tif: 'TIF_DAY',
    });
  });

  it('never produces SIDE_SELL_SHORT, MANUAL or parent_ord_id', () => {
    for (const f of [LIMIT, MARKET, STOP, STOP_LIMIT]) {
      const json = JSON.stringify(toCreateOrderRequest(f, 1232));
      expect(json).not.toMatch(/SELL_SHORT|MANUAL|parent_ord_id/);
    }
  });

  it.each<[string, OrderFields]>([
    ['options', { ...LIMIT, assetClass: 'OPTION' }],
    ['undocumented TIF (GTC)', { ...LIMIT, timeInForce: 'GTC' }],
    ['undocumented TIF (IOC)', { ...LIMIT, timeInForce: 'IOC' }],
    ['a different account', { ...LIMIT, account: '999' }],
    ['fractional quantity', { ...LIMIT, quantity: 1.5 }],
    ['limit without price', { ...LIMIT, limitPrice: undefined } as unknown as OrderFields],
    ['market with a price', { ...MARKET, limitPrice: 10 }],
    ['option-style symbol', { ...LIMIT, symbol: 'SPY/240717/558C' }],
  ])('refuses %s (nothing to send)', (_name, f) => {
    expect(() => toCreateOrderRequest(f, 1232)).toThrow(MappingRefusal);
  });

  it('accepts the draft account when it names the configured account, and never echoes the configured one', () => {
    expect(toCreateOrderRequest({ ...LIMIT, account: '1232' }, 1232).account_id).toBe(1232);
    try {
      toCreateOrderRequest({ ...LIMIT, account: '42' }, 1232);
    } catch (e) {
      expect((e as Error).message).not.toContain('1232');
    }
  });
});

describe('Silexx responses', () => {
  it('order id: cur_ord_id preferred, then id, otherwise none', () => {
    expect(orderIdFrom({ cur_ord_id: '402419700009' })).toBe('402419700009');
    expect(orderIdFrom({ id: '77' })).toBe('77');
    expect(orderIdFrom({})).toBeUndefined();
    expect(orderIdFrom({ cur_ord_id: '' })).toBeUndefined();
    expect(orderIdFrom(null)).toBeUndefined();
    expect(orderIdFrom('402419700009')).toBeUndefined();
  });

  const sent = toCreateOrderRequest(LIMIT, 1232);
  const staged: ListedOrder = { ...sent, cur_ord_id: 'A1', perm_ord_id: 'A1', status: 'ORD_STATUS_STAGED', cum_qty: 0 };

  it.each<[string, ListedOrder, ListedOrder[], string]>([
    ['staged, unrouted', staged, [], 'draft'],
    ['routed to an exchange', { ...staged, route: 'CBOE' }, [], 'routed'],
    ['has a child order (routed via parent_ord_id)', staged, [{ cur_ord_id: 'C1', parent_ord_id: 'A1', route: 'CBOE' }], 'routed'],
    ['is itself a child', { ...staged, parent_ord_id: 'X' }, [], 'routed'],
    ['partly filled', { ...staged, cum_qty: 10 }, [], 'filled'],
    ['unknown status', { ...staged, status: 'ORD_STATUS_WHATEVER' }, [], 'unknown'],
    ['no status at all', (({ status: _s, ...rest }) => rest)(staged), [], 'unknown'],
  ])('status: %s → %s', (_n, o, others, expected) => {
    expect(statusOf(o, [o, ...others])).toBe(expected);
  });

  it('mismatch names the differing fields, never their values', () => {
    expect(mismatchedFields(sent, staged)).toEqual([]);
    expect(mismatchedFields(sent, { ...staged, qty: 101, price: { value: 195.4 } })).toEqual(['qty', 'price']);
    expect(mismatchedFields(sent, { ...staged, account_id: 1 })).toEqual(['account_id']);
    expect(mismatchedFields(sent, { ...staged, tif: 'TIF_GTC' })).toEqual(['tif']);
  });

  it('snapshot compares against exactly what was sent and never copies the account out', () => {
    const snap = snapshotOf({ ...staged, qty: 5 }, [staged], sent, LIMIT, false);
    expect(snap).toMatchObject({ ticketId: 'A1', status: 'draft', fieldsMatch: false, mismatchedFields: ['qty'] });
    expect(snap.fields.account).toBeUndefined();
    expect(snapshotOf(staged, [staged], sent, LIMIT, true).identityInferred).toBe(true);
  });
});

describe('configuration lock', () => {
  const creds = { SILEXX_USERNAME: 'u', SILEXX_PASSWORD: 'p', SILEXX_ACCOUNT_ID: '1232' };

  it('defaults to off with nothing set', () => {
    expect(loadSilexxConfig({}).mode).toBe('off');
    expect(loadSilexxConfig({}).credentials).toBeUndefined();
  });

  it('dry_run needs no credentials and has no host to send to', () => {
    const c = loadSilexxConfig({ SILEXX_MODE: 'dry_run' });
    expect(c.mode).toBe('dry_run');
    expect(c.baseUrl).toBeUndefined();
  });

  it('refuses an unknown mode without echoing it', () => {
    expect(() => loadSilexxConfig({ SILEXX_MODE: 'yolo' })).toThrow(SilexxConfigError);
    try {
      loadSilexxConfig({ SILEXX_MODE: 'yolo' });
    } catch (e) {
      expect((e as Error).message).not.toContain('yolo');
    }
  });

  it.each(['SILEXX_USERNAME', 'SILEXX_PASSWORD', 'SILEXX_ACCOUNT_ID', 'SILEXX_HOST'])('stub mode refuses to enable without %s', (k) => {
    const env: Record<string, string> = { SILEXX_MODE: 'stub', SILEXX_HOST: '127.0.0.1:4011', ...creds };
    delete env[k];
    expect(() => loadSilexxConfig(env)).toThrow(new RegExp(`missing: ${k}`));
  });

  it('live mode refuses to enable without credentials, even when unlocked', () => {
    expect(() =>
      loadSilexxConfig({ SILEXX_MODE: 'live', SILEXX_LIVE_UNLOCK: LIVE_UNLOCK_PHRASE, SILEXX_HOST: 'c-gw-api-ch-cboe.silexx.com' }),
    ).toThrow(/missing: SILEXX_USERNAME, SILEXX_PASSWORD, SILEXX_ACCOUNT_ID/);
  });

  it('live mode without the unlock phrase is refused (certification host)', () => {
    expect(() => loadSilexxConfig({ SILEXX_MODE: 'live', SILEXX_HOST: 'c-gw-api-ch-cboe.silexx.com', ...creds })).toThrow(/locked/);
    expect(() =>
      loadSilexxConfig({ SILEXX_MODE: 'live', SILEXX_LIVE_UNLOCK: 'yes', SILEXX_HOST: 'c-gw-api-ch-cboe.silexx.com', ...creds }),
    ).toThrow(/locked/);
  });

  it.each(['gw-api-ch-cboe.silexx.com', 'gw-api-ny-cboe.silexx.com', 'GW-API-NY-CBOE.SILEXX.COM:443'])(
    'production host %s is refused while locked, in live and in stub mode',
    (host) => {
      expect(classifyHost(host)).toBe('production');
      expect(() => loadSilexxConfig({ SILEXX_MODE: 'live', SILEXX_HOST: host, ...creds })).toThrow(SilexxConfigError);
      expect(() => loadSilexxConfig({ SILEXX_MODE: 'stub', SILEXX_HOST: host, ...creds })).toThrow(/stub mode only talks to a local stub/);
    },
  );

  it('stub mode refuses certification hosts and anything off loopback', () => {
    for (const host of ['c-gw-api-ch-cboe.silexx.com', 'example.com', '10.0.0.5:4011']) {
      expect(() => loadSilexxConfig({ SILEXX_MODE: 'stub', SILEXX_HOST: host, ...creds })).toThrow(SilexxConfigError);
    }
  });

  it('even unlocked, live mode refuses hosts off the allowlist', () => {
    for (const host of ['example.com', '127.0.0.1:4011', 'gw-api-ch-cboe.silexx.com.evil.test', 'x-gw-api-ch-cboe.silexx.com']) {
      expect(() =>
        loadSilexxConfig({ SILEXX_MODE: 'live', SILEXX_LIVE_UNLOCK: LIVE_UNLOCK_PHRASE, SILEXX_HOST: host, ...creds }),
      ).toThrow(/documented Silexx hosts/);
    }
  });

  it('refuses a URL in SILEXX_HOST (no path or userinfo smuggling)', () => {
    expect(() => loadSilexxConfig({ SILEXX_MODE: 'stub', SILEXX_HOST: 'http://127.0.0.1:4011/x', ...creds })).toThrow(/bare host/);
    expect(() => loadSilexxConfig({ SILEXX_MODE: 'stub', SILEXX_HOST: 'evil@127.0.0.1', ...creds })).toThrow(/bare host/);
  });

  it('unlocked live mode with a certification host builds an HTTPS base URL (nothing is called here)', () => {
    const c = loadSilexxConfig({ SILEXX_MODE: 'live', SILEXX_LIVE_UNLOCK: LIVE_UNLOCK_PHRASE, SILEXX_HOST: 'c-gw-api-ny-cboe.silexx.com', ...creds });
    expect(c).toMatchObject({ mode: 'live', hostClass: 'certification', baseUrl: 'https://c-gw-api-ny-cboe.silexx.com/api/v1' });
  });

  it('stub mode uses plain HTTP on loopback', () => {
    expect(loadSilexxConfig({ SILEXX_MODE: 'stub', SILEXX_HOST: '127.0.0.1:4011', ...creds }).baseUrl).toBe('http://127.0.0.1:4011/api/v1');
  });
});
