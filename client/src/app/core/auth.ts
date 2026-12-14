import { Injectable, signal, inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { HttpInterceptorFn, HttpErrorResponse } from '@angular/common/http';
import { tap, catchError, throwError } from 'rxjs';
import { AccountRole, ApiService, AuthResponse } from './api.service';

const TOKEN_KEY = 'mpl_session';
const ROLE_KEY = 'mpl_role';
const USERNAME_KEY = 'mpl_username';
const LEGACY_ADMIN_KEY = 'mpl_admin';
const ROLES: AccountRole[] = ['admin', 'organiser', 'player', 'team_owner'];

@Injectable({ providedIn: 'root' })
export class AuthService {
  private api = inject(ApiService);
  private router = inject(Router);

  readonly token = signal<string | null>(this.readToken());
  readonly role = signal<AccountRole | null>(this.readRole());
  readonly username = signal<string | null>(this.readUsername());

  private readToken(): string | null {
    try { return sessionStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(LEGACY_ADMIN_KEY); } catch { return null; }
  }
  private readRole(): AccountRole | null {
    try {
      const saved = sessionStorage.getItem(ROLE_KEY) as AccountRole | null;
      if (saved && ROLES.includes(saved)) return saved;
      return sessionStorage.getItem(LEGACY_ADMIN_KEY) ? 'admin' : null;
    } catch { return null; }
  }
  private readUsername(): string | null {
    try { return sessionStorage.getItem(USERNAME_KEY); } catch { return null; }
  }
  isLoggedIn() { return !!this.token(); }

  loginAdmin(username: string, password: string) {
    return this.api.loginAdmin(username, password).pipe(tap((response) => this.storeSession(response)));
  }
  loginAccount(username: string, password: string) {
    return this.api.loginAccount(username, password).pipe(tap((response) => this.storeSession(response)));
  }
  establishSession(response: AuthResponse) {
    this.storeSession(response);
  }
  private storeSession(response: AuthResponse) {
    this.token.set(response.token);
    this.role.set(response.role);
    this.username.set(response.username);
    try {
      sessionStorage.setItem(TOKEN_KEY, response.token);
      sessionStorage.setItem(ROLE_KEY, response.role);
      sessionStorage.setItem(USERNAME_KEY, response.username);
      sessionStorage.removeItem(LEGACY_ADMIN_KEY);
    } catch { /* the current tab keeps the session in memory */ }
  }
  dashboardPath() {
    switch (this.role()) {
      case 'admin': return '/admin';
      case 'organiser': return '/organiser';
      case 'player':
      case 'team_owner': return '/account';
      default: return '/login';
    }
  }
  logout() {
    this.token.set(null);
    this.role.set(null);
    this.username.set(null);
    try {
      sessionStorage.removeItem(TOKEN_KEY);
      sessionStorage.removeItem(ROLE_KEY);
      sessionStorage.removeItem(USERNAME_KEY);
      sessionStorage.removeItem(LEGACY_ADMIN_KEY);
    } catch { /* ignore */ }
    this.router.navigate(['/login']);
  }
}

export const roleGuard = (...roles: AccountRole[]): CanActivateFn => () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  if (!auth.isLoggedIn()) return router.createUrlTree(['/login']);
  return roles.includes(auth.role()!) || router.createUrlTree([auth.dashboardPath()]);
};

export const adminGuard = roleGuard('admin');
export const organiserGuard = roleGuard('organiser');
export const memberGuard = roleGuard('player', 'team_owner');

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);
  const token = auth.token();
  const needsAuth = (req.url.startsWith('/api/admin/') && !req.url.endsWith('/login'))
    || req.url.startsWith('/api/account/');
  const authed = token && needsAuth ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : req;
  return next(authed).pipe(
    catchError((e: HttpErrorResponse) => {
      if (e.status === 401 && needsAuth) auth.logout();
      return throwError(() => e);
    }),
  );
};
