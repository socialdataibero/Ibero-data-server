export interface JwtPayload {
  sub: string;
  email: string;
  isSysadmin: boolean;
  /** User.tokenVersion when the token was issued; missing on tokens from before SDI-133, read as 0. */
  ver?: number;
  /** Set on tokens handed to vistrace (download, publish, session check); only their own guards accept them. */
  purpose?: string;
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  isSysadmin: boolean;
  tokenVersion: number;
  /** Logged in with a temporary password: `JwtAuthGuard` only lets them see their account and change it. */
  mustChangePassword: boolean;
}
