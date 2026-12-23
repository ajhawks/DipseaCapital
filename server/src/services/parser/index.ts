// The parse pipeline (S2.4). The old rigid regex parser and the ENABLE_NLP switch
// between two parse paths are gone: every utterance goes through parseUtterance.
export { ParseError } from './ParseError.js';
export { parseUtterance, ParserUnavailableError, type ParseOutcome, type ParsePath } from './pipeline.js';
