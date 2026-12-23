declare global {
  namespace Express {
    interface Request {
      /** Set by authMiddleware from a live, fully signed-in session. */
      userId?: string;
      sessionId?: string;
    }
  }
}

export {};
