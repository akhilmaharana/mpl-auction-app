import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';

export interface AppConfig {
  paymentMode: 'bypass' | 'mock' | 'razorpay';
  razorpayKeyId: string | null;
  mockPayments: boolean;
  registrationOpen: boolean;
  fees: { player: number; team: number };
}
interface CreatedRegistrationBase {
  registrationId: number;
  username: string;
  role: 'player' | 'team_owner';
  token: string;
}
export type CreatedRegistration = CreatedRegistrationBase & (
  | { paymentMode: 'bypass' }
  | {
    paymentMode: 'mock' | 'razorpay';
    order: { id: string; amount: number; currency: string };
    prefill: { name: string; email: string; contact: string };
  }
);
export type AccountRole = 'admin' | 'organiser' | 'player' | 'team_owner';
export interface AuthResponse { token: string; username: string; role: AccountRole }
export interface PaymentProof {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}
export interface Registration {
  id: number; type: 'player' | 'team'; name: string; email: string; phone: string;
  details: Record<string, string | number>; amountInr: number;
  status: 'created' | 'paid' | 'failed' | 'free'; orderId: string | null; paymentId: string | null;
  createdAt: string; paidAt: string | null;
}
export interface Stats { players: number; teams: number; pending: number; failed: number; collectedInr: number }
export interface Settings {
  playerFee: number;
  teamFee: number;
  registrationOpen: boolean;
  paymentMode: 'bypass' | 'mock' | 'razorpay';
}
export interface Organiser { id: number; username: string; createdAt: string }

@Injectable({ providedIn: 'root' })
export class ApiService {
  private http = inject(HttpClient);

  config() { return this.http.get<AppConfig>('/api/config'); }
  register(body: Record<string, unknown>) { return this.http.post<CreatedRegistration>('/api/registrations', body); }
  verify(proof: PaymentProof) {
    return this.http.post<{ ok: boolean; registrationId: number; type: string; name: string }>('/api/payments/verify', proof);
  }
  mockPay(orderId: string) { return this.http.post<PaymentProof>('/api/dev/mock-pay', { orderId }); }

  loginAdmin(username: string, password: string) {
    return this.http.post<AuthResponse>('/api/admin/login', { username, password });
  }
  loginAccount(username: string, password: string) {
    return this.http.post<AuthResponse>('/api/auth/login', { username, password });
  }
  accountRegistrations() {
    return this.http.get<Registration[]>('/api/account/registrations');
  }
  stats() { return this.http.get<Stats>('/api/admin/stats'); }
  registrations(filters: { type?: string; status?: string; q?: string }) {
    let params = new HttpParams();
    for (const [k, v] of Object.entries(filters)) if (v) params = params.set(k, v);
    return this.http.get<Registration[]>('/api/admin/registrations', { params });
  }
  csv() { return this.http.get('/api/admin/registrations.csv', { responseType: 'blob' }); }
  settings() { return this.http.get<Settings>('/api/admin/settings'); }
  saveSettings(s: Settings) { return this.http.put<{ ok: boolean }>('/api/admin/settings', s); }
  organisers() { return this.http.get<Organiser[]>('/api/admin/organisers'); }
  createOrganiser(body: { username: string; password: string }) {
    return this.http.post<{ ok: boolean; username: string }>('/api/admin/organisers', body);
  }
}
