import { useCallback, useEffect, useRef, useState } from 'react';
import type { Clarification, OrderDraft, Refusal } from '@silexx/shared';

/**
 * The "what I said → what it made" log. Text only, in memory only: it is
 * cleared on reload and never holds audio (INV-11). It watches the shared
 * useDrafts state: drafts that appear while an utterance is being parsed belong
 * to that utterance; drafts that were already on the server at load belong to none.
 */

export type UtteranceStatus = 'interpreting' | 'drafted' | 'clarify' | 'refused' | 'error' | 'nothing';

export interface Utterance {
  /** 1-based; shown as the "#n" tag on the utterance and its tickets. */
  n: number;
  text: string;
  source: 'voice' | 'typed';
  at: Date;
  draftIds: string[];
  status: UtteranceStatus;
  /** Set when the trader picked a symbol from a clarification. */
  chosenSymbol?: string | undefined;
}

interface Inputs {
  drafts: OrderDraft[];
  isParsing: boolean;
  clarifications: Clarification[];
  refusals: Refusal[];
  error: string | null;
}

export function useUtteranceLog({ drafts, isParsing, clarifications, refusals, error }: Inputs) {
  const [log, setLog] = useState<Utterance[]>([]);
  const [newestDraftId, setNewestDraftId] = useState<string | null>(null);
  const pending = useRef<number | null>(null);
  const known = useRef(new Set<string>());
  const wasParsing = useRef(false);
  const madeThisParse = useRef(0);
  const count = useRef(0);

  /** Start a new utterance, or re-run an existing one (a symbol choice). Returns its number. */
  const begin = useCallback((text: string, source: Utterance['source'], rerunOf?: number, chosenSymbol?: string) => {
    madeThisParse.current = 0;
    if (rerunOf !== undefined) {
      pending.current = rerunOf;
      setLog((l) => l.map((u) => (u.n === rerunOf ? { ...u, status: 'interpreting', chosenSymbol } : u)));
      return rerunOf;
    }
    count.current += 1;
    const n = count.current;
    setLog((l) => [...l, { n, text, source, at: new Date(), draftIds: [], status: 'interpreting' }]);
    pending.current = n;
    return n;
  }, []);

  useEffect(() => {
    // 1. Attribute drafts we have not seen before.
    const fresh = drafts.filter((d) => !known.current.has(d.id));
    fresh.forEach((d) => known.current.add(d.id));
    const owner = pending.current;
    if (fresh.length > 0 && owner !== null) {
      madeThisParse.current += fresh.length;
      const ids = fresh.map((d) => d.id);
      setLog((l) => l.map((u) => (u.n === owner ? { ...u, draftIds: [...u.draftIds, ...ids] } : u)));
      setNewestDraftId(ids[ids.length - 1] ?? null);
    }

    // 2. When a parse finishes, record its outcome on the utterance.
    if (wasParsing.current && !isParsing && owner !== null) {
      const status: UtteranceStatus = error
        ? 'error'
        : refusals.length > 0
          ? 'refused'
          : clarifications.length > 0
            ? 'clarify'
            : madeThisParse.current > 0
              ? 'drafted'
              : 'nothing';
      setLog((l) => l.map((u) => (u.n === owner ? { ...u, status } : u)));
      pending.current = null;
    }
    wasParsing.current = isParsing;
  }, [drafts, isParsing, clarifications, refusals, error]);

  /** Drop one entry from the list (its tickets, if any, are handled separately). */
  const remove = useCallback((n: number) => {
    if (pending.current === n) pending.current = null;
    setLog((l) => l.filter((u) => u.n !== n));
  }, []);

  /** Empty the list. Numbering carries on, so a #n is never reused in a session. */
  const clear = useCallback(() => {
    pending.current = null;
    setLog([]);
  }, []);

  return { log, begin, remove, clear, newestDraftId };
}
