import { findSymbolMentions, resolveSymbol, suggestSymbols } from '../src/services/symbols/symbolTable.js';
import { ParseError } from '../src/services/parser/ParseError.js';

/** Calls resolveSymbol and returns the thrown ParseError, or fails the test. */
function throwsParseError(spoken: string): ParseError {
  try {
    resolveSymbol(spoken);
  } catch (err) {
    if (err instanceof ParseError) return err;
    throw err;
  }
  throw new Error(`resolveSymbol did not throw for: "${spoken}"`);
}

describe('resolveSymbol', () => {
  describe('clean tickers', () => {
    it('passes through a known uppercase ticker', () => {
      expect(resolveSymbol('AAPL')).toEqual({ symbol: 'AAPL' });
    });

    it('uppercases a known lowercase ticker', () => {
      expect(resolveSymbol('msft')).toEqual({ symbol: 'MSFT' });
    });
  });

  describe('single company-name matches', () => {
    it('resolves a company name to its ticker', () => {
      expect(resolveSymbol('Apple')).toEqual({ symbol: 'AAPL' });
    });

    it('resolves a known alias', () => {
      expect(resolveSymbol('google')).toEqual({ symbol: 'GOOGL' });
    });

    it('is case- and punctuation-insensitive', () => {
      expect(resolveSymbol('Coca-Cola')).toEqual({ symbol: 'KO' });
    });
  });

  describe('ambiguous names', () => {
    it('throws AMBIGUOUS_SYMBOL with candidates when a name maps to several tickers', () => {
      const err = throwsParseError('United');
      expect(err.code).toBe('AMBIGUOUS_SYMBOL');
      expect(err.candidates).toBeDefined();
      const symbols = err.candidates!.map((c) => c.symbol).sort();
      expect(symbols).toEqual(['UAL', 'UNH']);
    });

    it('dedupes so each candidate ticker appears once', () => {
      const err = throwsParseError('American');
      expect(err.code).toBe('AMBIGUOUS_SYMBOL');
      const symbols = err.candidates!.map((c) => c.symbol).sort();
      expect(symbols).toEqual(['AAL', 'AXP']);
    });
  });

  describe('unknown names', () => {
    it('throws AMBIGUOUS_SYMBOL without candidates when nothing matches', () => {
      const err = throwsParseError('Nonexistent Corp');
      expect(err.code).toBe('AMBIGUOUS_SYMBOL');
      expect(err.candidates).toBeUndefined();
    });

    it('does not pass through an unknown ticker-shaped token', () => {
      const err = throwsParseError('ZZZZ');
      expect(err.code).toBe('AMBIGUOUS_SYMBOL');
    });
  });
});

describe('suggestSymbols ("did you mean")', () => {
  it.each([
    ['AAPLE', ['AAPL']],
    ['APPL', ['AAPL']],
    ['Microsfot', ['MSFT']],
    ['Nvidea', ['NVDA']],
    ['Netflx', ['NFLX']],
  ])('%s → %s', (spoken, expected) => {
    expect(suggestSymbols(spoken).map((c) => c.symbol)).toEqual(expected);
  });

  it('suggests nothing for names far from anything known', () => {
    expect(suggestSymbols('Zorblex Industries')).toEqual([]);
    expect(suggestSymbols('Kestrel Biotech')).toEqual([]);
  });

  it('suggests nothing for very short input', () => {
    expect(suggestSymbols('AB')).toEqual([]);
  });

  it('resolveSymbol offers the suggestions as candidates instead of resolving', () => {
    const err = throwsParseError('AAPLE');
    expect(err.code).toBe('AMBIGUOUS_SYMBOL');
    expect(err.message).toMatch(/Did you mean AAPL/);
    expect(err.candidates!.map((c) => c.symbol)).toEqual(['AAPL']);
  });
});

describe('findSymbolMentions', () => {
  const w = (s: string) => s.split(' ');

  it('finds tickers and names, longest first', () => {
    expect(findSymbolMentions(w('sell 5 shares of Bank of America at 30')).map((m) => [m.text, m.candidates.map((c) => c.symbol)])).toEqual([
      ['Bank of America', ['BAC']],
    ]);
    expect(findSymbolMentions(w('buy 5 united airlines')).map((m) => m.text)).toEqual(['united airlines']);
  });

  it('keeps all candidates for an ambiguous name', () => {
    expect(findSymbolMentions(w('buy 5 United'))[0]!.candidates.map((c) => c.symbol).sort()).toEqual(['UAL', 'UNH']);
  });

  it('finds a lowercase ticker', () => {
    expect(findSymbolMentions(w('buy 5 aapl'))[0]!.candidates[0]!.symbol).toBe('AAPL');
  });
});
