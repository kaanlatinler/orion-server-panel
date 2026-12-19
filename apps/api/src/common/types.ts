export interface AuthContext {
  sessionId: string;
  userId: string;
  username: string;
  reauthAt: Date | null;
  /** Bu oturuma bağlı beklenen CSRF token değeri */
  csrfToken: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      requestId: string;
      auth?: AuthContext;
    }
  }
}
