export interface AuthContext {
  sessionId: string;
  userId: string;
  username: string;
  reauthAt: Date | null;
  /** Bu oturuma bağlı beklenen CSRF token değeri */
  csrfToken: string;
}

/** İşlemi yapan oturum ve IP adresi (audit için). */
export interface Actor {
  auth: AuthContext;
  ip: string;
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
