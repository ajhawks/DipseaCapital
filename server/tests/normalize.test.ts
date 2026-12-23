import { normalizeTranscript, tokenize } from '../src/services/normalize/index.js';
import { normalizeNumbers } from '../src/services/normalize/numbers.js';

const norm = (s: string) => normalizeTranscript(s).text;
const nums = (s: string) => normalizeNumbers(tokenize(s)).join(' ');

describe('normalize: spoken numbers', () => {
  it.each([
    ['buy two hundred shares', 'buy 200 shares'],
    ['buy two hundred and fifty shares', 'buy 250 shares'],
    ['buy fifteen hundred shares', 'buy 1500 shares'],
    ['buy twenty five hundred shares', 'buy 2500 shares'],
    ['buy one thousand five hundred shares', 'buy 1500 shares'],
    ['buy a hundred shares', 'buy 100 shares'],
    ['buy a thousand shares', 'buy 1000 shares'],
    ['sell a dozen shares', 'sell 12 shares'],
    ['sell fifty Microsoft', 'sell 50 Microsoft'],
    ['buy 2 thousand shares', 'buy 2000 shares'],
    ['buy 1,500 shares', 'buy 1500 shares'],
  ])('%s → %s', (input, expected) => {
    expect(nums(input)).toBe(expected);
  });
});

describe('normalize: price idioms', () => {
  it.each([
    ['at one ninety five fifty', 'at 195.50'],
    ['at one ninety five', 'at 195'],
    ['at four ten', 'at 410'],
    ['at twelve fifty', 'at 12.50'],
    ['at ninety five and a quarter', 'at 95.25'],
    ['at ninety five and a half', 'at 95.5'],
    ['at ninety five and three quarters', 'at 95.75'],
    ['at one ninety five point five', 'at 195.5'],
    ['at fifty eight dollars', 'at 58'],
    ['at five hundred sixty six dollars and five cents', 'at 566.05'],
    ['at twelve dollars and fifty cents', 'at 12.50'],
    ['at $42.10', 'at 42.10'],
    ['with a limit of three hundred sixty two dollars', 'with a limit of 362'],
  ])('%s → %s', (input, expected) => {
    expect(nums(input)).toBe(expected);
  });

  it('reads "one fifty" as 150 for a quantity (hundreds idiom)', () => {
    expect(nums('buy one fifty Microsoft at four ten')).toBe('buy 150 Microsoft at 410');
  });

  it('does not merge two-number pairs outside a price ("twelve fifty" stays two numbers)', () => {
    expect(nums('buy twelve fifty Apple')).toBe('buy 12 50 Apple');
  });

  it('leaves words it cannot read as words', () => {
    expect(nums('buy some Apple')).toBe('buy some Apple');
  });
});

describe('normalize: spelled tickers', () => {
  it('joins "A A P L" into AAPL', () => {
    expect(norm('buy 100 shares of A A P L at market')).toBe('buy 100 shares of AAPL at market');
  });

  it('joins dotted and hyphenated spellings', () => {
    expect(norm('buy 100 A. M. D. at market')).toBe('buy 100 AMD at market');
    expect(norm('buy 100 a-a-p-l at market')).toBe('buy 100 AAPL at market');
  });

  it('joins "J P Morgan" so the alias matches', () => {
    expect(norm('buy 10 J P Morgan at market')).toBe('buy 10 JP Morgan at market');
  });

  it('keeps the article "a" alone', () => {
    expect(norm('buy a hundred Apple at market')).toBe('buy 100 Apple at market');
  });
});

describe('normalize: fillers', () => {
  it('removes um / uh / okay so / yeah / alright', () => {
    expect(norm('um okay so let me buy uh 60 shares of Amazon at 178.20')).toBe('let me buy 60 shares of Amazon at 178.20');
    expect(norm('dump 750 yeah shares of Nvidia at okay so market price')).toBe('dump 750 shares of Nvidia at market price');
    expect(norm('pick up 2500 shares of American alright Airlines at 593.50')).toBe(
      'pick up 2500 shares of American Airlines at 593.50',
    );
  });

  it('keeps "like" in "I\'d like to"', () => {
    expect(norm("I'd like to buy 100 Apple at market")).toBe("I'd like to buy 100 Apple at market");
    expect(norm('sell 750 shares of Disney with a like limit of 292.25')).toBe('sell 750 shares of Disney with a limit of 292.25');
  });
});

describe('normalize: corrections change only the corrected field', () => {
  it('quantity: "buy two hundred, no wait, three hundred shares"', () => {
    expect(norm('buy two hundred, no wait, three hundred shares of Apple at market')).toBe('buy 300 shares of Apple at market');
  });

  it('price: "make that" with a bare number corrects the last number said (the price)', () => {
    expect(norm('sell 100 Tesla at 250, actually make that 245')).toBe('sell 100 Tesla at 245');
    expect(norm('buy 200 shares of Bank of America at 68.99, change that to 67.49')).toBe(
      'buy 200 shares of Bank of America at 67.49',
    );
  });

  it('price correction keeps quantity and symbol', () => {
    expect(norm('dump 5000 shares of Bank of America at 24.50, no wait 23')).toBe('dump 5000 shares of Bank of America at 23');
  });

  it('symbol: "I mean" replaces only the symbol', () => {
    expect(norm('buy 50 Apple, I mean Microsoft, at the market')).toBe('buy 50 Microsoft at the market');
    expect(norm('buy 5 American Airlines, sorry Coke, limit 149.75')).toBe('buy 5 Coke limit 149.75');
  });

  it('side: a restated order replaces the first one', () => {
    expect(norm('buy 100 Nvidia at market, no sorry, sell 100 Nvidia at market')).toBe('sell 100 Nvidia at market');
  });

  it('side only: other fields kept', () => {
    expect(norm('buy 100 Apple at market, no wait, sell')).toBe('sell 100 Apple at market');
  });

  it('quantity correction keeps the price', () => {
    expect(norm('buy 100 shares of Apple at 195, no, 200 shares')).toBe('buy 200 shares of Apple at 195');
  });

  it('a marker with nothing before it is just dropped', () => {
    expect(norm('sorry, buy 100 Apple at market')).toBe('buy 100 Apple at market');
  });

  it('a marker followed by no field leaves the words for the next step', () => {
    expect(norm('buy 100 Apple at market, no wait, never mind')).toBe('buy 100 Apple at market never mind');
  });

  it('records which steps applied', () => {
    expect(normalizeTranscript('um buy two hundred, no wait, three hundred A A P L at market').applied).toEqual([
      'filler',
      'spelled_ticker',
      'numbers',
      'correction',
    ]);
  });
});
